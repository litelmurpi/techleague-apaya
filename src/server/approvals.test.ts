import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import type { PresetKey } from "@/db/presets";
import {
  auditEvents,
  catalogOffers,
  inventoryItems,
  inventorySnapshots,
  outlets,
  promoArtifacts,
  promoPlans,
  purchaseOrders,
  supplierQuotes,
} from "@/db/schema";
import type { Database } from "@/db/types";
import { approveDraft, listAudit, listDrafts, listPurchaseOrders, rejectDraft, reviseDraft } from "./approvals";
import { writeAudit } from "./audit";
import { createDemoSession, switchDemoRole } from "./demo";
import { ApiError } from "./errors";
import { createPlan, type PlanOutcome } from "./plans";

let db: Database;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW }); // code that reads the clock itself is on the same day as the data
  db = await createPgliteDb();
});

const NOW = new Date("2026-12-24T03:00:00.000Z"); // 10.00 WIB

/** A fresh isolated demo workspace with its OWNER and STAFF actors. */
async function scenario(preset: PresetKey = "kedai-kopi-senja") {
  const owner = (await createDemoSession(db, preset, NOW)).actor;
  const staff = (await switchDemoRole(db, owner, "STAFF")).actor;
  const offers = await db.select().from(catalogOffers).where(eq(catalogOffers.outletId, owner.outletId));
  const items = await db.select().from(inventoryItems).where(eq(inventoryItems.outletId, owner.outletId));
  const offerId = (name: string) => offers.find((o) => o.name === name)!.id;
  const itemId = (name: string) => items.find((i) => i.name === name)!.id;
  return { owner, staff, offerId, itemId };
}

function created(outcome: PlanOutcome) {
  if (outcome.status !== "CREATED") throw new Error(`expected CREATED, got ${outcome.status}`);
  return outcome;
}

async function expectApiError(promise: Promise<unknown>, status: number, code?: string) {
  const err = await promise.then(
    () => null,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).status).toBe(status);
  if (code) expect((err as ApiError).code).toBe(code);
  return err as ApiError;
}

const countPos = async (outletId: string) =>
  (await db.select().from(purchaseOrders).where(eq(purchaseOrders.outletId, outletId))).length;

/** The standard AT-04 plan: 50 Paket Wisuda at Rp22.000. */
async function wisudaPlan(s: Awaited<ReturnType<typeof scenario>>) {
  return created(await createPlan(db, s.owner, { offerId: s.offerId("Paket Wisuda"), targetQty: 50, priceIdr: 22_000 }, NOW));
}

describe("plan creation (AT-01..AT-05, AT-15)", () => {
  it("AT-04: 50 paket @ Rp22.000 -> Supplier A draft Rp240.000, no PO yet", async () => {
    const s = await scenario();
    const plan = await wisudaPlan(s);
    expect(plan.margin.marginPctDisplay).toBe(43.18);
    const oat = plan.stock.lines.find((l) => l.name === "Susu Oat")!;
    expect([oat.need, oat.stock, oat.shortage]).toEqual([15_000, 5_000, 10_000]);
    expect(plan.draftIds).toHaveLength(1);

    const [draft] = await listDrafts(db, s.owner);
    expect(draft.status).toBe("PENDING");
    expect(draft.supplierName).toBe("FreshDairy");
    expect(draft.totalIdr).toBe(240_000);
    const items = (draft.items as { items: { alternatives: { supplierName: string; totalIdr: number }[] }[] }).items;
    expect(items[0].alternatives.map((a) => [a.supplierName, a.totalIdr])).toEqual([["KopiSupply", 260_000]]);
    expect(await countPos(s.owner.outletId)).toBe(0);
  });

  it("AT-01: 10 paket needs 3 L of 5 L, so the plan is READY with zero drafts", async () => {
    const s = await scenario();
    const plan = created(
      await createPlan(db, s.owner, { offerId: s.offerId("Paket Wisuda"), targetQty: 10, priceIdr: 22_000 }, NOW)
    );
    expect(plan.planStatus).toBe("READY");
    expect(plan.draftIds).toEqual([]);
    expect(plan.stock.lines.find((l) => l.name === "Susu Oat")!.need).toBe(3_000);
  });

  it("AT-03: Rp18.000 fails the 35% guardrail, offers a floor and options, and writes nothing", async () => {
    const s = await scenario();
    const outcome = await createPlan(
      db,
      s.owner,
      { offerId: s.offerId("Paket Wisuda"), targetQty: 50, priceIdr: 18_000 },
      NOW
    );
    expect(outcome.status).toBe("MARGIN_FAIL");
    if (outcome.status !== "MARGIN_FAIL") return;
    expect(outcome.margin.marginPctDisplay).toBe(30.56);
    expect(outcome.margin.minPriceIdr).toBe(19_231);
    expect(outcome.margin.options.map((o) => o.priceIdr)).toEqual([19_500, 20_000, 22_000]);
    expect(await db.select().from(promoPlans).where(eq(promoPlans.outletId, s.owner.outletId))).toHaveLength(0);
    expect(await listDrafts(db, s.owner)).toHaveLength(0);
  });

  it("AT-02: a missing component cost stops the calculation with a specific message", async () => {
    const s = await scenario();
    const outcome = await createPlan(
      db,
      s.owner,
      { offerId: s.offerId("Matcha Latte"), targetQty: 10, priceIdr: 30_000 },
      NOW
    );
    expect(outcome).toEqual({ status: "MISSING_DATA", issues: ["Bubuk Matcha: biaya satuan belum diisi"] });
  });

  it("AT-05: a Rp200.000 spending limit blocks the Rp240.000 draft and it cannot be approved", async () => {
    const s = await scenario();
    await db.update(outlets).set({ spendingLimitIdr: 200_000 }).where(eq(outlets.id, s.owner.outletId));
    await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);
    expect(draft.status).toBe("BLOCKED");
    expect(draft.blockReasons[0]).toContain("melebihi batas");
    await expectApiError(approveDraft(db, s.owner, draft.id, { idempotencyKey: "k1", version: 1 }, NOW), 409, "INVALID_STATE");
    expect(await countPos(s.owner.outletId)).toBe(0);
  });

  it("AT-15: the retail preset runs on the same engine (20 bundles -> 2 packs, Rp440.000)", async () => {
    const s = await scenario("toko-ritel-karya-lokal");
    const plan = created(
      await createPlan(db, s.owner, { offerId: s.offerId("Paket Bundling Kampus"), targetQty: 20, priceIdr: 100_000 }, NOW)
    );
    expect(plan.margin.marginPctDisplay).toBe(38.5);
    const [draft] = await listDrafts(db, s.owner);
    const item = (draft.items as { items: { itemName: string; shortage: number; packs: number; buyQty: number; excess: number }[] })
      .items[0];
    expect([item.itemName, item.shortage, item.packs, item.buyQty, item.excess]).toEqual(["Kaos Polos", 8, 2, 10, 2]);
    expect(draft.totalIdr).toBe(440_000);
    expect(draft.status).toBe("PENDING"); // under the Rp500.000 limit
  });
});

describe("approve (AT-06, AT-09, AT-10)", () => {
  it("AT-06: approval records exactly one PO and an audit row, and survives a reload", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);

    const res = await approveDraft(db, s.owner, draft.id, { idempotencyKey: "approve-1", version: 1 }, NOW);
    expect(res.replayed).toBe(false);
    expect(res.po.poNumber).toBe("PO-20261224-0001");
    expect(res.po.totalIdr).toBe(240_000);

    // "Reload": read everything again through fresh queries.
    const pos = await listPurchaseOrders(db, s.owner);
    expect(pos.map((p) => p.poNumber)).toEqual(["PO-20261224-0001"]);
    expect((await listDrafts(db, s.owner))[0].status).toBe("EXECUTED");
    const audit = (await listAudit(db, s.owner)).items;
    expect(audit.some((a) => a.action === "PO_APPROVED" && a.entityId === res.po.id)).toBe(true);

    // PO approval alone never touches stock.
    const stock = await db.select().from(inventorySnapshots);
    expect(stock.some((r) => Number(r.stockBaseUnit) === 5000)).toBe(true);
    const [plan] = await db.select().from(promoPlans).where(eq(promoPlans.outletId, s.owner.outletId));
    expect(plan.status).toBe("EXECUTED");
  });

  it("AT-09: STAFF is denied (403), and denial changes no draft or PO", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);

    await expectApiError(approveDraft(db, s.staff, draft.id, { idempotencyKey: "x", version: 1 }, NOW), 403);
    await expectApiError(rejectDraft(db, s.staff, draft.id, { reason: "tidak boleh", version: 1 }, NOW), 403);
    await expectApiError(reviseDraft(db, s.staff, draft.id, { priceIdr: 25_000 }, NOW), 403);
    await expectApiError(listPurchaseOrders(db, s.staff), 403);
    await expectApiError(listDrafts(db, s.staff), 403);

    expect(await countPos(s.owner.outletId)).toBe(0);
    expect((await listDrafts(db, s.owner))[0].status).toBe("PENDING");
    expect((await listAudit(db, s.owner)).items.filter((a) => a.action.endsWith("_DENIED")).length).toBe(3);
  });

  it("AT-09: another workspace's owner cannot see or approve this draft (404, nothing changes)", async () => {
    const a = await scenario();
    const b = await scenario();
    await wisudaPlan(a);
    const [draft] = await listDrafts(db, a.owner);

    await expectApiError(approveDraft(db, b.owner, draft.id, { idempotencyKey: "intruder", version: 1 }, NOW), 404);
    await expectApiError(rejectDraft(db, b.owner, draft.id, { reason: "intruder", version: 1 }, NOW), 404);
    expect(await listDrafts(db, b.owner)).toHaveLength(0);
    expect((await listDrafts(db, a.owner))[0].status).toBe("PENDING");
    expect(await countPos(a.owner.outletId)).toBe(0);
  });

  it("AT-10: two simultaneous approvals and a later retry yield exactly one PO", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);

    const [r1, r2] = await Promise.all([
      approveDraft(db, s.owner, draft.id, { idempotencyKey: "double-click", version: 1 }, NOW),
      approveDraft(db, s.owner, draft.id, { idempotencyKey: "double-click", version: 1 }, NOW),
    ]);
    expect(r1.po.poNumber).toBe(r2.po.poNumber);
    expect([r1.replayed, r2.replayed].sort()).toEqual([false, true]);

    const retry = await approveDraft(db, s.owner, draft.id, { idempotencyKey: "after-timeout", version: 1 }, NOW);
    expect(retry.replayed).toBe(true);
    expect(retry.po.id).toBe(r1.po.id);
    expect(await countPos(s.owner.outletId)).toBe(1);
  });

  it("reusing an idempotency key for a different draft is a 409", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    const [first] = await listDrafts(db, s.owner);
    await approveDraft(db, s.owner, first.id, { idempotencyKey: "same-key", version: 1 }, NOW);

    await wisudaPlan(s); // a second plan, so a second draft exists
    const second = (await listDrafts(db, s.owner)).find((d) => d.id !== first.id)!;
    await expectApiError(approveDraft(db, s.owner, second.id, { idempotencyKey: "same-key", version: second.planVersion }, NOW), 409, "IDEMPOTENCY_CONFLICT");
    expect(await countPos(s.owner.outletId)).toBe(1);

    // The same answer once both drafts have a PO; the key of the right draft still replays.
    const own = await approveDraft(db, s.owner, second.id, { idempotencyKey: "second-key", version: second.planVersion }, NOW);
    await expectApiError(approveDraft(db, s.owner, second.id, { idempotencyKey: "same-key", version: second.planVersion }, NOW), 409, "IDEMPOTENCY_CONFLICT");
    await expectApiError(approveDraft(db, s.owner, first.id, { idempotencyKey: "second-key", version: 1 }, NOW), 409, "IDEMPOTENCY_CONFLICT");
    const replay = await approveDraft(db, s.owner, second.id, { idempotencyKey: "second-key", version: second.planVersion }, NOW);
    expect(replay).toMatchObject({ replayed: true, po: { id: own.po.id } });
  });

  it("PO numbers count up within an outlet and day", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    await wisudaPlan(s);
    const drafts = await listDrafts(db, s.owner);
    const numbers: string[] = [];
    for (const [i, d] of drafts.entries()) {
      numbers.push((await approveDraft(db, s.owner, d.id, { idempotencyKey: `k${i}`, version: d.planVersion }, NOW)).po.poNumber);
    }
    expect(numbers.sort()).toEqual(["PO-20261224-0001", "PO-20261224-0002"]);
  });

  it("only the version on screen can be decided: a missing or wrong one changes nothing, a valid retry replays", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);
    const approve = (version: unknown, idempotencyKey = "k") => approveDraft(db, s.owner, draft.id, { idempotencyKey, version }, NOW);

    for (const version of [undefined, null, "1", 0, 1.5]) {
      const err = await expectApiError(approve(version), 400, "INVALID_INPUT");
      expect(err.extra.fieldErrors).toHaveProperty("version");
    }
    expect((await expectApiError(approve(999), 409, "VERSION_CONFLICT")).extra.currentVersion).toBe(1);
    await expectApiError(rejectDraft(db, s.owner, draft.id, { reason: "Tunggu dulu", version: 999 }, NOW), 409, "VERSION_CONFLICT");
    await expectApiError(rejectDraft(db, s.owner, draft.id, { reason: "Tunggu dulu", version: undefined }, NOW), 400, "INVALID_INPUT");
    expect(await countPos(s.owner.outletId)).toBe(0);
    expect((await listDrafts(db, s.owner))[0].status).toBe("PENDING");

    const first = await approve(1);
    const retry = await approve(1);
    expect([first.replayed, retry.replayed, retry.po.id]).toEqual([false, true, first.po.id]);
    await expectApiError(approve(999), 409, "VERSION_CONFLICT"); // also once the PO exists
    expect(await countPos(s.owner.outletId)).toBe(1);
  });

  it("requires an idempotency key", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);
    const err = await expectApiError(approveDraft(db, s.owner, draft.id, { idempotencyKey: "", version: 1 }, NOW), 400, "INVALID_INPUT");
    expect(err.extra.fieldErrors).toHaveProperty("idempotencyKey");
  });
});

describe("staleness (AT-08)", () => {
  it("changed stock makes the draft STALE with a readable diff, and no PO is created", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);
    await db
      .update(inventorySnapshots)
      .set({ stockBaseUnit: "4000" })
      .where(eq(inventorySnapshots.inventoryItemId, s.itemId("Susu Oat")));

    const err = await expectApiError(approveDraft(db, s.owner, draft.id, { idempotencyKey: "k", version: 1 }, NOW), 409, "STALE");
    // Exactly the real change: jsonb reorders keys, which must not read as a changed recipe or quote.
    expect((err.extra.details as { diff: string[] }).diff).toEqual(["Stok Susu Oat: 5 L → 4 L"]);
    const [after] = await listDrafts(db, s.owner);
    expect(after.status).toBe("STALE");
    expect(after.staleDiff.length).toBeGreaterThan(0);
    expect(await countPos(s.owner.outletId)).toBe(0);
  });

  it("a changed supplier price or spending limit also invalidates the draft", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);
    await db.update(outlets).set({ spendingLimitIdr: 900_000 }).where(eq(outlets.id, s.owner.outletId));
    const err = await expectApiError(approveDraft(db, s.owner, draft.id, { idempotencyKey: "k", version: 1 }, NOW), 409, "STALE");
    expect((err.extra.details as { diff: string[] }).diff.join(" ")).toContain("Batas belanja");
  });

  it("an expired draft is STALE even when the data did not change", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);
    const err = await expectApiError(approveDraft(db, s.owner, draft.id, { idempotencyKey: "k", version: 1 }, new Date(draft.expiresAt)), 409, "STALE"); // from that very moment
    expect((err.extra.details as { diff: string[] }).diff).toContain("Draf kedaluwarsa");
    expect(await countPos(s.owner.outletId)).toBe(0);

    const other = await scenario();
    await wisudaPlan(other);
    const [last] = await listDrafts(db, other.owner);
    await approveDraft(db, other.owner, last.id, { idempotencyKey: "k", version: 1 }, new Date(Date.parse(last.expiresAt) - 1));
    expect(await countPos(other.owner.outletId)).toBe(1);
  });

  it("a STALE draft can be revised into a fresh version that is approvable", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);
    await db
      .update(inventorySnapshots)
      .set({ stockBaseUnit: "4000" })
      .where(eq(inventorySnapshots.inventoryItemId, s.itemId("Susu Oat")));
    await expectApiError(approveDraft(db, s.owner, draft.id, { idempotencyKey: "k", version: 1 }, NOW), 409, "STALE");

    const revised = await reviseDraft(db, s.owner, draft.id, {}, NOW);
    expect(revised.version).toBe(2);
    const fresh = (await listDrafts(db, s.owner)).find((d) => d.planId === revised.planId)!;
    expect(fresh.status).toBe("PENDING");
    expect(fresh.totalIdr).toBeGreaterThan(240_000); // 1 L more is missing now: 11 packs
    const ok = await approveDraft(db, s.owner, fresh.id, { idempotencyKey: "k2", version: 2 }, NOW);
    expect(ok.replayed).toBe(false);
  });
});

describe("reject and revise (AT-07, AT-14)", () => {
  it("AT-07: reject -> REJECTED, zero POs, reason audited; needs a reason", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);
    await expectApiError(rejectDraft(db, s.owner, draft.id, { reason: " ", version: 1 }, NOW), 400, "INVALID_INPUT");

    await rejectDraft(db, s.owner, draft.id, { reason: "Harga susu kemahalan", version: 1 }, NOW);
    const [after] = await listDrafts(db, s.owner);
    expect([after.status, after.reason]).toEqual(["REJECTED", "Harga susu kemahalan"]);
    expect(await countPos(s.owner.outletId)).toBe(0);
    expect((await listAudit(db, s.owner)).items.some((a) => a.action === "PO_REJECTED")).toBe(true);
    await expectApiError(approveDraft(db, s.owner, draft.id, { idempotencyKey: "k", version: 1 }, NOW), 409, "INVALID_STATE");
    const [plan] = await db.select().from(promoPlans).where(eq(promoPlans.outletId, s.owner.outletId));
    expect(plan.status).toBe("REJECTED");
  });

  it("AT-07: revising to Supplier B supersedes the old draft and creates a new Rp260.000 PENDING one", async () => {
    const s = await scenario();
    const plan = await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);
    const alt = plan.stock.drafts[0].items[0].alternatives[0]; // KopiSupply, Rp260.000

    const revised = await reviseDraft(db, s.owner, draft.id, { supplierOverrides: { [s.itemId("Susu Oat")]: alt.quoteId } }, NOW);
    expect(revised.version).toBe(2);

    const drafts = await listDrafts(db, s.owner);
    const old = drafts.find((d) => d.id === draft.id)!;
    const next = drafts.find((d) => d.planId === revised.planId)!;
    expect(old.status).toBe("SUPERSEDED");
    expect([next.status, next.supplierName, next.totalIdr]).toEqual(["PENDING", "KopiSupply", 260_000]);
    const [oldPlan] = await db.select().from(promoPlans).where(eq(promoPlans.id, draft.planId));
    expect(oldPlan.status).toBe("SUPERSEDED");
    expect(await countPos(s.owner.outletId)).toBe(0);
    await expectApiError(approveDraft(db, s.owner, old.id, { idempotencyKey: "k", version: 1 }, NOW), 409, "INVALID_STATE");
  });

  it("refuses a supplier choice that is inactive, for another item or from another outlet, and keeps the draft", async () => {
    const s = await scenario();
    const other = await scenario();
    const plan = await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);
    const oat = s.itemId("Susu Oat");
    const alt = plan.stock.drafts[0].items[0].alternatives[0].quoteId;
    const [foreign] = await db.select().from(supplierQuotes).where(eq(supplierQuotes.inventoryItemId, other.itemId("Susu Oat")));
    const revise = (supplierOverrides: Record<string, string>) => reviseDraft(db, s.owner, draft.id, { supplierOverrides }, NOW);

    await expectApiError(revise({ [s.itemId("Cup & Kemasan Paket")]: alt }), 400, "INVALID_INPUT");
    await expectApiError(revise({ [oat]: foreign.id }), 400, "INVALID_INPUT");
    expect((await listDrafts(db, s.owner)).map((d) => [d.id, d.status])).toEqual([[draft.id, "PENDING"]]);
    await db.update(supplierQuotes).set({ isActive: false }).where(eq(supplierQuotes.id, alt));
    await expectApiError(revise({ [oat]: alt }), 400, "INVALID_INPUT");

    // No new version was made and the old draft was not closed.
    const after = await listDrafts(db, s.owner);
    expect(after.map((d) => d.id)).toEqual([draft.id]);
    expect(after[0].status).not.toBe("SUPERSEDED");
  });

  it("AT-14: revising the price marks the old poster OUTDATED", async () => {
    const s = await scenario();
    const plan = await wisudaPlan(s);
    await db.insert(promoArtifacts).values({
      promoPlanId: plan.planId,
      planVersion: 1,
      posterPayloadJson: { priceIdr: 22_000 },
      copyWa: "Rp22.000",
      copyIg: "Rp22.000",
    });
    const [draft] = await listDrafts(db, s.owner);
    await reviseDraft(db, s.owner, draft.id, { priceIdr: 25_000 }, NOW);

    const [poster] = await db.select().from(promoArtifacts).where(eq(promoArtifacts.promoPlanId, plan.planId));
    expect(poster.status).toBe("OUTDATED");
    const [newer] = await db
      .select()
      .from(promoPlans)
      .where(and(eq(promoPlans.outletId, s.owner.outletId), eq(promoPlans.version, 2)));
    expect(newer.proposedPriceIdr).toBe(25_000);
  });

  it("a revision whose price fails the margin guardrail changes nothing", async () => {
    const s = await scenario();
    await wisudaPlan(s);
    const [draft] = await listDrafts(db, s.owner);
    const err = await expectApiError(reviseDraft(db, s.owner, draft.id, { priceIdr: 15_000 }, NOW), 422, "MARGIN_FAIL");
    expect(err.extra.details).toMatchObject({ status: "MARGIN_FAIL" });
    expect((await listDrafts(db, s.owner)).map((d) => d.status)).toEqual(["PENDING"]);
    expect(await db.select().from(promoPlans).where(eq(promoPlans.outletId, s.owner.outletId))).toHaveLength(1);
  });
});

describe("audit trail", () => {
  it("pages through every event once, newest first, without leaving the outlet", async () => {
    const a = await scenario();
    const b = await scenario();
    // Same transaction, same timestamp: only the id separates these three.
    await db.transaction(async (tx) => {
      for (let i = 0; i < 3; i++) await writeAudit(tx, { actor: a.owner, action: `TOGETHER_${i}`, entityType: "outlet", entityId: a.owner.outletId });
    });
    const later = async (action: string) => {
      vi.advanceTimersByTime(1); // the clock of this file stands still otherwise
      await writeAudit(db, { actor: a.owner, action, entityType: "outlet", entityId: a.owner.outletId });
    };
    for (let i = 0; i < 4; i++) await later(`LATER_${i}`);
    const all = (await listAudit(db, a.owner)).items.map((e) => e.id);
    expect(all).toHaveLength(7);

    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listAudit(db, a.owner, { limit: 2, cursor });
      paged.push(...page.items.map((e) => e.id));
      cursor = page.nextCursor ?? undefined;
      await later("MEANWHILE"); // new events do not shift the pages
    } while (cursor);
    expect(paged).toEqual(all);
    expect((await listAudit(db, b.owner, { cursor: all[0] })).items).toEqual([]);
    await expectApiError(listAudit(db, a.owner, { cursor: "x" }), 400, "INVALID_INPUT");
  });

  it("is append-only evidence scoped to the outlet", async () => {
    const a = await scenario();
    const b = await scenario();
    await wisudaPlan(a);
    const [draft] = await listDrafts(db, a.owner);
    await approveDraft(db, a.owner, draft.id, { idempotencyKey: "k", version: 1 }, NOW);
    expect((await listAudit(db, a.owner)).items.length).toBeGreaterThan(0);
    expect((await listAudit(db, b.owner)).items).toHaveLength(0);
    const rows = await db.select().from(auditEvents).where(eq(auditEvents.outletId, a.owner.outletId));
    expect(rows.every((r) => r.actorId === a.owner.userId)).toBe(true);
  });
});
