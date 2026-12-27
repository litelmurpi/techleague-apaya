import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { campaignEvaluations, catalogOffers, inventoryItems } from "@/db/schema";
import type { Database } from "@/db/types";
import { getSalesAnalytics } from "./analytics";
import { listAudit, listPlans } from "./approvals";
import { updateItem } from "./business-data";
import { createDemoSession, switchDemoRole } from "./demo";
import { ApiError } from "./errors";
import { recordEvaluation } from "./evaluations";
import { runHqChat } from "./hq-chat";
import { createPlan } from "./plans";
import { createSale, voidSale } from "./pos";

let db: Database;
beforeAll(async () => {
  db = await createPgliteDb();
});

const NOW = new Date("2026-12-24T03:00:00.000Z");
const PRICE = 22_000;
const HPP = 12_500;
let key = 0;

/** A ready plan for 10 Paket Wisuda (the demo stock covers it, so no draft is needed). */
async function scenario() {
  const owner = (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor;
  const staff = (await switchDemoRole(db, owner, "STAFF")).actor;
  const offers = await db.select().from(catalogOffers).where(eq(catalogOffers.outletId, owner.outletId));
  const idOf = (name: string) => offers.find((o) => o.name === name)!.id;
  const created = await createPlan(db, owner, { offerId: idOf("Paket Wisuda"), targetQty: 10, priceIdr: PRICE }, NOW);
  if (created.status !== "CREATED") throw new Error("plan failed");
  const planId = created.planId;
  const sell = async (qty: number, promoRef: string | null = planId, extra: { offerId: string; qty: number }[] = []) =>
    (await createSale(db, staff, { cart: [{ offerId: idOf("Paket Wisuda"), qty }, ...extra], promoRef, idempotencyKey: `s${++key}` }, NOW)).receipt;
  const undo = (saleId: string) => voidSale(db, owner, saleId, { reason: "Salah input", version: 1, idempotencyKey: `v${++key}` }, NOW);
  const plan = async () => (await listPlans(db, owner)).find((p) => p.id === planId)!;
  /** Saves what the page shows now, unless `posRef` says that it was opened earlier. */
  const evaluate = async (source: unknown, actualUnitsSold: unknown, idempotencyKey = `e${++key}`, posRef?: string, notes?: string) =>
    recordEvaluation(db, owner, planId, { source, actualUnitsSold, idempotencyKey, posRef: posRef ?? (await plan()).posSales.ref, notes });
  const stored = () => db.$count(campaignEvaluations, eq(campaignEvaluations.promoPlanId, planId));
  return { owner, idOf, planId, sell, undo, evaluate, plan, stored };
}

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (e: ApiError) => ({ status: e.status, code: e.code, details: e.extra.details })
  );

describe("evaluation from till sales (AT-16)", () => {
  it("counts only committed sales of the promo, and only the promo's own menu", async () => {
    const s = await scenario();
    expect((await s.plan()).posSales).toEqual({ units: 0, cogsIdr: 0, transactions: 0, ref: "none" });
    await s.sell(2, s.planId, [{ offerId: s.idOf("Kopi Susu Senja"), qty: 3 }]);
    await s.sell(1);
    await s.sell(4, null); // regular price, not this promo
    await s.undo((await s.sell(1)).saleId);
    await (await scenario()).sell(1); // another outlet
    expect((await s.plan()).posSales).toEqual({ units: 3, cogsIdr: 3 * HPP, transactions: 2, ref: expect.stringMatching(/^[0-9a-f]{32}$/) });

    const { evaluation } = await s.evaluate("POS", 3);
    expect(evaluation).toMatchObject({
      source: "POS", posUnits: 3, actualUnitsSold: 3, unitVariance: -7, achievementPct: 30,
      actualRevenueIdr: 3 * PRICE, actualCogsIdr: 3 * HPP, actualGrossProfitIdr: 3 * (PRICE - HPP), revenueVarianceIdr: -7 * PRICE,
    });
    expect((await s.plan()).evaluations).toEqual([evaluation]);
    const [event] = (await listAudit(db, s.owner)).items;
    expect(event).toMatchObject({ action: "EVALUATION_RECORDED", payload: { source: "Dari kasir", actualUnitsSold: 3 } });
  });

  it("never adds a manual figure to the till: the figure is the total and cannot be below the till", async () => {
    const s = await scenario();
    await s.sell(3);
    expect(await refusal(s.evaluate("MANUAL", 2))).toEqual({ status: 422, code: "BELOW_POS_SALES", details: { posUnits: 3 } });
    expect(await s.stored()).toBe(0);
    const { evaluation } = await s.evaluate("MANUAL", 8);
    expect(evaluation).toMatchObject({ source: "MANUAL", posUnits: 3, actualUnitsSold: 8, actualRevenueIdr: 8 * PRICE, actualCogsIdr: 8 * HPP });
  });

  it("refuses a till figure that is no longer current", async () => {
    const s = await scenario();
    await s.sell(1);
    const seen = (await s.plan()).posSales;
    await s.sell(1);
    expect(await refusal(s.evaluate("POS", seen.units, "old", seen.ref))).toEqual({ status: 409, code: "SALES_CHANGED", details: { posUnits: 2 } });
    expect(await s.stored()).toBe(0);
    expect((await s.evaluate("POS", 2)).replayed).toBe(false);
  });

  it("refuses figures of other sales with the same number of units, also for a manual total", async () => {
    const s = await scenario();
    const { saleId } = await s.sell(1);
    const seen = (await s.plan()).posSales;
    await s.undo(saleId);
    const [oat] = (await db.select().from(inventoryItems).where(eq(inventoryItems.outletId, s.owner.outletId))).filter((i) => i.name === "Susu Oat");
    await updateItem(db, s.owner, { id: oat.id, version: oat.version, unitCostIdr: Number(oat.unitCostIdr) * 2 }, NOW);
    await s.sell(1);
    const current = (await s.plan()).posSales;
    expect([seen.units, current.units, current.cogsIdr > seen.cogsIdr]).toEqual([1, 1, true]);

    expect((await refusal(s.evaluate("POS", 1, "p", seen.ref)))?.code).toBe("SALES_CHANGED");
    expect((await refusal(s.evaluate("MANUAL", 5, "m", seen.ref)))?.code).toBe("SALES_CHANGED");
    expect((await refusal(recordEvaluation(db, s.owner, s.planId, { source: "POS", actualUnitsSold: 1, idempotencyKey: "n" })))?.code).toBe("SALES_CHANGED");
    expect(await s.stored()).toBe(0);
    expect((await s.evaluate("POS", 1)).evaluation.actualCogsIdr).toBe(current.cogsIdr);
  });

  it("uses the HPP of the sales themselves, like the dashboard, and the plan's HPP for the rest", async () => {
    const s = await scenario();
    const [oat] = (await db.select().from(inventoryItems).where(eq(inventoryItems.outletId, s.owner.outletId))).filter((i) => i.name === "Susu Oat");
    await updateItem(db, s.owner, { id: oat.id, version: oat.version, unitCostIdr: Number(oat.unitCostIdr) * 2 }, NOW);
    await s.sell(2);
    const today = (await getSalesAnalytics(db, s.owner, { from: "2026-12-24", to: "2026-12-24" }, NOW)).actual;
    expect(today.cogsIdr).toBeGreaterThan(2 * HPP);

    const till = (await s.evaluate("POS", 2)).evaluation;
    expect(till).toMatchObject({ actualRevenueIdr: today.revenueIdr, actualCogsIdr: today.cogsIdr, actualGrossProfitIdr: today.grossProfitIdr });
    // Two units from the till and three the owner reported: the two parts of the HPP add up to the total.
    expect((await s.evaluate("MANUAL", 5)).evaluation).toMatchObject({
      posUnits: 2, posCogsIdr: today.cogsIdr, estimatedUnits: 3, estimatedCogsIdr: 3 * HPP, actualCogsIdr: today.cogsIdr + 3 * HPP,
    });
    expect(till).toMatchObject({ posCogsIdr: today.cogsIdr, estimatedUnits: 0, estimatedCogsIdr: 0 });
  });

  it("keeps a stored evaluation when a sale is voided later, and shows the new till figure beside it", async () => {
    const s = await scenario();
    const { saleId } = await s.sell(2);
    const seen = (await s.plan()).posSales.ref;
    const first = await s.evaluate("POS", 2, "first", seen, "Hujan dari siang");
    await s.undo(saleId);
    const plan = await s.plan();
    expect([plan.posSales.units, plan.evaluations[0].actualUnitsSold, plan.evaluations[0].actualCogsIdr]).toEqual([0, 2, 2 * HPP]);
    // A lost answer is still answered with the first result, although the till has changed since.
    expect(await s.evaluate("POS", 2, "first", seen, " Hujan dari siang ")).toEqual({ ...first, replayed: true });
    // The key stands for everything that was sent, so any other content is refused instead of answered with old figures.
    for (const other of [
      s.evaluate("MANUAL", 2, "first", seen, "Hujan dari siang"),
      s.evaluate("POS", 3, "first", seen, "Hujan dari siang"),
      s.evaluate("POS", 2, "first", plan.posSales.ref, "Hujan dari siang"),
      s.evaluate("POS", 2, "first", seen, "Cerah"),
      s.evaluate("POS", 2, "first", seen),
    ])
      expect(await refusal(other)).toMatchObject({ status: 409, code: "IDEMPOTENCY_CONFLICT" });
    expect(await s.stored()).toBe(1);
  });

  it("refuses an unknown source and a figure too large to store", async () => {
    const s = await scenario();
    expect((await refusal(s.evaluate("CSV", 1)))?.status).toBe(400);
    expect((await refusal(s.evaluate("MANUAL", 1_000_000)))?.status).toBe(400);
    expect(await s.stored()).toBe(0);
  });

  it("Chat HQ evaluates what the till sold when the message names no number", async () => {
    const s = await scenario();
    const ask = async (message: string) =>
      (await runHqChat(db, s.owner, { clientMessageId: `m${++key}`, message }, NOW)).messages.at(-1)!.cards!.find((c) => c.type === "evaluation");
    expect(await ask("Evaluasi Paket Wisuda")).toMatchObject({ assumesEightyPercent: true, evaluation: { actualUnitsSold: 8 } });
    await s.sell(3);
    expect(await ask("Evaluasi Paket Wisuda")).toMatchObject({ assumesEightyPercent: false, fromPos: true, evaluation: { actualUnitsSold: 3 } });
    expect(await ask("Evaluasi Paket Wisuda terjual 9")).toMatchObject({ fromPos: false, evaluation: { actualUnitsSold: 9 } });
  });
});
