import { generateText } from "ai";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createPgliteDb } from "@/db/pglite";
import { aiCreditReservations, aiCredits } from "@/db/schema";
import type { Database } from "@/db/types";
import { createServerModels } from "./ai-models";

const ADAPTION = {
  ADAPTION_API_KEY: "test-only",
  AI_HQ_MODEL: "adaption:glm-5.2",
  AI_FINANCE_MODEL: "adaption:deepseek-v4.1-flash-1017",
  AI_OPS_MODEL: "adaption:glm-5.3-flash",
  AI_STAFF_MODEL: "adaption:qwen4-35b-a3b",
};
let db: Database;
let now: Date;
const request = vi.fn<typeof fetch>();
const models = (env: Record<string, string> = {}) => createServerModels({ ...ADAPTION, ...env }, async () => db, () => now);
const ask = (env?: Record<string, string>, role: "HQ" | "STAFF" = "HQ") =>
  generateText({ model: models(env).resolve(role).model, prompt: "Cek promo", maxRetries: 0 });
const used = async () => (await db.select().from(aiCredits).where(eq(aiCredits.account, "adaption:default")))[0];
const answer = (usage?: object) =>
  Response.json({
    id: "c1", object: "chat.completion", created: 1, model: "any",
    choices: [{ index: 0, message: { role: "assistant", content: "Siap" }, finish_reason: "stop" }],
    ...(usage ? { usage } : {}),
  });

beforeAll(async () => {
  db = await createPgliteDb();
});
beforeEach(async () => {
  await db.delete(aiCreditReservations);
  await db.delete(aiCredits);
  now = new Date("2026-12-24T16:59:59Z"); // 23.59.59 WIB
  request.mockReset().mockRejectedValue(new Error("Mock only"));
  vi.stubGlobal("fetch", request);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("counts the reported usage at the price of each model", async () => {
  const usage = { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 };
  request.mockResolvedValueOnce(answer(usage));
  await ask();
  expect((await used()).totalMicro).toBe(3_600); // 1000 at 1.4 and 500 at 4.4
  request.mockResolvedValueOnce(answer({ ...usage, prompt_tokens_details: { cached_tokens: 900 } }));
  await ask({}, "STAFF");
  expect((await used()).totalMicro).toBe(3_600 + 240);
});

it("costs nothing when the provider refuses, however often", async () => {
  request.mockImplementation(async () => new Response(null, { status: 503 }));
  for (let i = 0; i < 8; i++) await expect(ask()).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(8);
  expect(await used()).toMatchObject({ dailyMicro: 0, totalMicro: 0 });
});

it("keeps the reservation when there is no answer, or an answer without usage", async () => {
  await expect(ask()).rejects.toThrow("Mock only");
  const one = (await used()).totalMicro;
  expect(one).toBeGreaterThan(8192 * 4.4);
  request.mockResolvedValueOnce(answer());
  await ask().catch(() => undefined);
  expect((await used()).totalMicro).toBe(2 * one);
});

it("sends one of two calls at once when there is room for one, and has room again after midnight WIB", async () => {
  const small = { ADAPTION_DAILY_CREDITS: "0.05", ADAPTION_TOTAL_CREDITS: "0.08" };
  await Promise.allSettled([ask(small), ask(small)]);
  expect(request).toHaveBeenCalledOnce();
  now = new Date("2026-12-24T17:00:00Z");
  await ask(small).catch(() => undefined);
  expect(request).toHaveBeenCalledTimes(2);
  now = new Date("2026-12-25T17:00:00Z"); // a new day, but the total is used up
  await expect(ask(small)).rejects.toMatchObject({ message: "Adaption credit budget exceeded.", statusCode: 503, isRetryable: true });
  expect(request).toHaveBeenCalledTimes(2);
});

it("stops only the chat turns that cannot run without Adaption", async () => {
  const hq = { roles: ["HQ", "FINANCE", "OPS"] as const, hasFallback: false }, one = (role: "FINANCE" | "STAFF", hasFallback = true) => ({ roles: [role], hasFallback });
  const room = (env: Record<string, string>, turn: { roles: readonly string[]; hasFallback: boolean }) => models({ ADAPTION_DAILY_CREDITS: "0.09", ...env }).chatCredits.hasRoom(turn as never);
  expect(await room({}, hq)).toBe(false);
  expect(await room({ ADAPTION_DAILY_CREDITS: "0.11" }, hq)).toBe(true);

  const google = { AI_HQ_MODEL: "google:x", AI_FINANCE_MODEL: "google:x", AI_OPS_MODEL: "google:x" }; // only staff on Adaption
  expect([await room(google, hq), await room(google, one("STAFF"))]).toEqual([true, false]);
  expect(await room({ ...google, AI_OPS_MODEL: "adaption:glm-5.3-flash" }, hq)).toBe(false); // HQ always asks Ops
  expect(await room({ ...google, AI_OPS_MODEL: "adaption:glm-5.3-flash" }, one("FINANCE"))).toBe(true);

  expect(await room({ AI_FINANCE_FALLBACK_MODEL: "google:x" }, one("FINANCE"))).toBe(true);
  expect(await room({ AI_FINANCE_FALLBACK_MODEL: "google:x" }, one("FINANCE", false))).toBe(false);
  expect(await room({ AI_FINANCE_FALLBACK_MODEL: "adaption:glm-5.3-flash" }, one("FINANCE"))).toBe(false);
});

it("turns Adaption off when a limit is not a number, and leaves the other providers on", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const broken = models({ ADAPTION_DAILY_CREDITS: "banyak", AI_FINANCE_MODEL: "google:gemini", GEMINI_API_KEY: "test-only" });
  expect(() => broken.resolve("HQ")).toThrow("credit ledger");
  expect(broken.resolve("FINANCE").provider).toBe("google");
});
