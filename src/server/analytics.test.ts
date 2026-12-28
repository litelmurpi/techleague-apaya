import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { catalogOffers, saleLines, sales } from "@/db/schema";
import type { Database } from "@/db/types";
import type { InventoryItem, SupplierQuote } from "@/lib/umkm-engine";
import { getSalesAnalytics, stockOutlook } from "./analytics";
import { createDemoSession, switchDemoRole } from "./demo";
import { createHandlers } from "./handlers";
import { createSale, voidSale } from "./pos";
import { sessionCookieHeader, signSession } from "./session";

let db: Database;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW }); // code that reads the clock itself is on the same day as the data
  db = await createPgliteDb();
});

/** Thursday 24 Dec 2026, 10.00 WIB. The synthetic history therefore covers 19 November to 23 December. */
const NOW = new Date("2026-12-24T03:00:00.000Z");
const HOUR = 3_600_000;

async function scenario() {
  const owner = (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor;
  const staff = (await switchDemoRole(db, owner, "STAFF")).actor;
  const [paket] = await db.select().from(catalogOffers).where(and(eq(catalogOffers.outletId, owner.outletId), eq(catalogOffers.name, "Paket Wisuda")));
  const sell = (key: string, qty: number, at = NOW) => createSale(db, staff, { cart: [{ offerId: paket.id, qty }], idempotencyKey: key }, at);
  const analytics = (from?: string, to?: string, now = NOW) => getSalesAnalytics(db, owner, { from, to }, now);
  return { owner, staff, paket, sell, analytics };
}

/** The same figures added up row by row, without the SQL under test. */
async function byHand(outletId: string, from: Date, to: Date) {
  const rows = await db.select({ sale: sales, line: saleLines }).from(saleLines).innerJoin(sales, eq(sales.id, saleLines.saleId)).where(eq(sales.outletId, outletId));
  const valid = rows.filter((r) => r.sale.status === "COMMITTED" && r.sale.createdAt >= from && r.sale.createdAt < to);
  const total = (f: (r: (typeof rows)[number]) => number) => valid.reduce((s, r) => s + f(r), 0);
  return {
    units: total((r) => r.line.qty),
    revenueIdr: total((r) => r.line.lineTotalIdr),
    cogsIdr: total((r) => r.line.unitHppIdr * r.line.qty),
    transactions: new Set(valid.map((r) => r.sale.id)).size,
  };
}

const wib = (date: string) => new Date(`${date}T00:00:00+07:00`);

describe("sales analytics", () => {
  it("defaults to the last seven days and matches the sale lines, day by day and product by product", async () => {
    const s = await scenario();
    const a = await s.analytics();
    expect(a.actual.period).toEqual({ from: "2026-12-18", to: "2026-12-24", timezone: "Asia/Jakarta" });
    const expected = await byHand(s.owner.outletId, wib("2026-12-18"), wib("2026-12-25"));
    expect(expected.units).toBeGreaterThan(100);
    expect(a.actual).toMatchObject({ ...expected, grossProfitIdr: expected.revenueIdr - expected.cogsIdr, observedDays: 7, coverage: 1, sourceKind: "synthetic" });

    const sum = (values: number[]) => values.reduce((x, y) => x + y, 0);
    for (const key of ["units", "revenueIdr", "cogsIdr", "grossProfitIdr"] as const) {
      expect(sum(a.series.map((d) => d.sales![key]))).toBe(a.actual[key]);
      expect(sum(a.products.map((p) => p[key]))).toBe(a.actual[key]);
    }
    expect(a.products[0].name).toBe("Kopi Susu Senja");
    expect(a.products.map((p) => p.units)).toEqual(a.products.map((p) => p.units).sort((x, y) => y - x));
  });

  it("AT-17/AT-18: a sale shows up with its HPP snapshot, and a void takes it out again", async () => {
    const s = await scenario();
    const before = (await s.analytics("2026-12-24", "2026-12-24")).actual;
    expect(before).toMatchObject({ units: 0, revenueIdr: 0, transactions: 0, grossMarginPct: null, coverage: 1, sourceKind: null });

    const { receipt } = await s.sell("k1", 2);
    // A later price change must not rewrite what was sold.
    await db.update(catalogOffers).set({ priceIdr: 99_000 }).where(eq(catalogOffers.id, s.paket.id));
    const after = await s.analytics("2026-12-24", "2026-12-24");
    expect(after.actual).toMatchObject({ units: 2, revenueIdr: 44_000, cogsIdr: 25_000, grossProfitIdr: 19_000, grossMarginPct: 43.18, transactions: 1 });
    expect(after.products).toEqual([{ offerId: s.paket.id, name: "Paket Wisuda", units: 2, revenueIdr: 44_000, cogsIdr: 25_000, grossProfitIdr: 19_000 }]);

    await voidSale(db, s.owner, receipt.saleId, { reason: "Salah input", version: receipt.version, idempotencyKey: "v1" }, NOW);
    expect((await s.analytics("2026-12-24", "2026-12-24")).actual).toEqual(before);
  });

  it("puts a sale on the outlet's calendar day, not the UTC day", async () => {
    const s = await scenario();
    await s.sell("before-midnight", 1, new Date("2026-12-24T16:59:59.000Z")); // 23.59.59 WIB on the 24th
    await s.sell("after-midnight", 3, new Date("2026-12-24T17:00:00.000Z")); // 00.00 WIB on the 25th
    const { series, granularity } = await s.analytics("2026-12-24", "2026-12-25", new Date("2026-12-25T03:00:00.000Z"));
    expect(granularity).toBe("day");
    expect(series.map((d) => [d.at, d.sales?.units])).toEqual([
      ["2026-12-24", 1],
      ["2026-12-25", 3],
    ]);
  });

  it("compares an unfinished day with the same hours, and a finished one with the full day", async () => {
    const s = await scenario();
    const today = await s.analytics("2026-12-24", "2026-12-24");
    const sameHours = await byHand(s.owner.outletId, wib("2026-12-23"), new Date(NOW.getTime() - 24 * HOUR));
    const fullDay = await byHand(s.owner.outletId, wib("2026-12-23"), wib("2026-12-24"));
    expect(sameHours.units).toBeGreaterThan(0);
    expect(sameHours.units).toBeLessThan(fullDay.units);
    expect(today.previous).toMatchObject({ ...sameHours, period: { from: "2026-12-23", to: "2026-12-23" } });

    const yesterday = await s.analytics("2026-12-23", "2026-12-23");
    expect(yesterday.actual).toMatchObject(fullDay);
    expect(yesterday.previous).toMatchObject(await byHand(s.owner.outletId, wib("2026-12-22"), wib("2026-12-23")));

    const week = await s.analytics();
    expect(week.previous).toMatchObject({
      period: { from: "2026-12-11", to: "2026-12-17" },
      ...(await byHand(s.owner.outletId, wib("2026-12-11"), new Date(NOW.getTime() - 7 * 24 * HOUR))),
    });
    expect(week.series.reduce((sum, p) => sum + p.previous!.revenueIdr, 0)).toBe(week.previous!.revenueIdr);
    expect(week.series.reduce((sum, p) => sum + p.previous!.transactions, 0)).toBe(week.previous!.transactions);
    expect(week.series.reduce((sum, p) => sum + (p.sales?.transactions ?? 0), 0)).toBe(week.actual.transactions);
  });

  it("splits a single day into hours, with hours still to come left empty", async () => {
    const s = await scenario();
    await s.sell("k1", 2); // 10.00 WIB
    const { granularity, series, actual, previous } = await s.analytics("2026-12-24", "2026-12-24");
    expect(granularity).toBe("hour");
    expect(series).toHaveLength(24);
    expect(series[9].sales).toMatchObject({ units: 0 });
    expect(series[10]).toMatchObject({ at: "2026-12-24T10", sales: { units: 2, revenueIdr: actual.revenueIdr } });
    expect(series[11]).toEqual({ at: "2026-12-24T11", sales: null, previous: null });
    expect(series.reduce((sum, p) => sum + (p.previous?.units ?? 0), 0)).toBe(previous!.units);
  });

  it("keeps unknown apart from zero: days before the first record are null and there is no comparison", async () => {
    const s = await scenario();
    const a = await s.analytics("2026-11-04", "2026-12-08");
    expect(a.series).toHaveLength(35);
    expect(a.series[14]).toEqual({ at: "2026-11-18", sales: null, previous: null });
    expect(a.series[15].sales!.units).toBeGreaterThan(0);
    expect((await s.analytics("2026-12-24", "2026-12-24")).actual).toMatchObject({ units: 0, observedDays: 1 }); // a quiet day is zero
    expect(a.actual).toMatchObject({ observedDays: 20, coverage: 20 / 35 });
    expect(a.previous).toBeNull();
    expect((await s.analytics("2026-12-04", "2026-12-23")).previous).toBeNull(); // 14 Nov to 3 Dec is only partly recorded

    const fresh = (await createDemoSession(db, "toko-ritel-karya-lokal", NOW)).actor; // starts without any sales
    const empty = await getSalesAnalytics(db, fresh, {}, NOW);
    expect(empty.actual).toMatchObject({ units: 0, observedDays: 0, coverage: 0, sourceKind: null });
    expect(empty.series.every((d) => d.sales === null)).toBe(true);
  });

  it("validates the period and cuts it at today", async () => {
    const s = await scenario();
    expect((await s.analytics("2026-12-20", "2027-01-05")).actual.period).toMatchObject({ from: "2026-12-20", to: "2026-12-24" });
    for (const [from, to] of [["kemarin", undefined], ["2026-02-30", undefined], ["2026-12-20", "2026-12-19"], ["2026-12-25", "2026-12-26"], ["2025-01-01", undefined]]) {
      await expect(s.analytics(from, to), `${from}..${to}`).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });
    }
  });

  it("AT-09: STAFF gets 403 without figures, no session gets 401, and other outlets stay out", async () => {
    const s = await scenario();
    const other = await scenario();
    await other.sell("other", 5);
    expect((await s.analytics("2026-12-24", "2026-12-24")).actual.units).toBe(0);

    const h = createHandlers(async () => db);
    const get = async (cookie?: string) => {
      const res = await h.analyticsGet(new Request("http://localhost/api/dashboard/analytics", { headers: cookie ? { cookie } : {} }));
      return { status: res.status, body: JSON.stringify(await res.json()) };
    };
    expect((await get()).status).toBe(401);
    const cookieFor = async (actor: typeof s.owner) => sessionCookieHeader(await signSession({ uid: actor.userId, wid: actor.workspaceId, oid: actor.outletId })).split(";")[0];
    const denied = await get(await cookieFor(s.staff));
    expect(denied.status).toBe(403);
    expect(denied.body).not.toMatch(/revenueIdr|cogsIdr|grossProfit/);
    const allowed = await get(await cookieFor(s.owner));
    expect(allowed.status).toBe(200);
    expect(JSON.parse(allowed.body).data.actual.revenueIdr).toBeGreaterThan(0);
  });

  it("puts what is out of stock in the demo outlet first", async () => {
    const s = await scenario();
    const { stock } = await s.analytics();
    expect(stock[0]).toMatchObject({ name: "Sirup Karamel", status: "OUT", available: 0, leadTimeDays: null });
  });
});

describe("stockOutlook", () => {
  const item = (id: string, stock: number | null): InventoryItem => ({ id, name: id, kind: "RAW_MATERIAL", baseUnit: "g", unitCostIdr: 1, stock, isPerishable: false });
  const quote = (itemId: string, leadTimeDays: number, isActive = true) => ({ itemId, leadTimeDays, isActive }) as SupplierQuote;

  it("counts ingredient use on the day of the sale: a void corrects that day, whenever it is made", async () => {
    const s = await scenario();
    const usage = async () => (await s.analytics()).stock.find((a) => a.name === "Susu Oat")!.avgDailyUse!;
    const stock = async () => (await s.analytics()).stock.find((a) => a.name === "Susu Oat")!.available!;
    const at = (days: number) => new Date(NOW.getTime() - days * 24 * HOUR);
    const undo = (receipt: { saleId: string; version: number }, key: string, when: Date) =>
      voidSale(db, s.owner, receipt.saleId, { reason: "Salah input", version: receipt.version, idempotencyKey: key }, when);
    const [base, stocked] = [await usage(), await stock()];

    // Sold nine days ago, before the seven-day window; voided inside it.
    const old = await s.sell("old", 1, at(9));
    expect([await usage(), await stock()]).toEqual([base, stocked - 300]);
    await undo(old.receipt, "v-old", at(1));
    expect([await usage(), await stock()]).toEqual([base, stocked]);

    // Sold inside the window: counted until it is voided, also when that happens today, after the window.
    const recent = await s.sell("recent", 7, at(3));
    expect(await usage()).toBeCloseTo(base + 300, 0);
    await undo(recent.receipt, "v-recent", NOW);
    expect([await usage(), await stock()]).toEqual([base, stocked]);
  });

  it("warns when stock runs out within the fastest active lead time plus one day, compared before rounding", () => {
    const items = [item("aman", 301), item("tipis", 300), item("habis", 0), item("kosong", null), item("diam", 1), item("tanpa-supplier", 5)];
    const quotes = [quote("aman", 2), quote("tipis", 5), quote("tipis", 2), quote("tipis", 1, false), quote("habis", 1), quote("tanpa-supplier", 9, false)];
    const usage = new Map([["aman", 100], ["tipis", 100], ["habis", 10], ["tanpa-supplier", 100]]);
    expect(stockOutlook(items, quotes, usage).map((a) => [a.itemId, a.status, a.daysLeft, a.leadTimeDays])).toEqual([
      ["habis", "OUT", 0, 1],
      ["tipis", "LOW", 3, 2],
      ["kosong", "UNKNOWN", null, null],
      ["tanpa-supplier", "OK", 0.1, null], // the lead time is unknown, so nothing is claimed about it
      ["aman", "OK", 3, 2],
      ["diam", "OK", null, null],
    ]);
  });
});
