import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPgliteDb } from "@/db/pglite";
import { aiCredits } from "@/db/schema";
import type { Database } from "@/db/types";
import { createCreditLedger, MICRO, type CreditLimits } from "./ai-credits";

const LIMITS: CreditLimits = { account: "kie:default", dailyCredits: 10, totalCredits: 25, turnCredits: 5 };
let db: Database;
let now: Date;
const open = (limits: Partial<CreditLimits> = {}) => createCreditLedger(async () => db, { ...LIMITS, ...limits }, () => now);
const used = async (account = LIMITS.account) => {
  const row = (await db.select().from(aiCredits)).find((r) => r.account === account);
  return row && [row.day, row.dailyMicro / MICRO, row.totalMicro / MICRO];
};

beforeEach(async () => {
  db = await createPgliteDb();
  now = new Date("2026-12-28T03:00:00Z");
});

describe("AI credit ledger", () => {
  it("reserves up to the limit of the day, also from another server instance", async () => {
    expect(await open().reserve(4 * MICRO)).toEqual({ id: expect.any(String) });
    expect(await open().reserve(6 * MICRO)).not.toBeNull(); // exactly full
    expect(await open().reserve(1)).toBeNull();
    expect(await used()).toEqual(["2026-12-28", 10, 10]);
  });

  it("lets calls at the same time through only while they fit", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => open().reserve(3 * MICRO)));
    expect(results.filter(Boolean)).toHaveLength(3);
    expect(await used()).toEqual(["2026-12-28", 9, 9]);
  });

  it("refuses a first call that is larger than a limit", async () => {
    expect(await open().reserve(10 * MICRO + 1)).toBeNull();
    expect(await used()).toBeUndefined();
  });

  it("replaces a reservation by the real cost, and by nothing when the provider refused the call", async () => {
    const ledger = open();
    const [answered, refused, unknown] = [await ledger.reserve(3 * MICRO), await ledger.reserve(3 * MICRO), await ledger.reserve(3 * MICRO)];
    await ledger.settle(answered!, 742_000);
    await ledger.settle(refused!, 0);
    expect(unknown).not.toBeNull(); // a timeout: never settled, so it stays counted
    expect(await used()).toEqual(["2026-12-28", 3.742, 3.742]);
    const cheap = await ledger.reserve(1);
    await ledger.settle(cheap!, 2 * MICRO); // more than expected still counts in full
    expect(await used()).toEqual(["2026-12-28", 5.742, 5.742]);
  });

  it("charges a reservation once, also when settling is repeated or runs twice at the same time", async () => {
    const reservation = (await open().reserve(6 * MICRO))!;
    await open().settle(reservation, 4 * MICRO);
    await open().settle(reservation, 4 * MICRO);
    await open().settle(reservation, 0); // the first result stands
    expect(await used()).toEqual(["2026-12-28", 4, 4]);
    const other = (await open().reserve(6 * MICRO))!;
    await Promise.all(Array.from({ length: 5 }, () => open().settle(other, MICRO)));
    await open({ account: "other" }).settle(other, 0);
    expect(await used()).toEqual(["2026-12-28", 5, 5]);
  });

  it("starts a new day at midnight WIB and keeps the total", async () => {
    now = new Date("2026-12-28T16:59:59Z");
    const late = await open().reserve(10 * MICRO);
    expect(await open().reserve(1)).toBeNull();
    now = new Date("2026-12-28T17:00:00Z");
    expect(await open().reserve(10 * MICRO)).not.toBeNull();
    expect(await used()).toEqual(["2026-12-29", 10, 20]);
    await open().settle(late!, 4 * MICRO); // yesterday's call: lowers the total only
    expect(await used()).toEqual(["2026-12-29", 10, 14]);
    now = new Date("2026-12-29T17:00:00Z");
    expect(await open().reserve(10 * MICRO)).not.toBeNull();
    now = new Date("2026-12-30T17:00:00Z");
    expect(await open().reserve(2 * MICRO)).toBeNull(); // 24 of 25 in all
    expect(await open().reserve(1 * MICRO)).not.toBeNull();
  });

  it("knows whether a whole turn still fits, today and in all", async () => {
    const ledger = open();
    expect(await ledger.hasRoom()).toBe(true);
    await ledger.reserve(5 * MICRO);
    expect(await ledger.hasRoom()).toBe(true);
    await ledger.reserve(1);
    expect(await ledger.hasRoom()).toBe(false);
    now = new Date("2026-12-28T17:00:00Z");
    expect(await ledger.hasRoom()).toBe(true);
    expect(await open({ totalCredits: 10 }).hasRoom()).toBe(false);
  });

  it("counts each provider account by itself", async () => {
    await open().reserve(10 * MICRO);
    expect(await open({ account: "other" }).reserve(10 * MICRO)).not.toBeNull();
    expect(await used("other")).toEqual(["2026-12-28", 10, 10]);
  });

  it("does not lose a paid answer when settling fails, and refuses the call when reserving does", async () => {
    const reservation = await open().reserve(MICRO);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = createCreditLedger(async () => { throw new Error("database down"); }, LIMITS);
    await expect(down.settle(reservation!, 0)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
    await expect(down.reserve(1)).rejects.toThrow("database down");
    expect(await used()).toEqual(["2026-12-28", 1, 1]);
  });

  it("refuses limits and amounts that are no numbers", async () => {
    for (const dailyCredits of [0, -1, Number.NaN]) expect(() => open({ dailyCredits })).toThrow("positive");
    for (const micro of [-1, Number.NaN, Infinity]) await expect(open().reserve(micro)).rejects.toThrow("zero or more");
  });
});
