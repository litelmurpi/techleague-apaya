import { createHash } from "node:crypto";
import { z } from "zod";
import { evaluateCampaign } from "../umkm-engine";
import { fixtureSchema } from "./context";
import { forecastArtifactSchema, type ForecastArtifact } from "./forecast";
import type { EnqueueInput } from "./jobs";
import { computeWeekdayWeekendDemand, type DailySaleRow, type DemandOpts } from "./learning";
import type { ActorScope, PromoOutcomeRecord, ServiceIssue } from "./memory";

const id = z.string().trim().min(1);
const quantity = z.number().finite().nonnegative();
const units = z.number().int().nonnegative().safe();
const positiveInt = z.number().int().positive().safe();
const date = z.iso.date();
const dayMs = 86_400_000;
const invalid = () => ({ status: "invalid_input" as const, issues: [{ code: "INVALID_INPUT" }] });

/** Canonical synthetic AT-15 fixture; each invocation owns its arrays and objects. */
export function createKedaiKopiPagiFixture() {
  return fixtureSchema.parse({
    synthetic: true, referencePricesIdr: { "americano-r": 18000 },
    workspace: {
      id: "ws-kopi-pagi", outletId: "ws-kopi-pagi", name: "Kedai Kopi Pagi", outletName: "Outlet Pagi",
      policy: { marginThresholdPct: 35, spendingLimitIdr: 300000 },
      items: [
        { id: "beans", name: "Biji Kopi", kind: "RAW_MATERIAL", baseUnit: "g", unitCostIdr: 160, stock: 300, isPerishable: false },
        { id: "water", name: "Air Mineral", kind: "RAW_MATERIAL", baseUnit: "ml", unitCostIdr: 1, stock: 30000, isPerishable: false },
        { id: "ice", name: "Es Batu", kind: "RAW_MATERIAL", baseUnit: "g", unitCostIdr: 1, stock: 12000, isPerishable: true },
        { id: "cup", name: "Cup & Kemasan Paket", kind: "PACKAGING", baseUnit: "pcs", unitCostIdr: 1500, stock: 100, isPerishable: false },
      ],
      offers: [{ id: "americano-r", name: "Americano Regular", isBundle: false, components: [
        { itemId: "beans", qty: 18 }, { itemId: "water", qty: 150 }, { itemId: "ice", qty: 100 }, { itemId: "cup", qty: 1 },
      ] }],
      quotes: [{ id: "q-beans", supplierId: "pagi-pantry", supplierName: "Grosir Fiktif", itemId: "beans", packSize: 1000,
        packLabel: "1000 g", pricePerPackIdr: 160000, moqPacks: 1, leadTimeDays: 1, isActive: true }],
    },
  });
}

export const DEFAULT_RESTOCK_BUFFER_DAYS = 1;
export const DEFAULT_RESTOCK_COVER_DAYS = 7;
const stockTriggerBoundsSchema = z.strictObject({
  avgDailyUse: z.number().finite().positive(),
  leadTimeDays: units,
  bufferDays: units.default(DEFAULT_RESTOCK_BUFFER_DAYS),
  coverDays: positiveInt.default(DEFAULT_RESTOCK_COVER_DAYS),
});

export function computeStockTriggerBounds(input: z.input<typeof stockTriggerBoundsSchema>) {
  const parsed = stockTriggerBoundsSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const { avgDailyUse, leadTimeDays, bufferDays, coverDays } = parsed.data;
  const lowStockThresholdQty = avgDailyUse * (leadTimeDays + bufferDays);
  const restockTargetQty = Math.ceil(avgDailyUse * (leadTimeDays + bufferDays + coverDays));
  if (!Number.isFinite(lowStockThresholdQty) || !Number.isSafeInteger(restockTargetQty) || restockTargetQty < lowStockThresholdQty) return invalid();
  return { status: "ok" as const, lowStockThresholdQty, restockTargetQty };
}

const stockTriggerSchema = z.strictObject({
  workspaceId: id, outletId: id, itemId: id, available: quantity.nullable(), threshold: z.number().finite().positive(), policyVersion: id,
  restockTargetQty: z.number().finite().positive(),
  existingEpisodes: z.array(z.strictObject({
    episodeId: id, status: z.enum(["OPEN", "CLOSED"]), policyVersion: id.optional(),
    jobState: z.enum(["QUEUED", "CLAIMED", "COMPLETED", "FAILED", "BLOCKED"]).optional(),
    jobErrorCode: id.nullable().optional(),
    openedAt: z.iso.datetime({ offset: true }), closedAt: z.iso.datetime({ offset: true }).optional(),
  })),
});

const keySegment = id.refine(value => !value.includes(":"));
const stockJobKeySchema = z.strictObject({ itemId: keySegment, episodeId: keySegment, policyVersion: keySegment });
export function buildStockJobDedupeKey(input: z.input<typeof stockJobKeySchema>) {
  const parsed = stockJobKeySchema.safeParse(input);
  if (!parsed.success) return invalid();
  const { itemId, episodeId, policyVersion } = parsed.data;
  return { status: "ok" as const, dedupeKey: `STOCK_CRITICAL:${itemId}:${episodeId}:${policyVersion}` };
}

export function evaluateStockTrigger(input: z.input<typeof stockTriggerSchema>) {
  const parsed = stockTriggerSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const p = parsed.data;
  if (p.restockTargetQty < p.threshold) return invalid();
  if (new Set(p.existingEpisodes.map(e => e.episodeId)).size !== p.existingEpisodes.length ||
      p.existingEpisodes.filter(e => e.status === "OPEN").length > 1) {
    return { status: "invalid_input" as const, issues: [{ code: "CORRUPT_EPISODE_STATE" }] };
  }
  if (p.available === null) return { status: "ok" as const, stockStatus: "UNKNOWN" as const, decision: "MISSING_STOCK_DATA" as const,
    shouldEnqueueJob: false, requiresPhysicalCheckTask: true, canCreatePoDraft: false };
  const active = p.existingEpisodes.find(e => e.status === "OPEN");
  if (p.available <= p.threshold) {
    const stockStatus = p.available === 0 ? "OUT" : "LOW";
    const jobContext: Omit<EnqueueInput, "dedupeKey"> = {
      workspaceId: p.workspaceId, outletId: p.outletId, policyVersion: p.policyVersion, jobType: "STOCK_CRITICAL",
      allowedActions: ["persist_finding"], payload: { itemId: p.itemId, requiredQty: p.restockTargetQty, persistDeterministicOnLlmFailure: true },
    };
    if (active) {
      if (active.jobState === "BLOCKED" && active.jobErrorCode === "POLICY_CHANGED" && active.policyVersion !== p.policyVersion) {
        return { status: "ok" as const, decision: "REENQUEUE_FOR_POLICY_CHANGE" as const, shouldEnqueueJob: true, activeEpisodeId: active.episodeId, stockStatus, jobContext };
      }
      return { status: "ok" as const, decision: "DEDUPLICATED_OPEN_EPISODE" as const, shouldEnqueueJob: false, activeEpisodeId: active.episodeId, stockStatus };
    }
    const episodeSequence = p.existingEpisodes.filter(e => e.status === "CLOSED").length + 1;
    return { status: "ok" as const, decision: "OPEN_EPISODE_AND_ENQUEUE" as const, shouldEnqueueJob: true, episodeSequence, stockStatus, jobContext };
  }
  return active
    ? { status: "ok" as const, decision: "CLOSE_RECOVERED_EPISODE" as const, shouldEnqueueJob: false, recoveredEpisodeId: active.episodeId,
      keepsExistingPhysicalCheckTasksOpen: true, stockStatus: "OK" as const }
    : { status: "ok" as const, decision: "NO_TRIGGER" as const, shouldEnqueueJob: false, stockStatus: "OK" as const };
}

export const STAFF_TOOL_ALLOWLIST = ["get_staff_context", "get_menu_recipe", "get_operational_stock", "get_active_promotions", "get_my_tasks", "complete_staff_task"] as const;
const staffCheckSchema = z.strictObject({
  outletId: id, itemId: id, itemName: id, reason: z.enum(["STOCK_CRITICAL_OPENED", "STOCK_UNKNOWN", "PERISHABLE_EXCESS_CHECK"]),
  episodeKey: id,
  existingOpenTasks: z.array(z.strictObject({ id, outletId: id, itemId: id.optional(), status: z.enum(["OPEN", "DONE"]) })),
});
export function evaluateStaffCheckTaskRule(input: z.input<typeof staffCheckSchema>) {
  const parsed = staffCheckSchema.safeParse(input);
  if (!parsed.success) return { ...invalid(), shouldCreateTask: false };
  const p = parsed.data;
  const taskId = `task_${createHash("sha256").update(JSON.stringify([p.outletId, p.itemId, p.episodeKey])).digest("hex").slice(0, 48)}`;
  if (p.existingOpenTasks.some(t => t.outletId === p.outletId && t.status === "OPEN" && (t.itemId === p.itemId || t.id === taskId))) {
    return { status: "ok" as const, decision: "DUPLICATE_OPEN_TASK" as const, shouldCreateTask: false };
  }
  const title = p.reason === "PERISHABLE_EXCESS_CHECK" ? "Periksa kondisi dan penyimpanan bahan berlebih" : "Periksa dan catat stok bahan secara fisik";
  return { status: "ok" as const, decision: "CREATE_PHYSICAL_CHECK_TASK" as const, shouldCreateTask: true,
    taskId, assignmentMode: "OUTLET_QUEUE" as const, assigneeId: null, completableBy: ["OUTLET_STAFF", "OWNER"],
    itemId: p.itemId, title, staysOpenOnStockRecovery: true, mutatesStockOnComplete: false, requiresOwnerApprovalForPo: true };
}

const financialKeys = new Set(["hppIdr", "unitCostIdr", "marginPct", "marginThresholdPct", "spendingLimitIdr", "budgetIdr", "planBudgetIdr", "pricePerPackIdr", "supplierQuotes", "actualCogsIdr", "actualGrossProfitIdr", "targetGrossProfitIdr", "costVariancePerUnitIdr", "quotes", "actualRevenueIdr", "targetRevenueIdr", "revenueIdr", "revenueVarianceIdr", "grossProfitIdr", "totalIdr", "planTotalIdr", "requestedTotalIdr", "supplierId", "supplierName", "quoteId", "moqPacks", "poDrafts", "drafts", "purchaseOrders", "poNumber", "tradeOffs", "policy", "minPriceIdr", "guardrailReason"].map(key => key.toLowerCase()));
const SENSITIVE_STAFF_KEY = /(?:hpp|unitCost|costIdr|costVariance|margin|spendingLimit|budget|^policy$|minPriceIdr|guardrailReason|supplier|quote|pricePerPack|moqPacks|totalIdr|poDraft|purchaseOrder|poNumber|tradeOff|revenue|cogs|profit)/i;
/** Key-based deep scan of structured payloads, not a detector for sensitive facts in free text. */
export function assertStaffSafePayload(value: unknown): { safe: true } | { safe: false; leakedPaths: string[] } {
  const leakedPaths: string[] = [];
  const ancestors = new WeakSet<object>();
  function scan(node: unknown, path: string) {
    if (node === null || typeof node !== "object" || ancestors.has(node)) return;
    ancestors.add(node);
    for (const [key, child] of Object.entries(node)) {
      const childPath = Array.isArray(node) ? `${path}[${key}]` : path ? `${path}.${key}` : key;
      if (financialKeys.has(key.toLowerCase()) || SENSITIVE_STAFF_KEY.test(key)) leakedPaths.push(childPath);
      scan(child, childPath);
    }
    ancestors.delete(node);
  }
  scan(value, "");
  return leakedPaths.length ? { safe: false, leakedPaths } : { safe: true };
}

const reportJobKeySchema = z.strictObject({
  jobType: z.enum(["DAILY_REPORT", "MONTHLY_REPORT"]), periodStart: date, revision: positiveInt.default(1),
});
const isReportPeriodStart = (p: z.infer<typeof reportJobKeySchema>) => p.jobType === "DAILY_REPORT" || p.periodStart.endsWith("-01");

export function buildReportJobDedupeKey(input: z.input<typeof reportJobKeySchema>) {
  const parsed = reportJobKeySchema.safeParse(input);
  if (!parsed.success || !isReportPeriodStart(parsed.data)) return invalid();
  const { jobType, periodStart, revision } = parsed.data;
  return { status: "ok" as const, dedupeKey: `${jobType}:${periodStart}${revision > 1 ? `:r${revision}` : ""}` };
}

const reportTriggerSchema = reportJobKeySchema.extend({
  workspaceId: id, outletId: id, policyVersion: id,
  nowMs: z.number().int().safe().refine(n => Number.isFinite(new Date(n).getTime())), timezone: id.default("Asia/Jakarta"),
});
export function evaluatePeriodicReportTrigger(input: z.input<typeof reportTriggerSchema>) {
  const parsed = reportTriggerSchema.safeParse(input);
  if (!parsed.success) return { ...invalid(), shouldEnqueueJob: false };
  const p = parsed.data;
  let localToday: string;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: p.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(p.nowMs);
    const part = (type: string) => parts.find(p => p.type === type)!.value;
    localToday = `${part("year")}-${part("month")}-${part("day")}`;
  } catch { return { ...invalid(), shouldEnqueueJob: false }; }
  if (!isReportPeriodStart(p)) return { ...invalid(), shouldEnqueueJob: false };
  const end = new Date(`${p.periodStart}T00:00:00Z`);
  if (p.jobType === "DAILY_REPORT") end.setUTCDate(end.getUTCDate() + 1);
  else end.setUTCMonth(end.getUTCMonth() + 1);
  const periodEndExclusive = end.toISOString().slice(0, 10);
  if (!date.safeParse(periodEndExclusive).success) return { ...invalid(), shouldEnqueueJob: false };
  if (periodEndExclusive > localToday) return { status: "blocked" as const, decision: "PERIOD_NOT_CLOSED" as const, shouldEnqueueJob: false, periodEndExclusive };
  const jobContext: Omit<EnqueueInput, "dedupeKey"> = {
    workspaceId: p.workspaceId, outletId: p.outletId, policyVersion: p.policyVersion, jobType: p.jobType,
    allowedActions: ["persist_report"], payload: { periodStart: p.periodStart, periodEndExclusive, revision: p.revision },
  };
  return { status: "ok" as const, shouldEnqueueJob: true, periodEndExclusive, revision: p.revision, jobContext };
}

const emailGateSchema = z.strictObject({ ownerApproved: z.boolean(), scheduleActive: z.boolean(), optIn: z.boolean(), recipientVerified: z.boolean(), email: z.string() });
export function evaluateReportEmailGate(input: z.input<typeof emailGateSchema>) {
  const parsed = emailGateSchema.safeParse(input);
  if (!parsed.success) return { allowed: false, reasons: ["INVALID_INPUT"] };
  const p = parsed.data;
  const reasons: string[] = [];
  if (!p.ownerApproved) reasons.push("OWNER_APPROVAL_REQUIRED");
  if (!p.scheduleActive) reasons.push("SCHEDULE_INACTIVE");
  if (!p.optIn) reasons.push("RECIPIENT_NOT_OPTED_IN");
  if (!p.recipientVerified) reasons.push("RECIPIENT_NOT_VERIFIED");
  if (!z.email().safeParse(p.email).success) reasons.push("INVALID_EMAIL");
  return { allowed: reasons.length === 0, reasons };
}

export const DEFAULT_DEMAND_THRESHOLDS = { minClosedDays: 28, minWeekendDays: 4, minWeekdayDays: 10 } as const;
export function evaluateDemandInsightRule(rows: readonly DailySaleRow[], opts: DemandOpts) {
  // The learning module validates every row (including excluded rows) and owns all metric arithmetic.
  const result = computeWeekdayWeekendDemand(rows, { ...DEFAULT_DEMAND_THRESHOLDS, ...opts });
  if (result.status === "invalid_input") return result;
  const closedRows = rows.filter(r => r.date >= result.data.periodStart && r.date <= opts.closedThroughDate);
  const byDate = new Map<string, number>();
  for (const row of closedRows) byDate.set(row.date, (byDate.get(row.date) ?? 0) + row.qtySold);
  return { ...result, excludedOpenPeriodRows: rows.filter(r => r.date > opts.closedThroughDate).length,
    observedZeroSalesDays: [...byDate.values()].filter(qty => qty === 0).length,
    missingDays: Math.round((Date.parse(result.data.periodEndExclusive) - Date.parse(result.data.periodStart)) / dayMs) - result.data.closedDays };
}

const MAX_REVENUE_IDR = 2_000_000_000;
const realizationSchema = z.strictObject({
  planId: id, planVersion: positiveInt, targetQty: positiveInt, priceIdr: positiveInt, hppIdr: units, isSynthetic: z.boolean(),
  source: z.enum(["POS", "MANUAL"]),
  posSales: z.array(z.strictObject({ saleId: id, unitsSold: units, unitHppIdr: units, status: z.enum(["COMMITTED", "VOIDED"]) })),
  manualTotalUnits: units.optional(),
  expectedCommittedSaleIds: z.array(id).optional(),
});
export function reconcilePromoRealization(input: z.input<typeof realizationSchema>) {
  const parsed = realizationSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const p = parsed.data;
  const fail = (code: string) => ({ status: "invalid_input" as const, issues: [{ code }] });
  const posIds = new Set(p.posSales.map(s => s.saleId));
  if (posIds.size !== p.posSales.length) return fail("DUPLICATE_POS_SALE_ID");
  if ((p.source === "MANUAL") !== (p.manualTotalUnits !== undefined)) return invalid();

  const committed = p.posSales.filter(sale => sale.status === "COMMITTED");
  if (p.expectedCommittedSaleIds !== undefined) {
    const expected = new Set(p.expectedCommittedSaleIds);
    if (expected.size !== p.expectedCommittedSaleIds.length) return invalid();
    if (expected.size !== committed.length || committed.some(sale => !expected.has(sale.saleId))) {
      return { status: "conflict" as const, issues: [{ code: "SALES_CHANGED" }] };
    }
  }

  let posUnits = 0;
  let posCogsIdr = 0;
  for (const sale of committed) {
    const saleCogsIdr = sale.unitsSold * sale.unitHppIdr;
    posUnits += sale.unitsSold;
    posCogsIdr += saleCogsIdr;
    if (![posUnits, saleCogsIdr, posCogsIdr].every(Number.isSafeInteger)) return fail("UNSAFE_TOTAL");
  }
  const voidedUnitsExcluded = p.posSales.filter(s => s.status === "VOIDED").reduce((sum, s) => sum + s.unitsSold, 0);
  const actualUnitsSold = p.manualTotalUnits ?? posUnits;
  if (actualUnitsSold < posUnits) return fail("BELOW_POS_SALES");
  const manualAdditionalUnits = actualUnitsSold - posUnits;
  const manualAdditionalCogsIdr = manualAdditionalUnits * p.hppIdr;
  const data = evaluateCampaign(p.targetQty, actualUnitsSold, p.priceIdr, p.hppIdr, { units: posUnits, cogsIdr: posCogsIdr });
  const totals = [
    data.targetRevenueIdr, data.actualRevenueIdr, data.actualCogsIdr, data.actualGrossProfitIdr, data.targetGrossProfitIdr,
    data.revenueVarianceIdr, p.targetQty * p.hppIdr, manualAdditionalCogsIdr, voidedUnitsExcluded,
  ];
  if (!totals.every(Number.isSafeInteger) || Math.max(data.targetRevenueIdr, data.actualRevenueIdr, data.actualCogsIdr) > MAX_REVENUE_IDR) {
    return fail("UNSAFE_TOTAL");
  }
  return { status: "ok" as const, data: { ...data, planId: p.planId, planVersion: p.planVersion, isSynthetic: p.isSynthetic,
    source: p.source, posUnits, isEstimatedCogs: manualAdditionalUnits > 0,
    sourceBreakdown: { posUnits, posCogsIdr, manualAdditionalUnits, manualAdditionalCogsIdr, voidedUnitsExcluded },
    resolvedSourceKind: p.source } };
}

export function evaluatePriorOutcomeEligibility(input: {
  scope: ActorScope; offerId: string; currentHppIdr: number | null; currentMarginThresholdPct: number; outcomes: PromoOutcomeRecord[];
}) {
  const { scope } = input;
  if (scope.actorRole !== "OWNER" || !["HQ", "FINANCE", "OPS"].includes(scope.agentRole)) return { status: "forbidden" as const };
  const parsed = z.strictObject({ workspaceId: id, outletId: id, offerId: id, currentHppIdr: quantity.nullable(), currentMarginThresholdPct: z.number().min(0).lt(100) })
    .safeParse({ workspaceId: scope.workspaceId, outletId: scope.outletId, offerId: input.offerId, currentHppIdr: input.currentHppIdr, currentMarginThresholdPct: input.currentMarginThresholdPct });
  if (!parsed.success) return invalid();
  return { status: "ok" as const, data: input.outcomes.filter(o => o.workspaceId === scope.workspaceId && o.outletId === scope.outletId && o.offerId === input.offerId)
    .map(outcome => ({ ...outcome, costChanged: input.currentHppIdr !== null && outcome.hppIdr !== input.currentHppIdr,
      advisoryOnly: true as const, requiresFreshFactsValidation: true as const })) };
}

const forecastEligibilitySchema = z.strictObject({
  asOfDate: date, minObservedDays: positiveInt.default(14),
  minCoverageRatio: z.number().min(0).max(1).default(0.8), maxCutoffLagDays: units.default(3),
});
export function evaluateForecastEligibility(input: {
  scope: ActorScope;
  artifact: ForecastArtifact; asOfDate: string; minObservedDays?: number; minCoverageRatio?: number; maxCutoffLagDays?: number;
}) {
  const forbidden = () => ({ status: "forbidden" as const, eligible: false, artifactSourceKind: "forecast" as const,
    historyInputSourceKind: null, advisoryOnly: true as const, canMutateTransactions: false as const,
    requiresOwnerApprovalForPo: true as const, issues: [{ code: "FORBIDDEN_FORECAST_SCOPE" }] });
  const scope = input?.scope;
  if (!scope?.workspaceId?.trim() || !scope.outletId?.trim() || scope.actorRole !== "OWNER" ||
      !["HQ", "FINANCE", "OPS"].includes(scope.agentRole)) return forbidden();
  const { scope: validatedScope, artifact, ...params } = input;
  const parsedArtifact = forecastArtifactSchema.safeParse(artifact);
  if (parsedArtifact.success && (parsedArtifact.data.workspaceId !== validatedScope.workspaceId ||
      parsedArtifact.data.outletId !== validatedScope.outletId)) return forbidden();
  const parsed = forecastEligibilitySchema.safeParse(params);
  const issues: ServiceIssue[] = [];
  if (!parsed.success || !parsedArtifact.success) issues.push({ code: "INVALID_INPUT" });
  else {
    const a = parsedArtifact.data;
    const { asOfDate, minObservedDays, minCoverageRatio, maxCutoffLagDays } = parsed.data;
    if (a.status !== "COMPLETED") issues.push({ code: a.status === "UNAVAILABLE" ? "FORECAST_UNAVAILABLE" : "FORECAST_INSUFFICIENT_DATA" });
    if (!a.predictions.length) issues.push({ code: "FORECAST_NO_PREDICTIONS" });
    if (a.coverage.observedDays < minObservedDays) issues.push({ code: "FORECAST_LOW_OBSERVATIONS" });
    if (a.coverage.ratio < minCoverageRatio) issues.push({ code: "FORECAST_LOW_COVERAGE" });
    const lag = (Date.parse(asOfDate) - Date.parse(a.actualCutoff)) / dayMs;
    if (lag < 0) issues.push({ code: "FORECAST_CUTOFF_IN_FUTURE" });
    if (lag > maxCutoffLagDays) issues.push({ code: "FORECAST_STALE_CUTOFF" });
  }
  return { status: issues.length === 0 ? "ok" as const : "blocked" as const, eligible: issues.length === 0, artifactSourceKind: "forecast" as const,
    historyInputSourceKind: parsed.success && parsedArtifact.success ? parsedArtifact.data.inputSourceKind : null,
    advisoryOnly: true as const, canMutateTransactions: false as const, requiresOwnerApprovalForPo: true as const, issues };
}
