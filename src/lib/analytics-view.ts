import type { BaseUnit } from "./umkm-engine";

/** Shapes of GET /api/dashboard/analytics, shared by the server and the page. Dates are local YYYY-MM-DD. */
export type Period = { from: string; to: string; timezone: string };
export type SalesAmounts = { units: number; revenueIdr: number; cogsIdr: number; grossProfitIdr: number };
export type SalesTotals = SalesAmounts & { transactions: number; grossMarginPct: number | null };
/** One day or hour. `at` is "YYYY-MM-DD" or "YYYY-MM-DDTHH"; null = not on record or still to come, unlike zero. */
export type PointAmounts = SalesAmounts & { transactions: number };
export type SalesPoint = { at: string; sales: PointAmounts | null; previous: PointAmounts | null };
export type ProductSales = SalesAmounts & { offerId: string | null; name: string };
export type StockOutlook = {
  itemId: string;
  name: string;
  unit: BaseUnit;
  available: number | null;
  status: "OUT" | "LOW" | "UNKNOWN" | "OK";
  avgDailyUse: number | null;
  daysLeft: number | null;
  /** Fastest supplier; null when no supplier offers the item. */
  leadTimeDays: number | null;
};
/** Closed days on record before a weekend can be compared with weekdays. */
export const MIN_PATTERN_DAYS = 28;
export type DemandPattern = {
  kind: "WEEKDAY_WEEKEND_DEMAND";
  weekendDays: number;
  weekdayDays: number;
  weekendUnits: number;
  weekdayUnits: number;
  weekendMeanUnits: number;
  weekdayMeanUnits: number;
  /** Weekend against weekday; null when nothing was sold on weekdays. */
  relativeLiftPct: number | null;
};
type EvidenceRef = { entityType: string; id: string; sourceKind: "actual" | "synthetic" };
/** What the outlet's own sales taught, calculated and stored with its evidence. */
export type Insight = {
  id: string;
  kind: "WEEKDAY_WEEKEND_DEMAND";
  subjectRef: EvidenceRef;
  period: { start: string; endExclusive: string; timezone: string };
  asOf: string;
  metricVersion: string;
  method: string;
  /** null when the status is INSUFFICIENT_DATA. */
  value: DemandPattern | null;
  sampleCount: number;
  coverage: number;
  sourceKind: "actual" | "synthetic";
  sourceRefs: EvidenceRef[];
  status: "CURRENT" | "INSUFFICIENT_DATA";
  revision: number;
  supersedesId: string | null;
};
export type SalesAnalytics = {
  asOf: string;
  today: string;
  actual: SalesTotals & { period: Period; observedDays: number; coverage: number; sourceKind: "actual" | "synthetic" | null };
  /** Same length, right before the period; null when it is not fully recorded. */
  previous: (SalesTotals & { period: Period }) | null;
  /** Per hour for a single day, otherwise per day. */
  granularity: "hour" | "day";
  series: SalesPoint[];
  products: ProductSales[];
  /** Most urgent first. */
  stock: StockOutlook[];
  /** As stored by the last closed day, whatever period the figures above cover. Empty until the first one. */
  insights: Insight[];
};

const dateFormat = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", ...options });
const DAY_MONTH = dateFormat({ day: "numeric", month: "short" });
const WITH_YEAR = dateFormat({ day: "numeric", month: "short", year: "numeric" });

const shortDate = (date: string) => DAY_MONTH.format(Date.parse(date));
export const periodLabel = ({ from, to }: Pick<Period, "from" | "to">) =>
  from === to ? WITH_YEAR.format(Date.parse(to)) : `${shortDate(from)} – ${WITH_YEAR.format(Date.parse(to))}`;

/** Hours worth drawing: from the first to the last one with a sale in either period. */
export function activeHours(series: SalesPoint[]): SalesPoint[] {
  const busy = series.flatMap((p, i) => ((p.sales?.units ?? 0) + (p.previous?.units ?? 0) > 0 ? [i] : []));
  return busy.length ? series.slice(Math.max(0, busy[0] - 1), busy[busy.length - 1] + 2) : [];
}
