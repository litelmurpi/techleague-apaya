import { generateText } from "ai";
import { beforeEach, afterEach, expect, it, vi } from "vitest";

import { createPromoSession } from "./runtime";
import { createModelResolver } from "./models";
import { presetKedaiKopiSenja } from "../workspace-model";

const env = {
  ADAPTION_API_KEY: "test-only",
  AI_HQ_MODEL: "adaption:glm-5.2",
  AI_FINANCE_MODEL: "adaption:deepseek-v4.1-flash-1017",
  AI_OPS_MODEL: "adaption:glm-5.3-flash",
  AI_CREATIVE_MODEL: "adaption:nemotron-SEA-LION-v4.8-120b-a12b",
  AI_STAFF_MODEL: "adaption:qwen4-35b-a3b",
};

// The limits are tested with the real ledger in src/server/ai-models.test.ts.
const credits = { reserve: vi.fn(async () => ({ id: "r1" })), settle: vi.fn(async () => {}) };
const completion = (message: object) => Response.json({
  id: "c1", object: "chat.completion", created: 1, model: "any",
  choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
});

beforeEach(() => {
  credits.settle.mockClear();
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Mock only")));
});
afterEach(() => { vi.unstubAllGlobals(); });

it("resolves each role on Adaption with a shared quota and requires a key, a ledger and a known price", () => {
  const resolve = createModelResolver(env, {}, credits);
  for (const role of ["HQ", "FINANCE", "OPS", "CREATIVE", "STAFF"] as const) {
    expect(resolve(role)).toMatchObject({ provider: "adaption", quotaDomain: "adaption:default", modelId: env[`AI_${role}_MODEL`].slice(9) });
  }
  expect(() => createModelResolver({ ...env, ADAPTION_API_KEY: "" }, {}, credits)("HQ")).toThrow("credential is missing");
  expect(() => createModelResolver(env)("HQ")).toThrow("credit ledger");
  expect(() => createModelResolver({ ...env, AI_HQ_MODEL: "adaption:unknown" }, {}, credits)("HQ")).toThrow("tariff");
  expect(() => createModelResolver({ ...env, ADAPTION_HQ_EFFORT: "medium" }, {}, credits)("HQ")).toThrow("effort");
});

it("delegates HQ to Finance through mocked chat completions", async () => {
  const args = { offerId: "paket-wisuda", targetQty: 50, priceIdr: 18000 };
  const call = (name: string) => completion({ content: null, reasoning_content: "...", tool_calls: [{ id: "call-1", type: "function", function: { name, arguments: JSON.stringify(args) } }] });
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(call("delegate_finance")).mockResolvedValueOnce(call("evaluate_margin"));
  vi.stubGlobal("fetch", request);
  const workspace = presetKedaiKopiSenja(0);
  const session = createPromoSession(() => ({ synthetic: true, workspace }), workspace.id, createModelResolver({ ...env, ADAPTION_HQ_EFFORT: "high" }, {}, credits));
  const result = await session.start("50 Paket Wisuda Rp18.000");
  expect(request).toHaveBeenCalledTimes(2);
  const hq = JSON.parse(String(request.mock.calls[0][1]?.body));
  expect(hq).toMatchObject({ model: "glm-5.2", reasoning_effort: "high", max_completion_tokens: 8192,
    tools: expect.arrayContaining([expect.objectContaining({ type: "function", function: expect.objectContaining({ name: "delegate_finance" }) })]) });
  const [url, init] = request.mock.calls[1];
  expect(url).toBe("https://api.prod.adaptionlabs.ai/api/v1/chat/completions");
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-only");
  const body = JSON.parse(String(init?.body));
  expect(body).toMatchObject({ model: "deepseek-v4.1-flash-1017", reasoning_effort: "low",
    tools: [{ type: "function", function: { name: "evaluate_margin", parameters: { type: "object" } } }] });
  expect(body).not.toHaveProperty("max_tokens"); // Adaption refuses both limits together
  expect(JSON.stringify(body.messages)).toContain("Anda Finance Agent");
  expect(result).toMatchObject({ status: "AWAITING_INPUT", trace: [{ tool: "delegate_finance" }, { tool: "evaluate_margin", status: "ok" }] });
});

it("sends no reasoning effort to a model that may refuse it, and counts the reported tokens", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(completion({ content: "Siap" }));
  vi.stubGlobal("fetch", request);
  const result = await generateText({ model: createModelResolver(env, {}, credits)("CREATIVE").model, instructions: "Tulis singkat", prompt: "Poster kopi", maxRetries: 0 });
  expect(result.text).toBe("Siap");
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).not.toHaveProperty("reasoning_effort");
  expect(credits.settle).toHaveBeenCalledWith({ id: "r1" }, 1000 * 0.08 + 500 * 0.45);
});
