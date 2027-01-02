import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, gte, lt } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { catalogOffers, inventorySnapshots, offerComponents, poDrafts, sales, stockMovements } from "@/db/schema";
import type { Database } from "@/db/types";
import { createPromoPlan } from "./approvals";
import { createDemoSession, switchDemoRole } from "./demo";
import { getForecast } from "./forecasts";
import { createHandlers } from "./handlers";
import { createSale } from "./pos";
import { sessionCookieHeader, signSession } from "./session";

/** Thursday 24 Dec 2026, 10.00 WIB: 35 closed days with sales. */
const NOW = new Date("2026-12-24T03:00:00.000Z");
const wib = (date: string) => new Date(`${date}T00:00:00+07:00`);
let db: Database;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  db = await createPgliteDb();
});

async function scenario() {
  const owner = (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor;
  const staff = (await switchDemoRole(db, owner, "STAFF")).actor;
  const [menu] = await db.select().from(catalogOffers).where(and(eq(catalogOffers.outletId, owner.outletId), eq(catalogOffers.name, "Kopi Susu Senja")));
  return { owner, staff, menu, forecast: (horizon?: string) => getForecast(db, owner, { horizon }, NOW) };
}
const forget = (outletId: string, from: string, to: string) =>
  db.delete(sales).where(and(eq(sales.outletId, outletId), gte(sales.createdAt, wib(from)), lt(sales.createdAt, wib(to))));

describe("sales forecast", () => {
  it("covers the seven days from today, and the parts match the totals", async () => {
    const s = await scenario();
    const f = await s.forecast();
    expect(f).toMatchObject({ status: "BASELINE", sourceKind: "forecast", inputSourceKind: "synthetic", horizon: "7d", cutoff: "2026-12-23", observedDays: 35, coverage: 1 });
    expect(f.period).toEqual({ from: "2026-12-24", to: "2026-12-30", timezone: "Asia/Jakarta" });
    expect(f.daily.map((d) => d.date)).toEqual(f.items[0].points.map((p) => p.date));
    expect(f.daily).toHaveLength(7);
    const total = f.items.flatMap((m) => m.points).reduce((n, p) => n + p.value, 0);
    expect(f.totals.units).toBeGreaterThan(100);
    expect(Math.abs(total - f.totals.units)).toBeLessThan(f.items.length);
    expect(f.totals.revenueIdr).toBeGreaterThan(0);
    expect((await s.forecast("1d")).daily).toHaveLength(1);
  });

  it("takes what was sold today out of the need, because it left the stock already", async () => {
    const s = await scenario();
    const before = await s.forecast();
    await createSale(db, s.staff, { cart: [{ offerId: s.menu.id, qty: 2 }], idempotencyKey: "today" }, NOW);
    const after = await s.forecast();
    expect(after.totals).toEqual(before.totals); // an unfinished day teaches the forecast nothing
    const lower = after.ingredients.filter((i) => i.need < before.ingredients.find((b) => b.itemId === i.itemId)!.need);
    expect(lower.length).toBeGreaterThan(0);
    for (const item of lower) {
      const old = before.ingredients.find((b) => b.itemId === item.itemId)!;
      expect(old.need - item.need).toBeCloseTo(old.stock! - item.stock!, 3);
      expect(item.shortage).toBe(old.shortage);
    }
  });

  it("puts shortages first, says so when stock is unknown, and names an open draft", async () => {
    const s = await scenario();
    const recipe = (await db.select().from(offerComponents).where(eq(offerComponents.offerId, s.menu.id))).map((c) => c.inventoryItemId);
    const short = (await s.forecast()).ingredients.filter((i) => i.hasSupplier && i.shortage! > 0);
    // The plan below buys the first; the second must be outside its recipe, or the plan has no stock to calculate with.
    const first = short.find((i) => recipe.includes(i.itemId))!, second = short.find((i) => !recipe.includes(i.itemId))!;
    expect(first.shortage).toBeCloseTo(first.need - first.incoming - first.stock!, 3);
    await db.update(inventorySnapshots).set({ stockBaseUnit: null }).where(eq(inventorySnapshots.inventoryItemId, second.itemId));
    const f = await s.forecast();
    expect(f.ingredients.find((i) => i.itemId === second.itemId)).toMatchObject({ stock: null, shortage: null, openDraftId: null });
    const shortages = f.ingredients.map((i) => (i.shortage ?? 0) > 0);
    expect(shortages.lastIndexOf(true)).toBeLessThan(shortages.indexOf(false));

    expect(f.ingredients.every((i) => i.openDraftId === null)).toBe(true);
    await createPromoPlan(db, s.owner, { offerId: s.menu.id, targetQty: 200, priceIdr: 30_000, idempotencyKey: "plan" }, NOW);
    const drafts = await db.select().from(poDrafts).where(eq(poDrafts.outletId, s.owner.outletId));
    expect((await s.forecast()).ingredients.find((i) => i.itemId === first.itemId)!.openDraftId).toBe(
      drafts.find((d) => (d.itemsJson as { items: { itemId: string }[] }).items.some((i) => i.itemId === first.itemId))!.id
    );
  });

  it("needs seven recorded days and does not count a day without a sale", async () => {
    const s = await scenario();
    await forget(s.owner.outletId, "2026-11-01", "2026-12-17"); // 17 to 23 December stay
    expect(await s.forecast()).toMatchObject({ status: "BASELINE", observedDays: 7, coverage: 1 });
    await forget(s.owner.outletId, "2026-12-20", "2026-12-21");
    expect(await s.forecast()).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "TOO_FEW_DAYS", observedDays: 6, coverage: 6 / 7, items: [], daily: [], ingredients: [], totals: { units: 0 } });
  });

  it("says nothing when the last seven closed days have no sale, also when the till opens again today", async () => {
    const s = await scenario();
    await forget(s.owner.outletId, "2026-12-18", "2026-12-24"); // 17 December is the seventh day back
    expect(await s.forecast()).toMatchObject({ status: "BASELINE", unavailableReason: null, observedDays: 29 });
    await forget(s.owner.outletId, "2026-12-17", "2026-12-18");
    const stale = { status: "UNAVAILABLE", unavailableReason: "NO_RECENT_SALES", observedDays: 28, totals: { units: 0, revenueIdr: 0 }, daily: [], items: [], ingredients: [] };
    expect(await s.forecast()).toMatchObject(stale);
    await createSale(db, s.staff, { cart: [{ offerId: s.menu.id, qty: 1 }], idempotencyKey: "open-again" }, NOW);
    expect(await s.forecast()).toMatchObject(stale); // today is not closed yet
  });

  it("leaves out inactive menus and other outlets, and writes nothing", async () => {
    const s = await scenario();
    const other = await scenario();
    await db.update(catalogOffers).set({ isActive: false }).where(eq(catalogOffers.id, s.menu.id));
    const count = () => Promise.all([db.$count(sales), db.$count(stockMovements), db.$count(poDrafts)]);
    const before = await count();
    const f = await s.forecast();
    expect(await count()).toEqual(before);
    expect(f.items.map((m) => m.entityId)).not.toContain(s.menu.id);
    const theirs = new Set((await other.forecast()).items.map((m) => m.entityId));
    expect(f.items.some((m) => theirs.has(m.entityId))).toBe(false);
  });

  it("is for the OWNER only and refuses an unknown horizon", async () => {
    const s = await scenario();
    const handlers = createHandlers(async () => db);
    const get = async (actor: typeof s.owner | null, query = "") =>
      handlers.forecastsGet(new Request(`http://localhost/api/forecasts${query}`, actor ? { headers: { cookie: sessionCookieHeader(await signSession({ uid: actor.userId, wid: actor.workspaceId, oid: actor.outletId })).split(";")[0] } } : {}));
    expect((await get(null)).status).toBe(401);
    const refused = await get(s.staff);
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toMatch(/revenue/i);
    expect((await get(s.owner, "?horizon=30d")).status).toBe(400);
    expect((await get(s.owner, "?horizon=toString")).status).toBe(400);
    const ok = await get(s.owner, "?horizon=3d");
    expect(ok.status).toBe(200);
    expect((await ok.json()).data).toMatchObject({ horizon: "3d", nextCursor: null });
  });
});
