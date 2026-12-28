import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateText } from "ai";
import { beforeEach, afterEach, expect, it, vi } from "vitest";

import { createPromoSession } from "./runtime";
import { createModelResolver } from "./models";
import { presetKedaiKopiSenja } from "../workspace-model";

const env = {
  KIE_BUDGET_FILE: '',
  KIE_API_KEY: "test-only",
  AI_HQ_MODEL: "kie:gpt-6-2-sol",
  AI_FINANCE_MODEL: "kie:deepseek-v4-1-flash",
  AI_OPS_MODEL: "kie:gpt-5-6-luna",
  AI_CREATIVE_MODEL: "kie:claude-haiku-5-5",
  AI_STAFF_MODEL: "kie:claude-haiku-5-5",
};

beforeEach(() => {
  env.KIE_BUDGET_FILE = join(mkdtempSync(join(tmpdir(), "kie-test-")), "ledger.json");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Mock only")));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("resolves each Kie role with a shared quota and requires a key", () => {
  const resolve = createModelResolver(env);
  for (const role of ["HQ", "FINANCE", "OPS", "CREATIVE", "STAFF"] as const) {
    expect(resolve(role)).toMatchObject({ provider: "kie", quotaDomain: "kie:default", modelId: env[`AI_${role}_MODEL`].slice(4) });
  }
  expect(() => createModelResolver({ ...env, KIE_API_KEY: "" })("HQ")).toThrow("credential is missing");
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
  const session = createPromoSession(() => ({ synthetic: true, workspace }), workspace.id, createModelResolver(env));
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
  const result = await generateText({ model: createModelResolver(env)("STAFF").model, instructions: "Hanya data operasional", prompt: "Cek stok", maxRetries: 0 });
  expect(result.text).toBe("Siap");
  const [url, init] = request.mock.calls[0];
  expect(url).toBe("https://api.kie.ai/claude/v1/messages");
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-only");
  expect(JSON.parse(String(init?.body))).toMatchObject({ max_tokens: 1024, thinkingFlag: false, messages: [{ content: "Hanya data operasional" }, { role: "user" }] });
  expect(JSON.parse(readFileSync(env.KIE_BUDGET_FILE, "utf8")).total).toBe(420);
});

it.each(["KIE_DAILY_CREDITS", "KIE_TOTAL_CREDITS"])("blocks a second request across resolvers at %s", async limit => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", request);
  const run = () => generateText({ model: createModelResolver({ ...env, [limit]: "3" })("HQ").model, prompt: "Cek promo", maxRetries: 0 });
  await expect(run()).rejects.toThrow();
  await expect(run()).rejects.toThrow("credit budget exceeded");
  expect(request).toHaveBeenCalledOnce();
});

it("reserves before concurrent requests and resets only the daily budget at midnight WIB", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-24T16:59:59Z"));
  const request = vi.fn<typeof fetch>().mockRejectedValue(new Error("Network outcome unknown"));
  vi.stubGlobal("fetch", request);
  const run = () => generateText({
    model: createModelResolver({ ...env, KIE_DAILY_CREDITS: "3", KIE_TOTAL_CREDITS: "6" })("HQ").model,
    prompt: "Promo", maxRetries: 0,
  });
  await Promise.allSettled([run(), run()]);
  expect(request).toHaveBeenCalledOnce();
  vi.setSystemTime(new Date("2026-12-24T17:00:00Z"));
  await expect(run()).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
  vi.setSystemTime(new Date("2026-12-25T17:00:00Z"));
  await expect(run()).rejects.toThrow("credit budget exceeded");
  expect(request).toHaveBeenCalledTimes(2);
});
