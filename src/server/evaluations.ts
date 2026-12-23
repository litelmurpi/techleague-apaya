import { and, eq } from "drizzle-orm";
import { campaignEvaluations, outlets, promoPlans } from "@/db/schema";
import type { Database } from "@/db/types";
import { evaluateCampaign, formatRupiah, type CampaignEvaluation } from "@/lib/umkm-engine";
import { writeAudit } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import type { ActorScope } from "./session";

const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export type EvaluationView = CampaignEvaluation & {
  id: string;
  planId: string;
  planVersion: number;
  isSynthetic: boolean;
  notes: string | null;
  createdAt: string;
};

/** Plans a promo can be evaluated against: finished with a PO, or ready because stock already covered it. */
const EVALUABLE = ["EXECUTED", "READY", "COMPLETED"];

/**
 * Post-promo evaluation (AT-16). Every figure is computed here by the deterministic engine from the
 * approved price and HPP stored on the plan; the model only reads the result afterwards.
 */
export async function recordEvaluation(
  db: Database,
  actor: ActorScope,
  planId: string,
  input: { actualUnitsSold: unknown; idempotencyKey: unknown; notes?: unknown }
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

  return db.transaction(async (tx) => {
    await tx.select({ id: outlets.id }).from(outlets).where(eq(outlets.id, actor.outletId)).for("update");
    const [plan] = await tx
      .select()
      .from(promoPlans)
      .where(and(eq(promoPlans.id, planId), eq(promoPlans.outletId, actor.outletId)));
    if (!plan) throw notFound("Rencana promo");

    const compute = (sold: number) => evaluateCampaign(plan.targetQty, sold, plan.proposedPriceIdr, plan.hppIdr);
    const toView = (row: typeof campaignEvaluations.$inferSelect): EvaluationView => ({
      ...compute(row.actualUnitsSold),
      id: row.id,
      planId: row.promoPlanId,
      planVersion: row.planVersion,
      isSynthetic: row.isSynthetic,
      notes: row.notes,
      createdAt: row.createdAt.toISOString(),
    });

    const [existing] = await tx
      .select()
      .from(campaignEvaluations)
      .where(and(eq(campaignEvaluations.promoPlanId, plan.id), eq(campaignEvaluations.idempotencyKey, key)));
    if (existing) {
      if (existing.actualUnitsSold !== actualUnitsSold) {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Kunci yang sama sudah dipakai dengan jumlah terjual berbeda.");
      }
      return { replayed: true, evaluation: toView(existing) };
    }

    if (!EVALUABLE.includes(plan.status)) {
      throw new ApiError(409, "INVALID_STATE", `Rencana berstatus ${plan.status} belum dapat dievaluasi.`, {
        details: { status: plan.status },
      });
    }

    const result = compute(actualUnitsSold);
    const [row] = await tx
      .insert(campaignEvaluations)
      .values({
        promoPlanId: plan.id,
        planVersion: plan.version,
        idempotencyKey: key,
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
        actualUnitsSold,
        revenue: formatRupiah(result.actualRevenueIdr),
        grossProfit: formatRupiah(result.actualGrossProfitIdr),
        synthetic: actor.isDemo,
      },
    });
    return { replayed: false, evaluation: toView(row) };
  });
}
