import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { businessInsights, catalogOffers, chatConversations, inventoryItems, poDrafts, purchaseOrders, sales, stockEpisodes, stockMovements, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { buildClosedLoopPromoContext } from "@/lib/ai/learning";
import type { ActorScope as AgentScope } from "@/lib/ai/memory";
import { getSalesAnalytics } from "./analytics";
import { approveDraft, listPlans } from "./approvals";
import { updateItem, updatePolicy } from "./business-data";
import { listChat } from "./chat-history";
import { createDemoSession, resetDemo, switchDemoRole } from "./demo";
import { dispatchEvents } from "./dispatcher";
import { recordEvaluation } from "./evaluations";
import { runHqChat } from "./hq-chat";
import { loadMemory } from "./memory";
import { createPlan } from "./plans";
import { createSale, voidSale } from "./pos";
import { runSchedules, startDemoSchedules } from "./reports";
import type { ActorScope } from "./session";
import { adjustStock, listInventory } from "./stock";

let db: Database;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW }); // code that reads the clock itself is on the same day as the data
  db = await createPgliteDb();
});
afterAll(() => {
  vi.useRealTimers();
});

const NOW = new Date("2026-12-24T03:00:00.000Z"); // Thursday 24 Dec, 10.00 WIB
const wib = (date: string, time = "07:00") => new Date(`${date}T${time}:00+07:00`);
let key = 0;

async function scenario(preset: "kedai-kopi-senja" | "toko-ritel-karya-lokal" = "kedai-kopi-senja") {
  const owner = (await createDemoSession(db, preset, NOW)).actor;
  await db.update(workspaces).set({ expiresAt: null }).where(eq(workspaces.id, owner.workspaceId)); // these tests run for days
  const offers = await db.select().from(catalogOffers).where(eq(catalogOffers.outletId, owner.outletId));
  const items = await db.select().from(inventoryItems).where(eq(inventoryItems.outletId, owner.outletId));
  const paket = offers.find((o) => o.name === "Paket Wisuda") ?? offers.find((o) => o.priceIdr !== null)!;
  const sell = async (now: Date, qty = 1, promoRef?: string) =>
    (await createSale(db, owner, { cart: [{ offerId: paket.id, qty }], promoRef, idempotencyKey: `s${++key}` }, now)).receipt.saleId;
  const undo = async (saleId: string, now: Date) => {
    await voidSale(db, owner, saleId, { reason: "Salah input", version: 1, idempotencyKey: `v${++key}` }, now);
    await dispatchEvents(db, { outletId: owner.outletId, now });
  };
  const run = (now: Date) => runSchedules(db, { outletId: owner.outletId, now });
  const rows = () => db.select().from(businessInsights).where(eq(businessInsights.outletId, owner.outletId)).orderBy(asc(businessInsights.createdAt), asc(businessInsights.revision));
  const shown = async (now = NOW) => (await getSalesAnalytics(db, owner, {}, now)).insights;
  return { owner, paket, itemId: (name: string) => items.find((i) => i.name === name)!.id, sell, undo, run, rows, shown };
}

const as = (actor: ActorScope, agentRole: AgentScope["agentRole"], threadId?: string): AgentScope => ({
  workspaceId: actor.workspaceId,
  outletId: actor.outletId,
  actorRole: agentRole === "STAFF" ? "STAFF" : "OWNER",
  agentRole,
  actorId: actor.userId,
  threadId,
});

describe("weekday and weekend demand (AT-23)", () => {
  it("is calculated from the closed days on record, with its evidence", async () => {
    const s = await scenario();
    await startDemoSchedules(db, s.owner.outletId, NOW);
    await s.sell(NOW, 9); // today is not closed

    const history = await getSalesAnalytics(db, s.owner, { from: "2026-11-19", to: "2026-12-23" }, NOW);
    const unitsOn = (weekend: boolean) =>
      history.series.filter((d) => [0, 6].includes(new Date(d.at).getUTCDay()) === weekend).reduce((sum, d) => sum + d.sales!.units, 0);
    const [weekendUnits, weekdayUnits] = [unitsOn(true), unitsOn(false)];
    const [insight, ...others] = await s.shown();
    expect(others).toEqual([]);
    expect(insight).toMatchObject({
      status: "CURRENT", revision: 1, sampleCount: 35, coverage: 1, sourceKind: "synthetic", supersedesId: null,
      period: { start: "2026-11-19", endExclusive: "2026-12-24", timezone: "Asia/Jakarta" },
      value: { weekendDays: 10, weekdayDays: 25, weekendUnits, weekdayUnits, weekendMeanUnits: weekendUnits / 10, weekdayMeanUnits: weekdayUnits / 25 },
    });
    expect(insight.value!.relativeLiftPct).toBeCloseTo((weekendUnits / 10 / (weekdayUnits / 25) - 1) * 100, 9);
  });

  it("gives one active row, however often it runs, and the next day takes its place", async () => {
    const s = await scenario();
    await startDemoSchedules(db, s.owner.outletId, NOW);
    await s.run(NOW);
    expect((await s.rows()).map((r) => r.status)).toEqual(["CURRENT"]);
    await s.sell(NOW, 2);
    const [first] = await s.rows();

    await s.run(wib("2026-12-25"));
    await s.run(wib("2026-12-25", "23:00"));
    const rows = await s.rows();
    expect(rows.map((r) => [r.periodEndExclusive, r.status, r.revision])).toEqual([
      ["2026-12-24", "SUPERSEDED", 1],
      ["2026-12-25", "CURRENT", 1],
    ]);
    expect(rows[0]).toEqual({ ...first, status: "SUPERSEDED" });
    expect(rows[1]).toMatchObject({ supersedesId: first.id, sampleCount: 36, valueJson: { closedDays: 36 } });
  });

  it("leaves out a closed day without a recorded sale instead of counting it as zero", async () => {
    const s = await scenario();
    await startDemoSchedules(db, s.owner.outletId, NOW);
    const [before] = await s.shown();
    await s.sell(wib("2026-12-26", "10:00"), 11); // the shop was closed on the 24th and 25th
    await s.run(wib("2026-12-27"));
    const [after] = await s.shown(wib("2026-12-27"));
    expect(after).toMatchObject({ status: "CURRENT", sampleCount: 36, period: { start: "2026-11-19", endExclusive: "2026-12-27" } });
    expect(after.coverage).toBeCloseTo(36 / 38, 9);
    expect(after.value).toMatchObject({ weekendDays: 11, weekdayDays: 25, weekdayMeanUnits: before.value!.weekdayMeanUnits, weekendUnits: before.value!.weekendUnits + 11 });
  });

  it("counts a day whose only sale was voided: the till was used and sold nothing", async () => {
    const s = await scenario();
    await s.undo(await s.sell(NOW, 3), NOW);
    await s.run(wib("2026-12-25"));
    expect((await s.shown(wib("2026-12-25")))[0]).toMatchObject({ sampleCount: 36, coverage: 1, value: { weekdayDays: 26 } });
  });

  it("reads at most the last eight weeks", async () => {
    const s = await scenario();
    await s.run(wib("2027-01-20"));
    expect((await s.shown(wib("2027-01-20")))[0]).toMatchObject({ status: "CURRENT", sampleCount: 29, coverage: 29 / 56, period: { start: "2026-11-25", endExclusive: "2027-01-20" } });
  });

  it("a void in the period gives one new revision and names the void; a void outside it changes nothing", async () => {
    const s = await scenario();
    const saleId = await s.sell(NOW, 4);
    const other = await s.sell(NOW, 1);
    const at = wib("2026-12-25", "08:00");
    await s.run(at);
    const [before] = await s.shown(at);

    await s.undo(await s.sell(at, 2), at); // sold today, so in no closed day
    expect((await s.shown(at))[0]).toEqual(before);

    await s.undo(saleId, at);
    await dispatchEvents(db, { outletId: s.owner.outletId, now: at });
    await s.run(at);
    const [after] = await s.shown(at);
    expect(after).toMatchObject({ status: "CURRENT", revision: 2, supersedesId: before.id, period: before.period });
    expect(after.value!.weekdayUnits).toBe(before.value!.weekdayUnits - 4);
    const old = (await s.rows()).find((r) => r.id === before.id)!;
    expect(old).toMatchObject({ status: "SUPERSEDED", staleBy: { entityType: "pos_correction", id: saleId }, valueJson: { weekdayUnits: before.value!.weekdayUnits } });

    await s.undo(other, at);
    expect((await s.shown(at))[0]).toMatchObject({ revision: 3 });
  });

  it("a void that the calculation already knew gives no second row", async () => {
    const s = await scenario();
    const saleId = await s.sell(NOW);
    const at = wib("2026-12-25", "08:00");
    await voidSale(db, s.owner, saleId, { reason: "Salah input", version: 1, idempotencyKey: `v${++key}` }, at);
    await s.run(at); // before the dispatcher
    await dispatchEvents(db, { outletId: s.owner.outletId, now: at });
    expect((await s.rows()).filter((r) => r.periodEndExclusive === "2026-12-25")).toMatchObject([{ status: "CURRENT", revision: 1, staleBy: null }]);
  });

  it("says that there is too little data instead of giving a figure", async () => {
    const s = await scenario("toko-ritel-karya-lokal");
    await s.run(wib("2026-12-25"));
    expect(await s.rows()).toEqual([]); // nothing was ever sold
    await s.sell(wib("2026-12-25", "10:00"));
    await s.run(wib("2026-12-28"));
    expect((await s.shown(wib("2026-12-28")))[0]).toMatchObject({ status: "INSUFFICIENT_DATA", value: null, sampleCount: 1, coverage: 1 / 3 });
    const { store } = (await loadMemory(db, s.owner))!;
    expect(store.listRelevantInsights(as(s.owner, "HQ")).data).toEqual([]);
  });

  it("is not for staff, and goes with the demo", async () => {
    const s = await scenario();
    await startDemoSchedules(db, s.owner.outletId, NOW);
    const staff = (await switchDemoRole(db, s.owner, "STAFF")).actor;
    await expect(getSalesAnalytics(db, staff, {}, NOW)).rejects.toMatchObject({ status: 403 });
    await resetDemo(db, s.owner, NOW);
    expect(await s.rows()).toEqual([]);
  });
});

describe("memory of a new run (AT-22, AT-24)", () => {
  /** A finished promo with two units from the till, at an HPP that rose after the plan, and three reported by the owner. */
  async function evaluated() {
    const s = await scenario();
    await startDemoSchedules(db, s.owner.outletId, NOW);
    const plan = await createPlan(db, s.owner, { offerId: s.paket.id, targetQty: 50, priceIdr: 22_000 }, NOW);
    if (plan.status !== "CREATED") throw new Error(plan.status);
    for (const id of plan.draftIds) await approveDraft(db, s.owner, id, { idempotencyKey: id, version: 1 }, NOW);
    const [oat] = await db.select().from(inventoryItems).where(eq(inventoryItems.id, s.itemId("Susu Oat")));
    await updateItem(db, s.owner, { id: oat.id, version: oat.version, unitCostIdr: Number(oat.unitCostIdr) * 2 }, NOW);
    await s.sell(NOW, 2, plan.planId);
    const evaluate = async (units: number) => {
      const posRef = (await listPlans(db, s.owner)).find((p) => p.id === plan.planId)!.posSales.ref;
      return (await recordEvaluation(db, s.owner, plan.planId, { source: "MANUAL", actualUnitsSold: units, posRef, idempotencyKey: `e${++key}` })).evaluation;
    };
    return { ...s, planId: plan.planId, evaluate, evaluation: await evaluate(5) };
  }

  it("brings the outcome of the earlier promo together with the cost, stock and policy of now, and changes nothing", async () => {
    const s = await evaluated();
    expect(s.evaluation.posCogsIdr).toBeGreaterThan(2 * s.evaluation.hppIdr);
    const count = async () => [
      await db.$count(stockMovements, eq(stockMovements.outletId, s.owner.outletId)),
      await db.$count(purchaseOrders, eq(purchaseOrders.outletId, s.owner.outletId)),
      await db.$count(poDrafts, eq(poDrafts.promoPlanId, s.planId)),
    ];
    const oat = s.itemId("Susu Oat");
    const contextFor = async (agent: AgentScope["agentRole"]) => {
      const { store, readFixture } = (await loadMemory(db, s.owner))!;
      return buildClosedLoopPromoContext(store, as(s.owner, agent), readFixture, s.paket.id).data!;
    };
    const stockOf = async () => (await contextFor("OPS")).currentFacts.components.find((c) => c.itemId === oat)!.stock!;

    for (const agent of ["HQ", "FINANCE", "OPS"] as const) {
      expect((await contextFor(agent)).priorOutcomes).toEqual([
        { outcomeId: s.evaluation.id, planId: s.planId, planVersion: 1, offerId: s.paket.id, actualUnits: 5, targetUnits: 50, sourceKind: "synthetic", asOf: s.evaluation.createdAt, ownerDecision: "APPROVED" },
      ]);
    }
    const stock = await stockOf();
    const before = await count();
    await contextFor("HQ");
    expect(await count()).toEqual(before);

    await s.sell(NOW, 1);
    expect(await stockOf()).toBeLessThan(stock); // the next run sees the sale
    await updatePolicy(db, s.owner, { version: 1, marginMinPct: 45 }, NOW);
    const { currentFacts } = await contextFor("HQ");
    expect(currentFacts).toMatchObject({ policy: { marginThresholdPct: 45 }, referencePriceIdr: s.paket.priceIdr });
    expect(currentFacts.hppIdr).toBeGreaterThan(s.evaluation.hppIdr);
  });

  it("brings the demand pattern of the outlet to a new run, and the corrected one after a void", async () => {
    const s = await scenario();
    const saleId = await s.sell(NOW);
    const at = wib("2026-12-25", "08:00");
    await s.run(at);
    /** Loaded again every time, as a server that was restarted does. */
    const patternFor = async (agent: AgentScope["agentRole"]) => {
      const { store, readFixture } = (await loadMemory(db, s.owner))!;
      return buildClosedLoopPromoContext(store, as(s.owner, agent), readFixture, s.paket.id).data!.relevantInsights;
    };
    const stored = (await s.rows()).find((r) => r.status === "CURRENT")!;
    for (const agent of ["HQ", "FINANCE", "OPS"] as const) {
      expect(await patternFor(agent)).toMatchObject([{ id: stored.id, kind: "WEEKDAY_WEEKEND_DEMAND", subjectRef: { entityType: "workspace", id: s.owner.workspaceId }, sampleCount: 36, coverage: 1 }]);
    }
    expect(await patternFor("CREATIVE")).toEqual([]);

    await voidSale(db, s.owner, saleId, { reason: "Salah input", version: 1, idempotencyKey: `v${++key}` }, at);
    await dispatchEvents(db, { outletId: s.owner.outletId, now: at });
    const [corrected, ...more] = await patternFor("HQ");
    expect(more).toEqual([]);
    expect(corrected.revision).toBe(stored.revision + 1);
    expect((corrected.value as { totalUnits: number }).totalUnits).toBe((stored.valueJson as { totalUnits: number }).totalUnits - 1);
  });

  it("keeps the two parts of the HPP, and only the newest evaluation of a plan counts", async () => {
    const s = await evaluated();
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    const second = await s.evaluate(7);
    vi.setSystemTime(NOW);
    const { store } = (await loadMemory(db, s.owner))!;
    expect(store.listPromoOutcomes(as(s.owner, "FINANCE")).data).toMatchObject([
      { id: second.id, actualUnitsSold: 7, actualCogsIdr: second.actualCogsIdr, actualGrossProfitIdr: second.actualGrossProfitIdr, posUnits: 2, posCogsIdr: second.posCogsIdr },
    ]);
  });

  it("gives staff and other outlets nothing of it", async () => {
    const s = await evaluated();
    const { store, readFixture } = (await loadMemory(db, s.owner))!;
    const staff = as(s.owner, "STAFF");
    expect(store.listPromoOutcomes(staff).status).toBe("forbidden");
    expect(store.listPromoOutcomeSummaries(staff, { offerId: s.paket.id }).status).toBe("forbidden");
    expect(store.listRelevantInsights(staff).data).toEqual([]);
    expect(store.listPromoOutcomes(as(s.owner, "OPS")).status).toBe("forbidden"); // Ops gets the summary without money
    const related = store.getRelatedContext(staff, readFixture, { entityRef: { entityType: "offer", id: s.paket.id, sourceKind: "synthetic" } });
    expect(related.status).toBe("ok");
    expect(JSON.stringify(related.data)).not.toMatch(/Cogs|hpp|unitCost|pricePerPack|Profit|Revenue/i);

    const other = await scenario();
    expect(await loadMemory(db, { workspaceId: other.owner.workspaceId, outletId: s.owner.outletId })).toBeNull();
    const theirs = (await loadMemory(db, other.owner))!;
    expect(theirs.store.listPromoOutcomes(as(other.owner, "HQ")).data).toEqual([]);
    expect(theirs.store.listPromoOutcomes(as(s.owner, "HQ")).data).toEqual([]);
  });

  it("holds one conversation, and only for the user who had it", async () => {
    const s = await scenario();
    await runHqChat(db, s.owner, { clientMessageId: "m1", message: "Siapkan 50 Paket Wisuda harga Rp22.000." });
    const said = (await listChat(db, s.owner)).map((m) => m.text);
    const [{ id: threadId }] = await db.select().from(chatConversations).where(eq(chatConversations.outletId, s.owner.outletId));
    const threadOf = async (actor: ActorScope, from = s.owner) => {
      const { store, readFixture } = (await loadMemory(db, from, { actor, threadId }))!;
      const context = store.getContextForTask(as(actor, "HQ", threadId), readFixture, {
        taskType: "PROMO_PLANNING", threadRef: threadId, entityRefs: [{ entityType: "workspace", id: from.workspaceId, sourceKind: "synthetic" }],
      });
      return "data" in context && context.data ? context.data.artifacts.thread.map((t) => t.content) : context.status;
    };
    expect(await threadOf(s.owner)).toEqual(said.filter(Boolean));
    const staff = (await switchDemoRole(db, s.owner, "STAFF")).actor;
    expect(await threadOf({ ...staff, role: "OWNER" })).toEqual([]); // another user of the same outlet
    const other = await scenario();
    expect(await threadOf(other.owner, other.owner)).toEqual([]);
  });

  it("knows the shortages of an item, open and over", async () => {
    const s = await scenario();
    const oat = s.itemId("Susu Oat");
    const count = async (qty: number, minute: number) => {
      const at = new Date(NOW.getTime() + minute * 60_000);
      const item = (await listInventory(db, s.owner)).items.find((i) => i.itemId === oat)!;
      await adjustStock(db, s.owner, { items: [{ itemId: oat, counted: qty, version: item.version, unit: "ml" }], reason: "Hitung fisik", idempotencyKey: `c${++key}` }, at);
      await dispatchEvents(db, { outletId: s.owner.outletId, now: at });
    };
    const episodes = async () => (await loadMemory(db, s.owner))!.store.listStockEpisodes(as(s.owner, "OPS"), { itemId: oat }).data!;
    await count(1_500, 0);
    expect(await episodes()).toMatchObject([{ status: "OPEN", availableAtOpen: 1_500, threshold: 7_714, unit: "ml", sourceKind: "synthetic" }]);
    await count(4_000, 1); // healthy again, although below the target of the order
    expect(await episodes()).toMatchObject([{ status: "CLOSED", availableAtOpen: 1_500, availableAtClose: 4_000, closedAt: new Date(NOW.getTime() + 60_000).toISOString() }]);
    expect(await db.$count(stockEpisodes, and(eq(stockEpisodes.outletId, s.owner.outletId), eq(stockEpisodes.status, "OPEN")))).toBe(0);
  });

  it("does not hand real data to the reader that only takes synthetic data", async () => {
    const s = await scenario();
    await db.update(workspaces).set({ isDemo: false }).where(eq(workspaces.id, s.owner.workspaceId));
    await db.update(sales).set({ isSynthetic: false }).where(eq(sales.outletId, s.owner.outletId));
    await s.run(wib("2026-12-25"));
    const { store, readFixture } = (await loadMemory(db, s.owner))!;
    expect(buildClosedLoopPromoContext(store, as(s.owner, "HQ"), readFixture, s.paket.id)).toMatchObject({ status: "invalid_input", issues: [{ code: "INVALID_FIXTURE" }] });
    expect(store.listRelevantInsights(as(s.owner, "FINANCE")).data).toMatchObject([{ kind: "WEEKDAY_WEEKEND_DEMAND", sourceKind: "actual", sampleCount: 35 }]);
  });
});
