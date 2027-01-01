import { and, desc, eq, inArray } from "drizzle-orm";
import { poDrafts, promoArtifacts, promoPlans } from "@/db/schema";
import type { Executor } from "@/db/types";
import {
  buildSourceSnapshot,
  calculateOfferHpp,
  calculateStockAndPoDrafts,
  evaluateMargin,
  formatRupiah,
  hashSnapshot,
  type MarginResult,
  type StockPlan,
} from "@/lib/umkm-engine";
import { effectivePolicy, type OpenPlan } from "@/lib/workspace-model";
import { writeAudit, type AuditInput } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import { loadOutletData } from "./outlet-data";
import type { ActorScope } from "./session";

/** Drafts the owner can still decide on. */
export const OPEN_STATUSES = ["PENDING", "BLOCKED", "STALE"] as const;

export const DEFAULT_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** PRD §6: drafts live 24 h by default; `PO_DRAFT_TTL_MS` shortens it so AT-08 can be exercised in seconds. */
export function draftTtlMs(): number {
  const raw = Number(process.env.PO_DRAFT_TTL_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_DRAFT_TTL_MS;
}

/** Who a plan is stored for. */
export type PlanActor = Pick<ActorScope, "userId" | "outletId" | "role">;

export type PlanInput = {
  offerId: string;
  targetQty: number;
  priceIdr: number;
  title?: string;
  /** Spending cap for this plan, when the owner named one that is tighter than the outlet policy. */
  budgetIdr?: number | null;
  /** itemId -> supplier quote id chosen by the owner. */
  supplierOverrides?: Record<string, string>;
  /** Set when this plan revises an earlier version. */
  supersedesPlanId?: string;
};

export type PlanOutcome =
  | { status: "MISSING_DATA"; issues: string[] }
  | { status: "MARGIN_FAIL"; hppIdr: number; margin: MarginResult }
  | {
      status: "CREATED";
      planId: string;
      version: number;
      planStatus: "READY" | "DRAFT";
      offerName: string;
      hppIdr: number;
      margin: MarginResult;
      stock: StockPlan;
      /** One per entry of `stock.drafts`, in that order. */
      draftIds: string[];
      expiresAt: Date;
    };

const HPP_REASON: Record<string, string> = {
  MISSING_COST: "biaya satuan belum diisi",
  UNKNOWN_ITEM: "bahan tidak dikenal",
  INCOMPATIBLE_UNIT: "satuan tidak kompatibel",
  INVALID_QTY: "takaran tidak valid",
};

export function validatePlanInput(input: Pick<PlanInput, "targetQty" | "priceIdr">): void {
  const fieldErrors: Record<string, string> = {};
  if (!Number.isInteger(input.targetQty) || input.targetQty < 1) fieldErrors.targetQty = "Target harus bilangan bulat minimal 1.";
  if (!Number.isInteger(input.priceIdr) || input.priceIdr <= 0) fieldErrors.priceIdr = "Harga harus Rupiah bulat lebih dari Rp0.";
  if (Object.keys(fieldErrors).length > 0) throw new ApiError(400, "INVALID_INPUT", "Input rencana promo tidak valid.", { fieldErrors });
}

/**
 * Computes a promo plan with the deterministic engine and, only when it is viable, persists the plan and one
 * PO draft per supplier. Every check runs before the first write, so a rejected outcome leaves no trace.
 * This is the persistence the AI tools (`prepare_po_draft`) call; the model itself never writes rows.
 * Needs the outlet lock: the version is counted from the plans stored so far.
 */
export async function createPlan(ex: Executor, actor: PlanActor, input: PlanInput, now: Date): Promise<PlanOutcome> {
  if (actor.role !== "OWNER") throw forbidden();
  validatePlanInput(input);

  const data = await loadOutletData(ex, actor.outletId);
  const policy = effectivePolicy(data, input.budgetIdr ?? null);
  const offer = data.offers.find((o) => o.id === input.offerId);
  if (!offer) throw notFound("Paket");
  if (!offer.isActive) throw new ApiError(409, "OFFER_INACTIVE", `${offer.name} sedang nonaktif. Aktifkan dulu di Data Usaha.`);

  const hpp = calculateOfferHpp(offer, data.items);
  if (!hpp.ok) {
    return {
      status: "MISSING_DATA",
      issues: hpp.issues.map((i) => `${i.name}: ${HPP_REASON[i.reason] ?? i.reason}`),
    };
  }

  const margin = evaluateMargin(input.priceIdr, hpp.hppIdr, policy.marginThresholdPct);
  if (!margin.passes) return { status: "MARGIN_FAIL", hppIdr: hpp.hppIdr, margin };

  const stock = calculateStockAndPoDrafts({
    offer,
    items: data.items,
    quotes: data.quotes,
    targetQty: input.targetQty,
    policy,
    supplierOverrides: input.supplierOverrides,
  });
  if (stock.missingStock.length > 0) {
    return { status: "MISSING_DATA", issues: stock.missingStock.map((m) => `${m.name}: stok belum diisi`) };
  }

  const snapshot = buildSourceSnapshot(offer, data.items, data.quotes, policy);
  const sourceDataHash = hashSnapshot(snapshot);
  // One sequence per menu for the form, revisions and the chat: the engine of the chat counts the same way.
  const version = (await ex.$count(promoPlans, and(eq(promoPlans.outletId, actor.outletId), eq(promoPlans.offerId, offer.id)))) + 1;
  const planStatus = stock.drafts.length === 0 ? "READY" : "DRAFT";

  const [plan] = await ex
    .insert(promoPlans)
    .values({
      outletId: actor.outletId,
      version,
      title: input.title ?? `${offer.name} · ${input.targetQty} paket`,
      offerId: offer.id,
      targetQty: input.targetQty,
      proposedPriceIdr: input.priceIdr,
      hppIdr: hpp.hppIdr,
      marginPct: margin.marginPctDisplay.toFixed(2),
      budgetIdr: input.budgetIdr ?? null,
      status: planStatus,
      supersedesPlanId: input.supersedesPlanId ?? null,
    })
    .returning();

  const expiresAt = new Date(now.getTime() + draftTtlMs());
  const draftIds: string[] = [];
  for (const proposal of stock.drafts) {
    const [row] = await ex
      .insert(poDrafts)
      .values({
        outletId: actor.outletId,
        promoPlanId: plan.id,
        planVersion: version,
        supplierName: proposal.supplierName,
        itemsJson: { items: proposal.items, unsourced: proposal.unsourced },
        totalIdr: proposal.totalIdr,
        status: proposal.status,
        blockReasonsJson: proposal.status === "BLOCKED" ? proposal.blockReasons : null,
        sourceDataHash,
        sourceSnapshotJson: snapshot,
        expiresAt,
      })
      .returning({ id: poDrafts.id });
    draftIds.push(row.id);
  }

  return { status: "CREATED", planId: plan.id, version, planStatus, offerName: offer.name, hppIdr: hpp.hppIdr, margin, stock, draftIds, expiresAt };
}

/** Closes plans that a newer version replaces, with every draft the owner has not decided on yet. */
export async function supersedePlans(ex: Executor, actor: PlanActor, planIds: string[], now: Date): Promise<void> {
  if (planIds.length === 0) return;
  await ex
    .update(poDrafts)
    .set({ status: "SUPERSEDED", decidedAt: now, decidedBy: actor.userId })
    .where(and(inArray(poDrafts.promoPlanId, planIds), inArray(poDrafts.status, [...OPEN_STATUSES])));
  await ex.update(promoPlans).set({ status: "SUPERSEDED" }).where(inArray(promoPlans.id, planIds));
}

/** The newest plan of a menu that the owner can still decide on, or null. */
export async function findOpenPlan(ex: Executor, outletId: string, offerId: string): Promise<OpenPlan | null> {
  const plans = await plansOf(ex, outletId, offerId);
  const open = plans.find((p) => !["EXECUTED", "COMPLETED", "SUPERSEDED", "REJECTED"].includes(p.status));
  return open ? { planId: open.id, version: open.version, targetQty: open.targetQty, priceIdr: open.proposedPriceIdr } : null;
}

const plansOf = (ex: Executor, outletId: string, offerId: string) =>
  ex
    .select()
    .from(promoPlans)
    .where(and(eq(promoPlans.outletId, outletId), eq(promoPlans.offerId, offerId)))
    .orderBy(desc(promoPlans.createdAt), desc(promoPlans.version));

export type ChatPlan = Pick<PlanInput, "offerId" | "targetQty" | "priceIdr" | "budgetIdr"> & {
  /** The open plan the owner chose to replace; empty when there was none. */
  replaces?: Pick<OpenPlan, "planId" | "version"> | null;
};

/**
 * Stores a plan of a chat as the next version of its menu, and closes only the plan the owner chose to replace
 * (rule of Azfa, PR #10): when another one is open by now it is 409 PLAN_CHANGED and nothing is stored.
 * Needs the outlet lock. An outcome other than CREATED has written nothing.
 */
export async function storeChatPlan(ex: Executor, actor: PlanActor, { replaces, ...input }: ChatPlan, source: string, now: Date, auditActor: AuditInput["actor"] = actor): Promise<PlanOutcome> {
  const open = await findOpenPlan(ex, actor.outletId, input.offerId);
  if (open?.planId !== replaces?.planId || open?.version !== replaces?.version) throw planChanged();
  const [latest] = await plansOf(ex, actor.outletId, input.offerId);
  const created = await createPlan(ex, actor, { ...input, supersedesPlanId: latest?.id }, now);
  if (created.status !== "CREATED") return created;

  if (replaces) {
    await supersedePlans(ex, actor, [replaces.planId], now);
    await ex.update(promoArtifacts).set({ status: "OUTDATED" }).where(and(eq(promoArtifacts.promoPlanId, replaces.planId), eq(promoArtifacts.status, "CURRENT")));
  }
  await writeAudit(ex, {
    actor: auditActor,
    action: "PLAN_CREATED",
    entityType: "promo_plan",
    entityId: created.planId,
    payload: {
      source,
      targetQty: input.targetQty,
      price: formatRupiah(input.priceIdr),
      newVersion: created.version,
      drafts: created.draftIds.length,
      total: formatRupiah(created.stock.totalIdr),
    },
  });
  return created;
}

export const planChanged = () =>
  new ApiError(409, "PLAN_CHANGED", "Rencana paket ini sudah berubah sejak kartu ini dibuat, jadi tidak ada yang diganti. Kirim ulang tujuan promonya untuk memakai rencana terbaru.");

/** Recomputes a plan's status from its drafts: executed together, rejected together, or still in progress. */
export async function syncPlanStatus(ex: Executor, planId: string): Promise<void> {
  const [plan] = await ex.select().from(promoPlans).where(eq(promoPlans.id, planId));
  if (!plan || plan.status === "SUPERSEDED") return;
  const drafts = await ex.select({ status: poDrafts.status }).from(poDrafts).where(eq(poDrafts.promoPlanId, planId));
  if (drafts.length === 0) return;
  const any = (status: string) => drafts.some((d) => d.status === status);
  const open = any("PENDING") || any("BLOCKED") || any("STALE");
  const next = !open
    ? any("EXECUTED")
      ? "EXECUTED"
      : "REJECTED"
    : any("STALE") && !any("PENDING") && !any("BLOCKED")
      ? "STALE"
      : "DRAFT";
  if (next !== plan.status) await ex.update(promoPlans).set({ status: next }).where(eq(promoPlans.id, planId));
}
