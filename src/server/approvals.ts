import { and, count, desc, eq, inArray, like, sql } from "drizzle-orm";
import { auditEvents, campaignEvaluations, catalogOffers, outlets, poDrafts, promoArtifacts, promoPlans, purchaseOrders } from "@/db/schema";
import type { Database, Executor } from "@/db/types";
import {
  buildSourceSnapshot,
  diffSnapshots,
  formatRupiah,
  hashSnapshot,
  wibDateKey,
  type SourceSnapshot,
  isValidQuote,
} from "@/lib/umkm-engine";
import { effectivePolicy } from "@/lib/workspace-model";
import { writeAudit } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import { NO_SALES, promoSales, toEvaluationView } from "./evaluations";
import { findReplay, saveReplay } from "./idempotency";
import { loadOutletData, type OutletData } from "./outlet-data";
import { OPEN_STATUSES, createPlan, supersedePlans, syncPlanStatus, validatePlanInput, type PlanOutcome } from "./plans";
import type { ActorScope } from "./session";
import { hashRequest, isUuid, requireIdempotencyKey } from "./validate";

/** The draft version is the version of the plan it was made from; a revision makes new drafts instead of changing this one. */
function requireDraftVersion(version: unknown): number {
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new ApiError(400, "INVALID_INPUT", "Versi draf wajib diisi.", { fieldErrors: { version: "Wajib diisi." } });
  }
  return version;
}

function assertDraftVersion(sent: number, current: number): void {
  if (sent !== current) {
    throw new ApiError(409, "VERSION_CONFLICT", "Draf ini bukan versi yang kamu lihat. Muat ulang lalu periksa lagi.", { currentVersion: current });
  }
}

/** Denied attempts are audited outside any transaction, so the trail survives even though nothing else changes. */
async function denyNonOwner(db: Database, actor: ActorScope, action: string, entityId: string): Promise<never> {
  await writeAudit(db, {
    actor,
    action: `${action}_DENIED`,
    entityType: "po_draft",
    entityId,
    payload: { reason: "Hanya OWNER yang dapat melakukan aksi ini." },
  });
  throw forbidden();
}

/** PRD §6: what changed since the draft was made (TTL, composition, cost, stock, quotes, policy). Empty = still fresh. */
function stalenessOf(
  draft: Pick<typeof poDrafts.$inferSelect, "expiresAt" | "sourceDataHash" | "sourceSnapshotJson">,
  plan: Pick<typeof promoPlans.$inferSelect, "offerId" | "budgetIdr"> | undefined,
  data: OutletData,
  now: Date
): string[] {
  const diff: string[] = [];
  if (now.getTime() >= draft.expiresAt.getTime()) diff.push("Draf kedaluwarsa");
  const offer = plan?.offerId ? data.offers.find((o) => o.id === plan.offerId) : undefined;
  if (!plan || !offer) return [...diff, "Paket tidak ada lagi di katalog"];
  // Nobody can sell it, so its ingredients must not be bought. The hash does not cover this.
  if (!offer.isActive) diff.push(`${offer.name} sedang nonaktif`);
  const current = buildSourceSnapshot(offer, data.items, data.quotes, effectivePolicy(data, plan.budgetIdr));
  if (hashSnapshot(current) !== draft.sourceDataHash) {
    diff.push(...diffSnapshots(draft.sourceSnapshotJson as SourceSnapshot, current));
  }
  return diff;
}

// ---------------------------------------------------------------------------
// Create: the owner starts a plan and its PO drafts. Nothing is bought until a draft is approved.
// ---------------------------------------------------------------------------

type CreatedPlan = Pick<Extract<PlanOutcome, { status: "CREATED" }>, "planId" | "version" | "draftIds" | "planStatus">;
const toCreatedPlan = ({ planId, version, draftIds, planStatus }: CreatedPlan): CreatedPlan => ({ planId, version, draftIds, planStatus });

export async function createPromoPlan(
  db: Database,
  actor: ActorScope,
  input: { offerId: unknown; targetQty: unknown; priceIdr: unknown; idempotencyKey: unknown },
  now = new Date()
) {
  if (actor.role !== "OWNER") {
    await writeAudit(db, {
      actor,
      action: "PLAN_CREATE_DENIED",
      entityType: "promo_plan",
      entityId: actor.outletId,
      payload: { reason: "Hanya OWNER yang dapat melakukan aksi ini." },
    });
    throw forbidden();
  }
  const key = requireIdempotencyKey(input.idempotencyKey);
  const offerId = input.offerId;
  if (typeof offerId !== "string" || !isUuid(offerId)) {
    throw new ApiError(400, "INVALID_INPUT", "Pilih paket atau menu.", { fieldErrors: { offerId: "Wajib dipilih." } });
  }
  const targetQty = input.targetQty as number;
  const priceIdr = input.priceIdr as number;
  validatePlanInput({ targetQty, priceIdr });
  const request = { scope: "plan.create", key, requestHash: hashRequest({ offerId: offerId.toLowerCase(), targetQty, priceIdr }) };

  const outcome = await db.transaction(async (tx) => {
    await tx.select({ id: outlets.id }).from(outlets).where(eq(outlets.id, actor.outletId)).for("update");
    // A retry gets the first answer, whatever has happened to that plan since.
    const replay = await findReplay<CreatedPlan>(tx, actor.outletId, request);
    if (replay) return { status: "REPLAYED" as const, plan: replay };
    // Asking again on purpose must not leave two identical drafts that could both be approved.
    const [open] = await tx
      .select({ id: promoPlans.id })
      .from(promoPlans)
      .where(
        and(
          eq(promoPlans.outletId, actor.outletId),
          eq(promoPlans.offerId, offerId),
          eq(promoPlans.targetQty, targetQty),
          eq(promoPlans.proposedPriceIdr, priceIdr),
          inArray(promoPlans.status, ["DRAFT", "STALE"])
        )
      );
    if (open) {
      throw new ApiError(409, "PLAN_EXISTS", "Rencana yang sama masih punya draf terbuka. Setujui, revisi, atau tolak draf itu dulu.", {
        details: { planId: open.id },
      });
    }
    const created = await createPlan(tx, actor, { offerId, targetQty, priceIdr }, now);
    if (created.status === "CREATED") {
      await writeAudit(tx, {
        actor,
        action: "PLAN_CREATED",
        entityType: "promo_plan",
        entityId: created.planId,
        payload: { targetQty, price: formatRupiah(priceIdr), drafts: created.draftIds.length, total: formatRupiah(created.stock.totalIdr) },
      });
      await saveReplay(tx, actor.outletId, request, toCreatedPlan(created), now);
    }
    return created;
  });

  if (outcome.status === "REPLAYED") return { ...outcome.plan, replayed: true };
  if (outcome.status === "MARGIN_FAIL") {
    throw new ApiError(422, "MARGIN_FAIL", "Harga ini berada di bawah batas margin.", { details: outcome });
  }
  if (outcome.status === "MISSING_DATA") {
    throw new ApiError(422, "MISSING_DATA", `Data belum lengkap. ${outcome.issues.join("; ")}.`, { details: outcome });
  }
  return { ...toCreatedPlan(outcome), replayed: false };
}

// ---------------------------------------------------------------------------
// Approve (AT-04..AT-10): one atomic transaction, at most one PO per draft
// ---------------------------------------------------------------------------

export type PurchaseOrderView = {
  id: string;
  poNumber: string;
  draftId: string;
  supplierName: string;
  totalIdr: number;
  idempotencyKey: string;
  approvedBy: string | null;
  createdAt: string;
};

type ApproveTx =
  | { kind: "ok"; replayed: boolean; po: typeof purchaseOrders.$inferSelect; supplierName: string }
  | { kind: "stale"; diff: string[] }
  | { kind: "state"; status: string };

export async function approveDraft(
  db: Database,
  actor: ActorScope,
  draftId: string,
  input: { idempotencyKey: unknown; version: unknown },
  now = new Date()
): Promise<{ replayed: boolean; po: PurchaseOrderView }> {
  if (actor.role !== "OWNER") await denyNonOwner(db, actor, "PO_APPROVE", draftId);
  const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
  const version = requireDraftVersion(input.version);
  if (!isUuid(draftId)) throw notFound("Draf");

  const result: ApproveTx = await db.transaction(async (tx) => {
    // The outlet row is the mutex for this outlet: approvals (and data edits) take turns, and PO numbers cannot collide.
    await tx.select({ id: outlets.id }).from(outlets).where(eq(outlets.id, actor.outletId)).for("update");

    const [draft] = await tx
      .select()
      .from(poDrafts)
      .where(and(eq(poDrafts.id, draftId), eq(poDrafts.outletId, actor.outletId)))
      .for("update");
    if (!draft) throw notFound("Draf");
    assertDraftVersion(version, draft.planVersion); // before the replay, so a wrong version never reads as approved

    // Also when this draft has its own PO already: a key of another draft is never an answer about this one.
    const [keyOwner] = await tx
      .select({ draftId: purchaseOrders.draftId })
      .from(purchaseOrders)
      .where(and(eq(purchaseOrders.outletId, actor.outletId), eq(purchaseOrders.idempotencyKey, idempotencyKey)));
    if (keyOwner && keyOwner.draftId !== draft.id) {
      throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Kunci persetujuan sudah terpakai untuk draf lain.");
    }

    const [existing] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.draftId, draft.id));
    if (existing) return { kind: "ok", replayed: true, po: existing, supplierName: draft.supplierName };

    if (draft.status !== "PENDING") {
      await writeAudit(tx, {
        actor,
        action: "PO_APPROVE_REJECTED",
        entityType: "po_draft",
        entityId: draft.id,
        payload: { status: draft.status },
      });
      return { kind: "state", status: draft.status };
    }

    // Staleness: TTL, or any change to composition, cost, stock, supplier quotes or policy since the draft was made.
    const [plan] = await tx.select().from(promoPlans).where(eq(promoPlans.id, draft.promoPlanId));
    const data = await loadOutletData(tx, actor.outletId);
    const diff = stalenessOf(draft, plan, data, now);
    if (diff.length > 0) {
      await tx
        .update(poDrafts)
        .set({ status: "STALE", staleDiffJson: diff })
        .where(eq(poDrafts.id, draft.id));
      await syncPlanStatus(tx, draft.promoPlanId);
      await writeAudit(tx, {
        actor,
        action: "PO_APPROVE_REJECTED",
        entityType: "po_draft",
        entityId: draft.id,
        payload: { status: "STALE", diff },
      });
      return { kind: "stale", diff };
    }

    const prefix = `PO-${wibDateKey(now.getTime())}-`;
    const [{ n }] = await tx
      .select({ n: count() })
      .from(purchaseOrders)
      .where(and(eq(purchaseOrders.outletId, actor.outletId), like(purchaseOrders.poNumber, `${prefix}%`)));
    const poNumber = `${prefix}${String(n + 1).padStart(4, "0")}`;

    const [po] = await tx
      .insert(purchaseOrders)
      .values({
        poNumber,
        outletId: actor.outletId,
        draftId: draft.id,
        idempotencyKey,
        approvedBy: actor.userId,
        totalIdr: draft.totalIdr,
        createdAt: now,
      })
      .returning();
    await tx
      .update(poDrafts)
      .set({ status: "EXECUTED", decidedAt: now, decidedBy: actor.userId })
      .where(eq(poDrafts.id, draft.id));
    await syncPlanStatus(tx, draft.promoPlanId);
    await writeAudit(tx, {
      actor,
      action: "PO_APPROVED",
      entityType: "purchase_order",
      entityId: po.id,
      payload: {
        poNumber,
        draftId: draft.id,
        supplier: draft.supplierName,
        total: formatRupiah(draft.totalIdr),
        stockChanged: false,
      },
    });
    return { kind: "ok", replayed: false, po, supplierName: draft.supplierName };
  });

  if (result.kind === "stale") {
    throw new ApiError(409, "STALE", "Data usaha berubah sejak draf dibuat. Draf ditandai STALE; hitung ulang dulu.", {
      details: { diff: result.diff },
    });
  }
  if (result.kind === "state") {
    throw new ApiError(409, "INVALID_STATE", `Draf berstatus ${result.status} tidak dapat disetujui.`, {
      details: { status: result.status },
    });
  }
  return { replayed: result.replayed, po: toPurchaseOrderView(result.po, result.supplierName) };
}

function toPurchaseOrderView(po: typeof purchaseOrders.$inferSelect, supplierName: string): PurchaseOrderView {
  return {
    id: po.id,
    poNumber: po.poNumber,
    draftId: po.draftId,
    supplierName,
    totalIdr: po.totalIdr,
    idempotencyKey: po.idempotencyKey,
    approvedBy: po.approvedBy,
    createdAt: po.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Reject
// ---------------------------------------------------------------------------

export async function rejectDraft(
  db: Database,
  actor: ActorScope,
  draftId: string,
  input: { reason: unknown; version: unknown },
  now = new Date()
): Promise<{ draftId: string; status: "REJECTED" }> {
  if (actor.role !== "OWNER") await denyNonOwner(db, actor, "PO_REJECT", draftId);
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 3) {
    throw new ApiError(400, "INVALID_INPUT", "Tulis alasan penolakan (minimal 3 karakter).", {
      fieldErrors: { reason: "Minimal 3 karakter." },
    });
  }
  const version = requireDraftVersion(input.version);
  if (!isUuid(draftId)) throw notFound("Draf");

  const status = await db.transaction(async (tx) => {
    const [draft] = await tx
      .select()
      .from(poDrafts)
      .where(and(eq(poDrafts.id, draftId), eq(poDrafts.outletId, actor.outletId)))
      .for("update");
    if (!draft) throw notFound("Draf");
    assertDraftVersion(version, draft.planVersion);
    if (!(OPEN_STATUSES as readonly string[]).includes(draft.status)) return draft.status;

    await tx
      .update(poDrafts)
      .set({ status: "REJECTED", reason, decidedAt: now, decidedBy: actor.userId })
      .where(eq(poDrafts.id, draft.id));
    await syncPlanStatus(tx, draft.promoPlanId);
    await writeAudit(tx, {
      actor,
      action: "PO_REJECTED",
      entityType: "po_draft",
      entityId: draft.id,
      payload: { supplier: draft.supplierName, total: formatRupiah(draft.totalIdr), reason },
    });
    return "REJECTED";
  });

  if (status !== "REJECTED") {
    throw new ApiError(409, "INVALID_STATE", `Draf berstatus ${status} tidak dapat ditolak.`, { details: { status } });
  }
  return { draftId, status: "REJECTED" };
}

// ---------------------------------------------------------------------------
// Revise: supersede the open drafts and create a new plan version (AT-07, AT-14)
// ---------------------------------------------------------------------------

export type RevisionInput = { priceIdr?: unknown; targetQty?: unknown; supplierOverrides?: unknown };

export async function reviseDraft(
  db: Database,
  actor: ActorScope,
  draftId: string,
  input: RevisionInput,
  now = new Date()
) {
  if (actor.role !== "OWNER") await denyNonOwner(db, actor, "PO_REVISE", draftId);
  if (!isUuid(draftId)) throw notFound("Draf");

  const overridesInput = input.supplierOverrides;
  if (
    overridesInput !== undefined &&
    (typeof overridesInput !== "object" ||
      overridesInput === null ||
      Object.values(overridesInput).some((v) => typeof v !== "string"))
  ) {
    throw new ApiError(400, "INVALID_INPUT", "supplierOverrides harus berupa pasangan itemId dan quoteId.", {
      fieldErrors: { supplierOverrides: "Format tidak valid." },
    });
  }

  type ReviseTx =
    | { kind: "state"; status: string }
    | { kind: "blocked"; outcome: Exclude<PlanOutcome, { status: "CREATED" }> }
    | { kind: "ok"; outcome: Extract<PlanOutcome, { status: "CREATED" }> };

  const result: ReviseTx = await db.transaction(async (tx) => {
    await tx.select({ id: outlets.id }).from(outlets).where(eq(outlets.id, actor.outletId)).for("update");
    const [draft] = await tx
      .select()
      .from(poDrafts)
      .where(and(eq(poDrafts.id, draftId), eq(poDrafts.outletId, actor.outletId)))
      .for("update");
    if (!draft) throw notFound("Draf");
    if (!(OPEN_STATUSES as readonly string[]).includes(draft.status)) return { kind: "state", status: draft.status };

    const [plan] = await tx.select().from(promoPlans).where(eq(promoPlans.id, draft.promoPlanId));
    if (!plan?.offerId) throw notFound("Rencana promo");

    const targetQty = input.targetQty === undefined ? plan.targetQty : Number(input.targetQty);
    const priceIdr = input.priceIdr === undefined ? plan.proposedPriceIdr : Number(input.priceIdr);
    validatePlanInput({ targetQty, priceIdr });

    // Keep the supplier choices already made on this plan, then apply the owner's overrides on top.
    const siblings = await tx.select().from(poDrafts).where(eq(poDrafts.promoPlanId, plan.id));
    const supplierOverrides: Record<string, string> = {};
    for (const d of siblings) {
      const items = (d.itemsJson as { items?: { itemId: string; quoteId: string }[] }).items ?? [];
      for (const it of items) supplierOverrides[it.itemId] = it.quoteId;
    }
    // The engine falls back to the cheapest quote, so a choice it cannot honour is refused here instead of being swapped.
    const chosen = Object.entries((overridesInput ?? {}) as Record<string, string>);
    if (chosen.length > 0) {
      const { items, quotes } = await loadOutletData(tx, actor.outletId);
      const usable = ([itemId, quoteId]: [string, string]) =>
        quotes.some((q) => q.id === quoteId && isValidQuote(q, items.find((i) => i.id === itemId)));
      if (!chosen.every(usable)) {
        throw new ApiError(400, "INVALID_INPUT", "Supplier yang dipilih tidak aktif atau tidak menjual bahan ini. Pilih supplier lain.", {
          fieldErrors: { supplierOverrides: "Pilih supplier aktif untuk bahan ini." },
        });
      }
      Object.assign(supplierOverrides, Object.fromEntries(chosen));
    }

    const outcome = await createPlan(
      tx,
      actor,
      {
        offerId: plan.offerId,
        targetQty,
        priceIdr,
        title: plan.title,
        budgetIdr: plan.budgetIdr,
        supplierOverrides,
        supersedes: { planId: plan.id, version: plan.version },
      },
      now
    );
    if (outcome.status !== "CREATED") return { kind: "blocked", outcome };

    await supersedePlans(tx, actor, [plan.id], now);
    const priceChanged = priceIdr !== plan.proposedPriceIdr;
    if (priceChanged) {
      await tx.update(promoArtifacts).set({ status: "OUTDATED" }).where(eq(promoArtifacts.promoPlanId, plan.id));
    }
    await writeAudit(tx, {
      actor,
      action: "PO_REVISED",
      entityType: "po_draft",
      entityId: draft.id,
      payload: {
        previousPlanId: plan.id,
        newPlanId: outcome.planId,
        newVersion: outcome.version,
        price: priceChanged ? `${formatRupiah(plan.proposedPriceIdr)} → ${formatRupiah(priceIdr)}` : "tetap",
        targetQty: targetQty !== plan.targetQty ? `${plan.targetQty} → ${targetQty}` : "tetap",
        supplierChanged: overridesInput !== undefined,
      },
    });
    return { kind: "ok", outcome };
  });

  if (result.kind === "state") {
    throw new ApiError(409, "INVALID_STATE", `Draf berstatus ${result.status} tidak dapat direvisi.`, {
      details: { status: result.status },
    });
  }
  if (result.kind === "blocked") {
    const message =
      result.outcome.status === "MARGIN_FAIL"
        ? "Harga baru berada di bawah batas margin."
        : "Data belum lengkap untuk menghitung revisi.";
    throw new ApiError(422, result.outcome.status, message, { details: result.outcome });
  }
  const { outcome } = result;
  return { planId: outcome.planId, version: outcome.version, draftIds: outcome.draftIds, planStatus: outcome.planStatus };
}

// ---------------------------------------------------------------------------
// Read projections (owner only): drafts, purchase orders, audit log
// ---------------------------------------------------------------------------

function requireOwnerForReads(actor: ActorScope): void {
  if (actor.role !== "OWNER") throw forbidden("Data keuangan hanya untuk pemilik.");
}

/**
 * PRD §6: a PENDING draft is STALE as soon as it is *viewed* after its data changed or its TTL passed.
 * That is computed here without writing (this is a GET); approving or revising settles the stored status.
 */
export async function listDrafts(db: Executor, actor: ActorScope, filter: { status?: string } = {}, now = new Date()) {
  requireOwnerForReads(actor);
  const rows = await db
    .select({ draft: poDrafts, plan: promoPlans, offerName: catalogOffers.name, poNumber: purchaseOrders.poNumber })
    .from(poDrafts)
    .innerJoin(promoPlans, eq(promoPlans.id, poDrafts.promoPlanId))
    .leftJoin(catalogOffers, eq(catalogOffers.id, promoPlans.offerId))
    .leftJoin(purchaseOrders, eq(purchaseOrders.draftId, poDrafts.id))
    .where(eq(poDrafts.outletId, actor.outletId))
    .orderBy(desc(poDrafts.createdAt));
  const data = rows.some((r) => r.draft.status === "PENDING") ? await loadOutletData(db, actor.outletId) : null;
  const planTotals = new Map<string, number>();
  for (const { draft } of rows) planTotals.set(draft.promoPlanId, (planTotals.get(draft.promoPlanId) ?? 0) + draft.totalIdr);

  const views = rows.map(({ draft, plan, offerName, poNumber }) => {
    const diff = data && draft.status === "PENDING" ? stalenessOf(draft, plan, data, now) : [];
    return {
      d: diff.length > 0 ? { ...draft, status: "STALE", staleDiffJson: diff } : draft,
      plan,
      offerName: offerName ?? plan.title,
      poNumber,
    };
  });
  return views.filter((v) => !filter.status || v.d.status === filter.status).map(({ d, plan, offerName, poNumber }) => ({
    id: d.id,
    planId: d.promoPlanId,
    planVersion: d.planVersion,
    offerName,
    targetQty: plan.targetQty,
    priceIdr: plan.proposedPriceIdr,
    planTotalIdr: planTotals.get(d.promoPlanId) ?? d.totalIdr,
    spendingLimitIdr: (d.sourceSnapshotJson as SourceSnapshot).spendingLimitIdr,
    poNumber,
    supplierName: d.supplierName,
    items: d.itemsJson,
    totalIdr: d.totalIdr,
    status: d.status,
    blockReasons: (d.blockReasonsJson as string[] | null) ?? [],
    staleDiff: (d.staleDiffJson as string[] | null) ?? [],
    reason: d.reason,
    expiresAt: d.expiresAt.toISOString(),
    decidedAt: d.decidedAt?.toISOString() ?? null,
    createdAt: d.createdAt.toISOString(),
  }));
}

/** Every plan version of the outlet, newest first, with the ids of its drafts, its till sales and its evaluations. */
export async function listPlans(db: Database, actor: ActorScope) {
  requireOwnerForReads(actor);
  const rows = await db
    .select({ plan: promoPlans, offerName: catalogOffers.name })
    .from(promoPlans)
    .leftJoin(catalogOffers, eq(catalogOffers.id, promoPlans.offerId))
    .where(eq(promoPlans.outletId, actor.outletId))
    .orderBy(desc(promoPlans.createdAt));
  const drafts = await db.select({ id: poDrafts.id, planId: poDrafts.promoPlanId }).from(poDrafts).where(eq(poDrafts.outletId, actor.outletId));
  const sold = await promoSales(db, actor.outletId);
  const evaluations = await db
    .select({ evaluation: campaignEvaluations })
    .from(campaignEvaluations)
    .innerJoin(promoPlans, eq(promoPlans.id, campaignEvaluations.promoPlanId))
    .where(eq(promoPlans.outletId, actor.outletId))
    .orderBy(desc(campaignEvaluations.createdAt));
  return rows.map(({ plan, offerName }) => ({
    id: plan.id,
    version: plan.version,
    offerName: offerName ?? plan.title,
    targetQty: plan.targetQty,
    priceIdr: plan.proposedPriceIdr,
    hppIdr: plan.hppIdr,
    budgetIdr: plan.budgetIdr,
    status: plan.status,
    supersedesPlanId: plan.supersedesPlanId,
    draftIds: drafts.filter((d) => d.planId === plan.id).map((d) => d.id),
    posSales: sold.get(plan.id) ?? NO_SALES,
    evaluations: evaluations.filter((e) => e.evaluation.promoPlanId === plan.id).map((e) => toEvaluationView(plan, e.evaluation)),
    createdAt: plan.createdAt.toISOString(),
  }));
}

export async function listPurchaseOrders(db: Database, actor: ActorScope) {
  requireOwnerForReads(actor);
  const rows = await db
    .select({ po: purchaseOrders, supplierName: poDrafts.supplierName })
    .from(purchaseOrders)
    .innerJoin(poDrafts, eq(poDrafts.id, purchaseOrders.draftId))
    .where(eq(purchaseOrders.outletId, actor.outletId))
    .orderBy(desc(purchaseOrders.createdAt));
  return rows.map((r) => toPurchaseOrderView(r.po, r.supplierName));
}

/** Newest first. `cursor` is the last event already read; the next page starts right after it. */
export async function listAudit(db: Database, actor: ActorScope, opts: { limit?: number; cursor?: string } = {}) {
  requireOwnerForReads(actor);
  const { cursor } = opts;
  if (cursor !== undefined && !isUuid(cursor)) throw new ApiError(400, "INVALID_INPUT", "Penanda halaman tidak valid.", { fieldErrors: { cursor: "Tidak valid." } });
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 500);
  // The database compares the timestamps itself: a JS Date would drop the microseconds and skip or repeat events.
  const after = sql`(${auditEvents.createdAt}, ${auditEvents.id}) < (select c.created_at, c.id from audit_events c where c.id = ${cursor} and c.outlet_id = ${actor.outletId})`;
  const rows = await db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.outletId, actor.outletId), cursor === undefined ? undefined : after))
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit).map((a) => ({
    id: a.id,
    action: a.action,
    actorRole: a.actorRole,
    entityType: a.entityType,
    entityId: a.entityId,
    payload: a.payloadJson,
    createdAt: a.createdAt.toISOString(),
  }));
  return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null };
}
