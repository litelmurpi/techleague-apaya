import type { BaseUnit } from "./umkm-engine";

/** Shapes of GET /api/dashboard/analytics, shared by the server and the page. Dates are local YYYY-MM-DD. */
export type Period = { from: string; to: string; timezone: string };
export type SalesAmounts = { units: number; revenueIdr: number; cogsIdr: number; grossProfitIdr: number };
export type SalesTotals = SalesAmounts & { transactions: number; grossMarginPct: number | null };
/** One day or hour. `at` is "YYYY-MM-DD" or "YYYY-MM-DDTHH"; null = not on record or still to come, unlike zero. */
export type SalesPoint = { at: string; sales: SalesAmounts | null; previous: SalesAmounts | null };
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

export type RangeKey = "today" | "yesterday" | "7d" | "30d";
export const RANGES: { key: RangeKey; label: string }[] = [
  { key: "today", label: "Hari ini" },
  { key: "yesterday", label: "Kemarin" },
  { key: "7d", label: "7 hari" },
  { key: "30d", label: "30 hari" },
];

const DAY = 86_400_000;

/** Query dates for a preset, in WIB. */
export function rangeDates(key: RangeKey, now: number): { from: string; to: string } {
  const day = (back: number) => new Date(now + 7 * 3_600_000 - back * DAY).toISOString().slice(0, 10);
  return { today: { from: day(0), to: day(0) }, yesterday: { from: day(1), to: day(1) }, "7d": { from: day(6), to: day(0) }, "30d": { from: day(29), to: day(0) } }[key];
}

const dateFormat = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", ...options });
const DAY_MONTH = dateFormat({ day: "numeric", month: "short" });
const FULL = dateFormat({ weekday: "long", day: "numeric", month: "short" });
const WITH_YEAR = dateFormat({ day: "numeric", month: "short", year: "numeric" });

export const shortDate = (date: string) => DAY_MONTH.format(Date.parse(date));
export const longDate = (date: string) => FULL.format(Date.parse(date));
export const periodLabel = ({ from, to }: Pick<Period, "from" | "to">) =>
  from === to ? WITH_YEAR.format(Date.parse(to)) : `${shortDate(from)} – ${WITH_YEAR.format(Date.parse(to))}`;

export type Change = { direction: "up" | "down" | "flat"; text: string };

const decimal = (n: number) => n.toFixed(1).replace(".", ",");

/** Change against the previous period in percent, or in percentage points for a margin. null = nothing honest to compare with. */
export function changeOf(current: number | null, previous: number | null | undefined, unit: "%" | "poin" = "%"): Change | null {
  if (current === null || previous === null || previous === undefined || (unit === "%" && previous === 0)) return null;
  const diff = unit === "%" ? ((current - previous) / Math.abs(previous)) * 100 : current - previous;
  const text = `${decimal(Math.abs(diff))}${unit === "%" ? "%" : " poin"}`;
  return { direction: Math.abs(diff) < 0.05 ? "flat" : diff > 0 ? "up" : "down", text };
}

/** "Rp450 rb", "Rp1,01 jt" for axis ticks and comparisons. */
export function compactRupiah(amount: number): string {
  const short = (n: number, digits: number) => Number(n.toFixed(digits)).toString().replace(".", ",");
  if (amount >= 1_000_000) return `Rp${short(amount / 1_000_000, 2)} jt`;
  return amount >= 1000 ? `Rp${short(amount / 1000, 1)} rb` : `Rp${amount}`;
}

/** Zero to a clean number at or above `max`, in at most five steps of 1, 2 or 5 × 10ⁿ. */
export function axisTicks(max: number): number[] {
  if (max <= 0) return [0];
  const raw = max / 4;
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * base).find((s) => s >= raw)!;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}

/** The biggest `keep` products by revenue, the rest folded into one row, each with its share of the total. */
export function revenueShares(products: ProductSales[], keep: number): { name: string; revenueIdr: number; share: number }[] {
  const sorted = products.filter((p) => p.revenueIdr > 0).sort((a, b) => b.revenueIdr - a.revenueIdr);
  const total = sorted.reduce((s, p) => s + p.revenueIdr, 0);
  const rows = sorted.slice(0, keep).map(({ name, revenueIdr }) => ({ name, revenueIdr }));
  const rest = sorted.slice(keep);
  if (rest.length) rows.push({ name: rest.length === 1 ? rest[0].name : `${rest.length} menu lain`, revenueIdr: rest.reduce((s, p) => s + p.revenueIdr, 0) });
  return rows.map((r) => ({ ...r, share: r.revenueIdr / total }));
}

/** Hours worth drawing: from the first to the last one with a sale in either period. */
export function activeHours(series: SalesPoint[]): SalesPoint[] {
  const busy = series.flatMap((p, i) => ((p.sales?.units ?? 0) + (p.previous?.units ?? 0) > 0 ? [i] : []));
  return busy.length ? series.slice(Math.max(0, busy[0] - 1), busy[busy.length - 1] + 2) : [];
}
