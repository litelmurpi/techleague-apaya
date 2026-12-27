import { createHash } from "node:crypto";
import { z } from "zod";
import { calculateOfferHpp, evaluateCampaign, normalizeQty } from "../umkm-engine";
import { parseScopedFixture } from "./context";
import type {
  ActorScope, BusinessInsight, InsightInput, MemoryStore, PromoOutcomeInput, PromoOutcomeSummary,
  ServiceEnvelope, ServiceIssue, TrustedScope, TypedRef,
} from "./memory";

const dailySaleRowSchema = z.object({
  date: z.iso.date(),
  offerId: z.string().min(1),
  qtySold: z.number().int().nonnegative(),
  source: z.enum(["actual", "forecast", "synthetic"]),
});
export type DailySaleRow = z.infer<typeof dailySaleRowSchema>;

const demandOptsSchema = z.object({
  closedThroughDate: z.iso.date(),
  periodStart: z.iso.date().optional(),
  minClosedDays: z.number().int().min(1).default(28),
  minWeekendDays: z.number().int().min(1).default(4),
  minWeekdayDays: z.number().int().min(1).default(10),
  /** Offers every observed day must report; omit to require each day to carry the union of offers seen. */
  expectedOfferIds: z.array(z.string().min(1)).min(1).optional(),
  /** Rows are already complete daily aggregates (e.g. one total row per day), so missing offers mean zero sales. */
  completeDailyAggregate: z.boolean().default(false),
}).refine(o => o.minWeekendDays + o.minWeekdayDays <= o.minClosedDays, "minWeekendDays + minWeekdayDays must not exceed minClosedDays.")
  .refine(o => !o.periodStart || o.periodStart <= o.closedThroughDate, "periodStart must not be after closedThroughDate.");
export type DemandOpts = z.input<typeof demandOptsSchema>;

type Invalid = { status: "invalid_input"; issues: ServiceIssue[] };
const invalid = (code: string, message: string): Invalid => ({ status: "invalid_input", issues: [{ code, message }] });

/** Strict CSV reader: every row must carry a real date, offerId, integer qty and source; nothing is skipped or defaulted. */
export function parseDailySalesCsv(csvText: string): { status: "ok"; rows: DailySaleRow[] } | Invalid {
  const lines = csvText.split(/\r?\n/).filter(line => line.trim());
  const header = (lines[0] ?? "").split(",").map(col => col.trim());
  const idx = Object.fromEntries(["date", "offerId", "qtySold", "source"].map(col => [col, header.indexOf(col)]));
  if (Object.values(idx).some(i => i < 0)) return invalid("MISSING_COLUMN", "CSV needs date, offerId, qtySold and source columns.");
  const rows: DailySaleRow[] = [];
  for (let line = 1; line < lines.length; line++) {
    const cols = lines[line].split(",").map(col => col.trim());
    const qty = cols[idx.qtySold] ?? "";
    const parsed = dailySaleRowSchema.safeParse({
      date: cols[idx.date], offerId: cols[idx.offerId], source: cols[idx.source],
      qtySold: /^\d+$/.test(qty) ? Number(qty) : Number.NaN,
    });
    if (!parsed.success) return invalid("INVALID_ROW", `Line ${line + 1}: ${parsed.error.issues[0].path.join(".")} invalid.`);
    rows.push(parsed.data);
  }
  return { status: "ok", rows };
}

const addDays = (isoDate: string, days: number) => new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const isWeekend = (isoDate: string) => [0, 6].includes(new Date(`${isoDate}T00:00:00Z`).getUTCDay());

export type DemandResult =
  | Invalid
  | { status: "CURRENT" | "INSUFFICIENT_DATA"; data: {
      periodStart: string; periodEndExclusive: string; closedDays: number;
      weekendDays: number; weekendUnits: number; weekendMean: number;
      weekdayDays: number; weekdayUnits: number; weekdayMean: number;
      relativeLiftPct: number | null; totalUnits: number; coverage: number; sourceKind: "actual" | "synthetic";
    }; sourceHash: string; issues: ServiceIssue[] };

/** Spec §5 WEEKDAY_WEEKEND_DEMAND over closed days only (date <= closedThroughDate). */
export function computeWeekdayWeekendDemand(input: readonly DailySaleRow[], options: DemandOpts): DemandResult {
  const opts = demandOptsSchema.safeParse(options);
  if (!opts.success) return invalid("INVALID_OPTIONS", opts.error.issues[0].message);
  const rowsParsed = z.array(dailySaleRowSchema).safeParse(input);
  if (!rowsParsed.success) return invalid("INVALID_ROW", `${rowsParsed.error.issues[0].path.join(".")} invalid.`);
  const { closedThroughDate, minClosedDays, minWeekendDays, minWeekdayDays } = opts.data;

  const sources = new Set(rowsParsed.data.map(row => row.source));
  if (sources.has("forecast")) return invalid("FORECAST_NOT_OBSERVED", "Forecast rows cannot produce an observed demand pattern.");
  if (sources.size > 1) return invalid("MIXED_SOURCE", "Rows mix actual and synthetic sources.");
  const keys = rowsParsed.data.map(row => `${row.date}|${row.offerId}`);
  if (new Set(keys).size !== keys.length) return invalid("DUPLICATE_OBSERVATION", "Duplicate (date, offerId) rows.");

  const periodEndExclusive = addDays(closedThroughDate, 1);
  const periodStart = opts.data.periodStart ?? rowsParsed.data.map(row => row.date).filter(date => date < periodEndExclusive).sort()[0] ?? closedThroughDate;
  const rows = rowsParsed.data
    .filter(row => row.date >= periodStart && row.date < periodEndExclusive)
    .sort((a, b) => a.date.localeCompare(b.date) || a.offerId.localeCompare(b.offerId));
  const sourceKind = sources.has("actual") ? "actual" : "synthetic";
  const daily = new Map<string, number>();
  const offersByDay = new Map<string, Set<string>>();
  for (const row of rows) {
    daily.set(row.date, (daily.get(row.date) ?? 0) + row.qtySold);
    offersByDay.set(row.date, (offersByDay.get(row.date) ?? new Set()).add(row.offerId));
  }
  if (!opts.data.completeDailyAggregate) {
    const expected = new Set(opts.data.expectedOfferIds ?? rows.map(row => row.offerId));
    const partial = [...offersByDay].find(([, offers]) => offers.size !== expected.size || [...offers].some(id => !expected.has(id)));
    if (partial) return invalid("INCOMPLETE_OFFER_DAY", `${partial[0]} does not report exactly the expected offers.`);
  }

  const sum = (weekend: boolean) => [...daily].filter(([date]) => isWeekend(date) === weekend);
  const [weekend, weekday] = [sum(true), sum(false)];
  const weekendUnits = weekend.reduce((total, [, units]) => total + units, 0);
  const weekdayUnits = weekday.reduce((total, [, units]) => total + units, 0);
  const weekendMean = weekend.length ? weekendUnits / weekend.length : 0;
  const weekdayMean = weekday.length ? weekdayUnits / weekday.length : 0;
  const calendarDays = Math.round((Date.parse(periodEndExclusive) - Date.parse(periodStart)) / 86_400_000);
  const data = {
    periodStart, periodEndExclusive, closedDays: daily.size,
    weekendDays: weekend.length, weekendUnits, weekendMean,
    weekdayDays: weekday.length, weekdayUnits, weekdayMean,
    relativeLiftPct: weekdayMean > 0 ? ((weekendMean - weekdayMean) / weekdayMean) * 100 : null,
    totalUnits: weekendUnits + weekdayUnits, coverage: calendarDays > 0 ? daily.size / calendarDays : 0, sourceKind,
  } as const;
  const sourceHash = createHash("sha256").update(JSON.stringify([periodStart, periodEndExclusive, sourceKind, rows.map(r => [r.date, r.offerId, r.qtySold])])).digest("hex");
  const sufficient = data.closedDays >= minClosedDays && data.weekendDays >= minWeekendDays && data.weekdayDays >= minWeekdayDays;
  return sufficient
    ? { status: "CURRENT", data, sourceHash, issues: [] }
    : { status: "INSUFFICIENT_DATA", data, sourceHash, issues: [{ code: "INSUFFICIENT_COVERAGE",
      message: `Need ${minClosedDays} closed days (${minWeekendDays} weekend, ${minWeekdayDays} weekday); got ${data.closedDays} (${data.weekendDays}, ${data.weekdayDays}).` }] };
}

/** Maps a demand result to an upsertInsight input; insufficient coverage stores value null, never a pattern. */
export function demandInsightInput(result: Exclude<DemandResult, Invalid>, meta: { subjectRef: TypedRef; sourceRefs: TypedRef[]; asOf: string; metricVersion?: string }): InsightInput {
  return {
    kind: "WEEKDAY_WEEKEND_DEMAND", subjectRef: meta.subjectRef, periodStart: result.data.periodStart, periodEndExclusive: result.data.periodEndExclusive,
    asOf: meta.asOf, metricVersion: meta.metricVersion ?? "v1", method: "closed_day_mean_diff", value: result.status === "CURRENT" ? result.data : null,
    unit: "units_per_day", sampleCount: result.data.closedDays, coverage: result.data.coverage, sourceKind: result.data.sourceKind,
    sourceRefs: meta.sourceRefs, sourceHash: result.sourceHash,
  };
}

export type PromoEvaluationInput = Omit<PromoOutcomeInput, "targetRevenueIdr" | "actualRevenueIdr" | "actualCogsIdr" | "actualGrossProfitIdr" | "achievementPct">;

/** Derives every money field with evaluateCampaign before the store re-validates it. */
export function recordPromoOutcome(store: MemoryStore, scope: TrustedScope, input: PromoEvaluationInput, readFixture?: () => unknown) {
  let evaluation;
  try {
    evaluation = evaluateCampaign(input.targetQty, input.actualUnitsSold, input.priceIdr, input.hppIdr);
  } catch (error) {
    return { status: "invalid_input" as const, issues: [{ code: "INVALID_CAMPAIGN_EVALUATION", message: (error as Error).message }] };
  }
  const { targetRevenueIdr, actualRevenueIdr, actualCogsIdr, actualGrossProfitIdr, achievementPct } = evaluation;
  return store.recordPromoOutcome(scope, { ...input, targetRevenueIdr, actualRevenueIdr, actualCogsIdr, actualGrossProfitIdr, achievementPct }, { readFixture });
}

export type ClosedLoopPromoContext = {
  offerId: string;
  offerName: string;
  currentFacts: {
    sourceHash: string;
    referencePriceIdr: number | null;
    hppIdr: number | null;
    policy: { marginThresholdPct: number; spendingLimitIdr: number | null } | null;
    components: Array<{ itemId: string; name: string | null; qty: number | null; unit: string | null; inputQty: number; inputUnit: string | null; stock?: number | null }>;
  };
  priorOutcomes: PromoOutcomeSummary[];
  relevantInsights: BusinessInsight[];
  issues: ServiceIssue[];
  advisoryOnly: true;
};

const COST_ROLES = ["HQ", "FINANCE"];
const STOCK_POLICY_ROLES = ["HQ", "FINANCE", "OPS"];

/** AT-24: prior outcomes for one offer plus fresh canonical cost/stock/policy; history never replaces current facts. */
export function buildClosedLoopPromoContext(store: MemoryStore, scope: ActorScope, readFixture: () => unknown, offerId: string): ServiceEnvelope<ClosedLoopPromoContext> {
  if (scope.agentRole === "STAFF" || scope.actorRole !== "OWNER") return { status: "forbidden", issues: [{ code: "FORBIDDEN_PROMO_CONTEXT" }] };
  let fx;
  try {
    fx = parseScopedFixture(readFixture(), scope);
  } catch (error) {
    return error instanceof z.ZodError
      ? { status: "invalid_input", issues: [{ code: "INVALID_FIXTURE" }] }
      : { status: "forbidden", issues: [{ code: "SCOPE_DENIED", message: (error as Error).message }] };
  }
  const offer = fx.workspace.offers.find(entry => entry.id === offerId);
  if (!offer) return { status: "not_found", issues: [{ code: "OFFER_NOT_FOUND", message: offerId }] };

  const issues: ServiceIssue[] = [];
  const seesCost = COST_ROLES.includes(scope.agentRole);
  const seesStockPolicy = STOCK_POLICY_ROLES.includes(scope.agentRole);
  const hpp = seesCost ? calculateOfferHpp(offer, fx.workspace.items) : null;
  if (hpp && !hpp.ok) issues.push(...hpp.issues.map(issue => ({ code: `HPP_${issue.reason}`, field: issue.itemId })));
  const components = offer.components.map(comp => {
    const item = fx.workspace.items.find(entry => entry.id === comp.itemId);
    const norm = item ? normalizeQty(comp.qty, comp.unit ?? item.baseUnit, item.baseUnit) : null;
    if (!item) issues.push({ code: "UNKNOWN_ITEM", field: comp.itemId });
    else if (!norm?.ok) issues.push({ code: "INCOMPATIBLE_UNIT", field: comp.itemId });
    return {
      itemId: comp.itemId, name: item?.name ?? null,
      qty: norm?.ok ? norm.qty : null, unit: norm?.ok ? norm.baseUnit : null,
      inputQty: comp.qty, inputUnit: comp.unit ?? item?.baseUnit ?? null,
      ...(seesStockPolicy ? { stock: item?.stock ?? null } : {}),
    };
  });

  const outcomes = store.listPromoOutcomeSummaries(scope, { offerId, limit: 5 });
  if (outcomes.status !== "ok") return { status: outcomes.status, issues: outcomes.issues };
  const canReadInsights = ["HQ", "FINANCE", "OPS"].includes(scope.agentRole);
  // The demand pattern is stored for the whole outlet, not per menu.
  const insightSubjects: TypedRef[] = [{ entityType: "offer", id: offerId, sourceKind: "synthetic" }, { entityType: "workspace", id: fx.workspace.id, sourceKind: "synthetic" }];
  const insights = canReadInsights ? store.listRelevantInsights(scope, { subjectRefs: insightSubjects, limit: 5 }) : { status: "ok" as const, data: [] };
  if (insights.status !== "ok") return { status: insights.status, issues: insights.issues };

  return {
    status: "ok",
    data: {
      offerId, offerName: offer.name,
      currentFacts: {
        sourceHash: fx.sourceHash,
        referencePriceIdr: fx.referencePricesIdr?.[offerId] ?? null,
        hppIdr: hpp?.ok ? hpp.hppIdr : null,
        policy: seesStockPolicy ? { ...fx.workspace.policy } : null,
        components,
      },
      priorOutcomes: outcomes.data ?? [],
      relevantInsights: insights.data ?? [],
      issues,
      advisoryOnly: true,
    },
    sourceRefs: [{ entityType: "offer", id: offerId, sourceKind: "synthetic", sourceHash: fx.sourceHash }],
  };
}
