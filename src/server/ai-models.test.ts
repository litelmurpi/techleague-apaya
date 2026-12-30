import { generateText } from "ai";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createPgliteDb } from "@/db/pglite";
import { aiCreditReservations, aiCredits } from "@/db/schema";
import type { Database } from "@/db/types";
import { createServerModels } from "./ai-models";

const KIE = {
  KIE_API_KEY: "test-only",
  AI_HQ_MODEL: "kie:gpt-6-2-sol",
  AI_FINANCE_MODEL: "kie:deepseek-v4-1-flash",
  AI_OPS_MODEL: "kie:gpt-5-6-luna",
  AI_STAFF_MODEL: "kie:claude-haiku-5-5",
};
let db: Database;
let now: Date;
const request = vi.fn<typeof fetch>();
const models = (env: Record<string, string> = {}) => createServerModels({ ...KIE, ...env }, async () => db, () => now);
const ask = (env?: Record<string, string>, role: "HQ" | "STAFF" = "HQ") =>
  generateText({ model: models(env).resolve(role).model, prompt: "Cek promo", maxRetries: 0 });
const used = async () => (await db.select().from(aiCredits).where(eq(aiCredits.account, "kie:default")))[0];
const sol = (usage?: object) =>
  Response.json({
    id: "r1", model: "gpt-6-2-sol", created_at: 1, status: "completed",
    output: [{ type: "message", id: "m1", role: "assistant", content: [{ type: "output_text", text: "Siap", annotations: [] }] }],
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

it("counts the reported usage of both kinds of requests", async () => {
  request.mockResolvedValueOnce(sol({ input_tokens: 10, output_tokens: 5, total_tokens: 15 }));
  await ask();
  expect((await used()).totalMicro).toBe(10 * 150 + 5 * 600);
  request.mockResolvedValueOnce(Response.json({
    id: "m1", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn", content: [{ type: "text", text: "Siap" }],
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 },
  }));
  await ask({}, "STAFF");
  expect((await used()).totalMicro).toBe(4500 + 15 * 12 + 5 * 60);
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
  expect(one).toBeGreaterThan(4096 * 600);
  request.mockResolvedValueOnce(sol());
  await ask().catch(() => undefined);
  expect((await used()).totalMicro).toBe(2 * one);
});

it("sends one of two calls at once when there is room for one, and has room again after midnight WIB", async () => {
  const small = { KIE_DAILY_CREDITS: "3", KIE_TOTAL_CREDITS: "6" };
  await Promise.allSettled([ask(small), ask(small)]);
  expect(request).toHaveBeenCalledOnce();
  now = new Date("2026-12-24T17:00:00Z");
  await ask(small).catch(() => undefined);
  expect(request).toHaveBeenCalledTimes(2);
  now = new Date("2026-12-25T17:00:00Z"); // a new day, but the total is used up
  await expect(ask(small)).rejects.toMatchObject({ message: "Kie credit budget exceeded.", statusCode: 503, isRetryable: true });
  expect(request).toHaveBeenCalledTimes(2);
});

it("gates the chat only when a chat role runs on Kie", async () => {
  expect(createServerModels({ AI_HQ_MODEL: "google:x", AI_CREATIVE_MODEL: "kie:claude-haiku-5-5" }, async () => db).chatCredits).toBeUndefined();
  expect(await models({ KIE_DAILY_CREDITS: "5" }).chatCredits!.hasRoom()).toBe(false);
  expect(await models({ KIE_DAILY_CREDITS: "6" }).chatCredits!.hasRoom()).toBe(true);
});

it("turns Kie off when a limit is not a number, and leaves the other providers on", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const broken = models({ KIE_DAILY_CREDITS: "banyak", AI_FINANCE_MODEL: "google:gemini", GEMINI_API_KEY: "test-only" });
  expect(() => broken.resolve("HQ")).toThrow("credit ledger");
  expect(broken.resolve("FINANCE").provider).toBe("google");
});
