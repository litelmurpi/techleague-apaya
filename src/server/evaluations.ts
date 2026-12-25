import { and, eq, sql } from "drizzle-orm";
import { campaignEvaluations, outlets, promoPlans, saleLines, sales } from "@/db/schema";
import type { Database, Executor } from "@/db/types";
import { evaluateCampaign, formatRupiah, type CampaignEvaluation } from "@/lib/umkm-engine";
import { writeAudit } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import { findReplay, saveReplay } from "./idempotency";
import type { ActorScope } from "./session";
import { hashRequest, isUuid } from "./validate";

export type EvaluationSource = "POS" | "MANUAL";

export type EvaluationView = CampaignEvaluation & {
  id: string;
  planId: string;
  planVersion: number;
  /** POS = exactly what the till recorded. MANUAL = a total entered by the owner, which includes `posUnits`. */
  source: EvaluationSource;
  posUnits: number;
  /** Part of `actualCogsIdr`: the HPP stored on the till sales. */
  posCogsIdr: number;
  /** The other part: units only the owner reported, at the HPP of the plan. An estimate, not a recorded cost. */
  estimatedUnits: number;
  estimatedCogsIdr: number;
  isSynthetic: boolean;
  notes: string | null;
  createdAt: string;
};

/** Plans a promo can be evaluated against: finished with a PO, or ready because stock already covered it. */
const EVALUABLE = ["EXECUTED", "READY", "COMPLETED"];
const MAX_REVENUE_IDR = 2_000_000_000; // integer column limit

/** `ref` names exactly these sales. It changes with every sale or void, also when the totals happen to stay the same. */
export type PromoSales = { units: number; cogsIdr: number; transactions: number; ref: string };
export const NO_SALES: PromoSales = { units: 0, cogsIdr: 0, transactions: 0, ref: "none" };

/** What the till sold under each promo: committed sales that carry the plan, and in them only the promo's own menu. */
export async function promoSales(ex: Executor, outletId: string): Promise<Map<string, PromoSales>> {
  const rows = await ex
    .select({
      planId: promoPlans.id,
      units: sql`sum(${saleLines.qty})`.mapWith(Number),
      cogsIdr: sql`sum(${saleLines.unitHppIdr}::bigint * ${saleLines.qty})`.mapWith(Number),
      transactions: sql`count(distinct ${sales.id})`.mapWith(Number),
      // The lines of a sale never change after it is stored, so the ids are enough.
      ref: sql<string>`md5(string_agg(distinct ${sales.id}::text, ',' order by ${sales.id}::text))`,
    })
    .from(sales)
    .innerJoin(promoPlans, eq(promoPlans.id, sales.promoPlanId))
    .innerJoin(saleLines, and(eq(saleLines.saleId, sales.id), eq(saleLines.offerId, promoPlans.offerId)))
    .where(and(eq(sales.outletId, outletId), eq(sales.status, "COMMITTED")))
    .groupBy(promoPlans.id);
  return new Map(rows.map(({ planId, ...sold }) => [planId, sold]));
}

/** The figures as they were stored, so a later sale or void never rewrites an evaluation. */
export const toEvaluationView = (plan: typeof promoPlans.$inferSelect, row: typeof campaignEvaluations.$inferSelect): EvaluationView => ({
  ...evaluateCampaign(plan.targetQty, row.actualUnitsSold, plan.proposedPriceIdr, plan.hppIdr),
  actualCogsIdr: row.actualCogsIdr,
  actualGrossProfitIdr: row.actualGrossProfitIdr,
  id: row.id,
  planId: row.promoPlanId,
  planVersion: row.planVersion,
  source: row.source as EvaluationSource,
  posUnits: row.posUnits,
  posCogsIdr: row.actualCogsIdr - (row.actualUnitsSold - row.posUnits) * plan.hppIdr,
  estimatedUnits: row.actualUnitsSold - row.posUnits,
  estimatedCogsIdr: (row.actualUnitsSold - row.posUnits) * plan.hppIdr,
  isSynthetic: row.isSynthetic,
  notes: row.notes,
  createdAt: row.createdAt.toISOString(),
});

/**
 * Post-promo evaluation (AT-16). Every figure is computed here by the deterministic engine from the
 * approved price and HPP stored on the plan and the HPP of the till sales; the model only reads the result afterwards.
 * `actualUnitsSold` is always the total, so till sales and a manual figure are never added up. `posRef` names the
 * till sales the owner reviewed (left out: none), and those must still be the ones on record: a void and a new sale
 * can keep the number of units and change the HPP. The key belongs to the whole request: sent again unchanged it gives
 * the first result, also after later sales; with any other content it is refused.
 */
export async function recordEvaluation(
  db: Database,
  actor: ActorScope,
  planId: string,
  input: { source?: unknown; actualUnitsSold: unknown; posRef?: unknown; idempotencyKey: unknown; notes?: unknown }
): Promise<{ replayed: boolean; evaluation: EvaluationView }> {
  if (actor.role !== "OWNER") {
    await writeAudit(db, {
      actor,
      action: "EVALUATION_RECORD_DENIED",
      entityType: "promo_plan",
      entityId: isUuid(planId) ? planId : "00000000-0000-0000-0000-000000000000",
    });
    throw forbidden();
  }

  const fieldErrors: Record<string, string> = {};
  const units = input.actualUnitsSold;
  const source = input.source ?? "MANUAL";
  if (source !== "POS" && source !== "MANUAL") fieldErrors.source = "POS atau MANUAL.";
  if (typeof units !== "number" || !Number.isInteger(units) || units < 0) {
    fieldErrors.actualUnitsSold = "Unit terjual harus bilangan bulat 0 atau lebih.";
  }
  const key = typeof input.idempotencyKey === "string" ? input.idempotencyKey.trim() : "";
  if (key.length === 0 || key.length > 128) fieldErrors.idempotencyKey = "Wajib diisi (1-128 karakter).";
  const notes = typeof input.notes === "string" && input.notes.trim() ? input.notes.trim().slice(0, 500) : null;
  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiError(400, "INVALID_INPUT", "Input evaluasi tidak valid.", { fieldErrors });
  }
  if (!isUuid(planId)) throw notFound("Rencana promo");
  const actualUnitsSold = units as number;
  const chosen = source as EvaluationSource;

  return db.transaction(async (tx) => {
    await tx.select({ id: outlets.id }).from(outlets).where(eq(outlets.id, actor.outletId)).for("update");
    const [plan] = await tx
      .select()
      .from(promoPlans)
      .where(and(eq(promoPlans.id, planId), eq(promoPlans.outletId, actor.outletId)));
    if (!plan) throw notFound("Rencana promo");

    const posRef = input.posRef ?? NO_SALES.ref;
    const request = {
      scope: "evaluation.record",
      key,
      requestHash: hashRequest({ planId: plan.id, planVersion: plan.version, source: chosen, actualUnitsSold, posRef, notes }),
    };
    const first = await findReplay<EvaluationView>(tx, actor.outletId, request);
    if (first) return { replayed: true, evaluation: first };

    if (!EVALUABLE.includes(plan.status)) {
      throw new ApiError(409, "INVALID_STATE", `Rencana berstatus ${plan.status} belum dapat dievaluasi.`, {
        details: { status: plan.status },
      });
    }

    // Sales take the same outlet lock, so this count cannot change before the evaluation is stored.
    const recorded = (await promoSales(tx, actor.outletId)).get(plan.id) ?? NO_SALES;
    if (posRef !== recorded.ref || (chosen === "POS" && actualUnitsSold !== recorded.units)) {
      const now = recorded.units ? `${recorded.units} paket dengan HPP ${formatRupiah(recorded.cogsIdr)}` : "0 paket";
      throw new ApiError(409, "SALES_CHANGED", `Catatan kasir sudah berubah, sekarang ${now}. Periksa angka terbaru sebelum menyimpan.`, { details: { posUnits: recorded.units } });
    }
    if (actualUnitsSold < recorded.units) {
      throw new ApiError(422, "BELOW_POS_SALES", `Kasir sudah mencatat ${recorded.units} paket untuk promo ini, jadi totalnya tidak bisa lebih kecil. Batalkan transaksinya di POS kalau salah.`, {
        details: { posUnits: recorded.units },
      });
    }
    const result = evaluateCampaign(plan.targetQty, actualUnitsSold, plan.proposedPriceIdr, plan.hppIdr, recorded);
    if (Math.max(result.actualRevenueIdr, result.actualCogsIdr) > MAX_REVENUE_IDR) {
      throw new ApiError(400, "INVALID_INPUT", "Input evaluasi tidak valid.", { fieldErrors: { actualUnitsSold: "Jumlah terjual terlalu besar." } });
    }
    const [row] = await tx
      .insert(campaignEvaluations)
      .values({
        promoPlanId: plan.id,
        planVersion: plan.version,
        idempotencyKey: key,
        source: chosen,
        posUnits: recorded.units,
        actualUnitsSold,
        actualRevenueIdr: result.actualRevenueIdr,
        actualCogsIdr: result.actualCogsIdr,
        actualGrossProfitIdr: result.actualGrossProfitIdr,
        revenueVarianceIdr: result.revenueVarianceIdr,
        notes,
        isSynthetic: actor.isDemo,
        recordedBy: actor.userId,
      })
      .returning();
    await writeAudit(tx, {
      actor,
      action: "EVALUATION_RECORDED",
      entityType: "promo_plan",
      entityId: plan.id,
      payload: {
        planVersion: plan.version,
        source: chosen === "POS" ? "Dari kasir" : "Input manual",
        actualUnitsSold,
        revenue: formatRupiah(result.actualRevenueIdr),
        grossProfit: formatRupiah(result.actualGrossProfitIdr),
        synthetic: actor.isDemo,
      },
    });
    const evaluation = toEvaluationView(plan, row);
    await saveReplay(tx, actor.outletId, request, evaluation, row.createdAt);
    return { replayed: false, evaluation };
  });
}
