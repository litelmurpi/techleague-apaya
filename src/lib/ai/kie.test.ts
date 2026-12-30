import { generateText } from "ai";
import { beforeEach, afterEach, expect, it, vi } from "vitest";

import { createPromoSession } from "./runtime";
import { createModelResolver } from "./models";
import { presetKedaiKopiSenja } from "../workspace-model";

const env = {
  KIE_API_KEY: "test-only",
  AI_HQ_MODEL: "kie:gpt-6-2-sol",
  AI_FINANCE_MODEL: "kie:deepseek-v4-1-flash",
  AI_OPS_MODEL: "kie:gpt-5-6-luna",
  AI_CREATIVE_MODEL: "kie:claude-haiku-5-5",
  AI_STAFF_MODEL: "kie:claude-haiku-5-5",
};

// The limits are tested with the real ledger in src/server/ai-models.test.ts.
const credits = { reserve: vi.fn(async () => ({ id: "r1" })), settle: vi.fn(async () => {}) };

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Mock only")));
});
afterEach(() => { vi.unstubAllGlobals(); });

it("resolves each Kie role with a shared quota and requires a key", () => {
  const resolve = createModelResolver(env, {}, credits);
  for (const role of ["HQ", "FINANCE", "OPS", "CREATIVE", "STAFF"] as const) {
    expect(resolve(role)).toMatchObject({ provider: "kie", quotaDomain: "kie:default", modelId: env[`AI_${role}_MODEL`].slice(4) });
  }
  expect(() => createModelResolver({ ...env, KIE_API_KEY: "" }, {}, credits)("HQ")).toThrow("credential is missing");
  expect(() => createModelResolver(env)("HQ")).toThrow("credit ledger");
});

it("delegates HQ to Finance through a mocked Kie Responses request", async () => {
  const args = { offerId: "paket-wisuda", targetQty: 50, priceIdr: 18000 };
  const reply = (name: string) => Response.json({
    id: "response-1", model: "gpt-6-2-sol", created_at: 1, status: "completed",
    output: [{ type: "function_call", id: "fc-1", name, call_id: "call-1", arguments: JSON.stringify(args) }],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  });
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(reply("delegate_finance")).mockResolvedValueOnce(reply("evaluate_margin"));
  vi.stubGlobal("fetch", request);
  const workspace = presetKedaiKopiSenja(0);
  const session = createPromoSession(() => ({ synthetic: true, workspace }), workspace.id, createModelResolver(env, {}, credits));
  const result = await session.start("50 Paket Wisuda Rp18.000");
  expect(request).toHaveBeenCalledTimes(2);
  const hq = JSON.parse(String(request.mock.calls[0][1]?.body));
  expect(hq).toMatchObject({ model: "gpt-6-2-sol", reasoning: { effort: "medium" }, tools: expect.arrayContaining([expect.objectContaining({ name: "delegate_finance" })]) });
  const [url, init] = request.mock.calls[1];
  expect(url).toBe("https://api.kie.ai/openai/v1/responses");
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-only");
  const body = JSON.parse(String(init?.body));
  expect(body).toMatchObject({ model: "deepseek-v4-1-flash", stream: false, reasoning: { effort: "low" }, tool_choice: "auto",
    tools: [{ type: "function", name: "evaluate_margin", parameters: { type: "object" } }] });
  expect(JSON.stringify(body.input)).toContain("Anda Finance Agent");
  expect(result).toMatchObject({ status: "AWAITING_INPUT", trace: [{ tool: "delegate_finance" }, { tool: "evaluate_margin", status: "ok" }] });
});

it("uses the Haiku Messages endpoint with a bounded response and preserves instructions", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    id: "msg-1", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
    content: [{ type: "text", text: "Siap" }], usage: { input_tokens: 10, output_tokens: 5 },
  }));
  vi.stubGlobal("fetch", request);
  const result = await generateText({ model: createModelResolver(env, {}, credits)("STAFF").model, instructions: "Hanya data operasional", prompt: "Cek stok", maxRetries: 0 });
  expect(result.text).toBe("Siap");
  const [url, init] = request.mock.calls[0];
  expect(url).toBe("https://api.kie.ai/claude/v1/messages");
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-only");
  expect(JSON.parse(String(init?.body))).toMatchObject({ max_tokens: 1024, thinkingFlag: false, messages: [{ content: "Hanya data operasional" }, { role: "user" }] });
  expect(credits.settle).toHaveBeenCalledWith({ id: "r1" }, 420);
});
