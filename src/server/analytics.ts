import { and, eq, gte, inArray, lt, min, sql } from "drizzle-orm";
import { z } from "zod";
import { businessInsights, outlets, saleLines, sales, stockMovements } from "@/db/schema";
import type { Database, Executor } from "@/db/types";
import type { DemandPattern, Insight, ProductSales, SalesAnalytics, SalesPoint, SalesTotals, StockOutlook } from "@/lib/analytics-view";
import type { InventoryItem, SupplierQuote } from "@/lib/umkm-engine";
import { ApiError, forbidden } from "./errors";
import { addDays, daysBetween, localDate, localHour, startOf } from "./local-time";
import { loadOutletData } from "./outlet-data";
import type { ActorScope } from "./session";

const DAY = 86_400_000;
const DEFAULT_DAYS = 7;
const MAX_DAYS = 366;
/** Closed days used to estimate how fast an ingredient is used. */
const USAGE_DAYS = 7;
/** Agreed with Azfa (review of PR #9): warn this many days before the last moment an order from the fastest supplier arrives in time. */
export const RESTOCK_BUFFER_DAYS = 1;

const round1 = (n: number) => Math.round(n * 10) / 10;

const hoursOf = (date: string) => Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, "0")}`);

function resolvePeriod(input: { from?: string; to?: string }, today: string) {
  const fieldErrors: Record<string, string> = {};
  for (const key of ["from", "to"] as const) {
    if (input[key] !== undefined && !z.iso.date().safeParse(input[key]).success) fieldErrors[key] = "Pakai format YYYY-MM-DD.";
  }
  if (Object.keys(fieldErrors).length) throw new ApiError(400, "INVALID_INPUT", "Tanggal periode tidak valid.", { fieldErrors });
  // The future holds no sales: a period that runs past today is cut there, and the response names the dates it covers.
  const to = input.to === undefined || input.to > today ? today : input.to;
  const from = input.from ?? addDays(to, 1 - DEFAULT_DAYS);
  if (from > to) throw new ApiError(400, "INVALID_INPUT", "Tanggal awal harus sebelum tanggal akhir dan tidak di masa depan.", { fieldErrors: { from: "Terlalu akhir." } });
  const days = daysBetween(from, to) + 1;
  if (days > MAX_DAYS) throw new ApiError(400, "INVALID_INPUT", `Periode maksimal ${MAX_DAYS} hari.`, { fieldErrors: { from: `Maksimal ${MAX_DAYS} hari.` } });
  return { from, to, days };
}

/** Committed sales in [start, end), one row per local hour and product, from the price and HPP stored on each sale line. */
async function salesRows(ex: Executor, outletId: string, timezone: string, start: ReturnType<typeof sql>, end: ReturnType<typeof sql>) {
  const inPeriod = and(eq(sales.outletId, outletId), eq(sales.status, "COMMITTED"), gte(sales.createdAt, start), lt(sales.createdAt, end));
  const rows = await ex
    .select({
      hour: sql<string>`to_char(${sales.createdAt} at time zone ${timezone}, 'YYYY-MM-DD"T"HH24')`,
      offerId: saleLines.offerId,
      name: saleLines.offerName,
      units: sql`sum(${saleLines.qty})`.mapWith(Number),
      revenueIdr: sql`sum(${saleLines.lineTotalIdr})`.mapWith(Number),
      cogsIdr: sql`sum(${saleLines.unitHppIdr}::bigint * ${saleLines.qty})`.mapWith(Number),
      synthetic: sql<boolean>`bool_or(${sales.isSynthetic})`,
    })
    .from(saleLines)
    .innerJoin(sales, eq(sales.id, saleLines.saleId))
    .where(inPeriod)
    .groupBy(sql`1`, saleLines.offerId, saleLines.offerName)
    .orderBy(sql`1`, saleLines.offerName);
  const perHour = await ex
    .select({ hour: sql<string>`to_char(${sales.createdAt} at time zone ${timezone}, 'YYYY-MM-DD"T"HH24')`, transactions: sql`count(*)`.mapWith(Number) })
    .from(sales)
    .where(inPeriod)
    .groupBy(sql`1`);
  return { rows, perHour, transactions: countSales(perHour) };
}

const countSales = (hours: { transactions: number }[]) => hours.reduce((sum, h) => sum + h.transactions, 0);

type Amounts = Pick<SalesTotals, "units" | "revenueIdr" | "cogsIdr">;

function addUp(rows: Amounts[]) {
  const sum = { units: 0, revenueIdr: 0, cogsIdr: 0 };
  for (const r of rows) {
    sum.units += r.units;
    sum.revenueIdr += r.revenueIdr;
    sum.cogsIdr += r.cogsIdr;
  }
  return { ...sum, grossProfitIdr: sum.revenueIdr - sum.cogsIdr };
}

function totalsOf(rows: Amounts[], transactions: number): SalesTotals {
  const sum = addUp(rows);
  return { ...sum, transactions, grossMarginPct: sum.revenueIdr ? Math.round((sum.grossProfitIdr / sum.revenueIdr) * 10_000) / 100 : null };
}

const groupBy = <T,>(rows: T[], key: (row: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
};

/**
 * How long each item lasts. `usage` is the average use per day, absent when there is no closed day to learn from;
 * then only "out" and "not recorded" can be told. LOW = gone before an order from the fastest active supplier could
 * arrive, plus the buffer. Without one the lead time is unknown (null), and so is whether the stock is low.
 */
export function stockOutlook(items: InventoryItem[], quotes: SupplierQuote[], usage: Map<string, number>): StockOutlook[] {
  const rank = { OUT: 0, LOW: 1, UNKNOWN: 2, OK: 3 };
  return items
    .map((item): StockOutlook => {
      const fastest = quotes.filter((q) => q.itemId === item.id && q.isActive).sort((a, b) => a.leadTimeDays - b.leadTimeDays)[0];
      const perDay = usage.get(item.id) ?? 0;
      const daysLeft = item.stock !== null && perDay > 0 ? Math.max(0, item.stock) / perDay : null;
      const isLow = daysLeft !== null && !!fastest && daysLeft <= fastest.leadTimeDays + RESTOCK_BUFFER_DAYS; // before rounding
      return {
        itemId: item.id,
        name: item.name,
        unit: item.baseUnit,
        available: item.stock,
        status: item.stock === null ? "UNKNOWN" : item.stock <= 0 ? "OUT" : isLow ? "LOW" : "OK",
        avgDailyUse: perDay > 0 ? round1(perDay) : null,
        daysLeft: daysLeft === null ? null : round1(daysLeft),
        leadTimeDays: fastest?.leadTimeDays ?? null,
      };
    })
    .sort((a, b) => rank[a.status] - rank[b.status] || (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || a.name.localeCompare(b.name));
}

/** Local date of the first sale on record; null when nothing was ever sold. */
async function firstSaleDate(ex: Executor, outletId: string, timezone: string): Promise<string | null> {
  const [first] = await ex.select({ at: min(sales.createdAt) }).from(sales).where(eq(sales.outletId, outletId));
  return first.at ? localDate(first.at, timezone) : null;
}

/** What the stock rule reads: items, quotes and the average use of the last closed days. */
export async function loadStockInputs(ex: Executor, outletId: string, timezone: string, now: Date) {
  const today = localDate(now, timezone);
  const recordedFrom = await firstSaleDate(ex, outletId, timezone);
  const usageFrom = addDays(today, -USAGE_DAYS);
  const usageDays = recordedFrom === null ? 0 : daysBetween(recordedFrom > usageFrom ? recordedFrom : usageFrom, today);
  const used =
    usageDays > 0
      ? await ex
          .select({ itemId: stockMovements.inventoryItemId, qty: sql`-sum(${stockMovements.deltaBaseUnit})`.mapWith(Number) })
          .from(stockMovements)
          // By the day of the sale, not of the movement: a void takes its sale out of the day it was sold on.
          .innerJoin(sales, eq(sales.id, stockMovements.saleId))
          .where(
            and(
              eq(sales.outletId, outletId),
              inArray(stockMovements.kind, ["SALE", "VOID"]),
              gte(sales.createdAt, startOf(usageFrom, timezone)),
              lt(sales.createdAt, startOf(today, timezone))
            )
          )
          .groupBy(stockMovements.inventoryItemId)
      : [];
  const { items, quotes } = await loadOutletData(ex, outletId);
  return { items, quotes, usage: new Map(used.map((u) => [u.itemId, u.qty / usageDays])) };
}

/** What was sold on the local days `from` to `to`. A day counts as observed once the outlet has sales on record. */
export async function loadPeriodSales(ex: Executor, outletId: string, timezone: string, from: string, to: string) {
  const recordedFrom = await firstSaleDate(ex, outletId, timezone);
  const isRecorded = (date: string) => recordedFrom !== null && date >= recordedFrom;
  const { rows, perHour, transactions } = await salesRows(ex, outletId, timezone, startOf(from, timezone), startOf(addDays(to, 1), timezone));
  const dates = Array.from({ length: daysBetween(from, to) + 1 }, (_, i) => addDays(from, i));
  const observedDays = dates.filter(isRecorded).length;
  // A renamed product stays one row, under the name it was last sold with.
  const products: ProductSales[] = [...groupBy(rows, (r) => r.offerId ?? r.name).values()]
    .map((group) => ({ offerId: group[0].offerId, name: group[group.length - 1].name, ...addUp(group) }))
    .sort((a, b) => b.units - a.units || b.revenueIdr - a.revenueIdr || a.name.localeCompare(b.name));
  const actual: SalesAnalytics["actual"] = {
    ...totalsOf(rows, transactions),
    period: { from, to, timezone },
    observedDays,
    coverage: observedDays / dates.length,
    sourceKind: rows.length ? (rows.some((r) => r.synthetic) ? "synthetic" : "actual") : null,
  };
  return { rows, perHour, dates, isRecorded, actual, products };
}

/** The statuses of the one insight per subject that counts now; the others are history. */
export const ACTIVE_INSIGHT = ["CURRENT", "INSUFFICIENT_DATA"];

async function activeInsights(ex: Executor, outletId: string, timezone: string): Promise<Insight[]> {
  const rows = await ex
    .select()
    .from(businessInsights)
    .where(and(eq(businessInsights.outletId, outletId), inArray(businessInsights.status, ACTIVE_INSIGHT)));
  return rows.map((row) => {
    const value = row.valueJson as (Omit<DemandPattern, "kind" | "weekendMeanUnits" | "weekdayMeanUnits"> & { weekendMean: number; weekdayMean: number }) | null;
    const sourceKind = row.sourceKind as Insight["sourceKind"];
    return {
      id: row.id,
      kind: "WEEKDAY_WEEKEND_DEMAND",
      subjectRef: { entityType: row.subjectType, id: row.subjectId, sourceKind },
      period: { start: row.periodStart, endExclusive: row.periodEndExclusive, timezone },
      asOf: row.asOf.toISOString(),
      metricVersion: row.metricVersion,
      method: row.method,
      value: value && {
        kind: "WEEKDAY_WEEKEND_DEMAND",
        weekendDays: value.weekendDays,
        weekdayDays: value.weekdayDays,
        weekendUnits: value.weekendUnits,
        weekdayUnits: value.weekdayUnits,
        weekendMeanUnits: value.weekendMean,
        weekdayMeanUnits: value.weekdayMean,
        relativeLiftPct: value.relativeLiftPct,
      },
      sampleCount: row.sampleCount,
      coverage: row.coverage,
      sourceKind,
      sourceRefs: row.sourceRefs as Insight["sourceRefs"],
      status: row.status as Insight["status"],
      revision: row.revision,
      supersedesId: row.supersedesId,
    };
  });
}

/** OWNER only: revenue, HPP and gross profit from committed POS sales, plus how long the stock lasts. */
export async function getSalesAnalytics(db: Database, actor: ActorScope, input: { from?: string; to?: string } = {}, now = new Date()): Promise<SalesAnalytics> {
  if (actor.role !== "OWNER") throw forbidden();
  // One snapshot for all queries, so a sale committed halfway cannot make the figures disagree.
  return db.transaction(
    async (tx) => {
      const [{ timezone }] = await tx.select({ timezone: outlets.timezone }).from(outlets).where(eq(outlets.id, actor.outletId));
      const today = localDate(now, timezone);
      const { from, to, days } = resolvePeriod(input, today);
      const { rows, perHour, dates, isRecorded, actual, products } = await loadPeriodSales(tx, actor.outletId, timezone, from, to);

      // An unfinished day is compared with the same hours, never with a full day.
      const previousFrom = addDays(from, -days);
      const cutoff = new Date(now.getTime() - days * DAY);
      let past: Awaited<ReturnType<typeof salesRows>> | null = null;
      let previous: SalesAnalytics["previous"] = null;
      if (isRecorded(previousFrom)) {
        const p = await salesRows(tx, actor.outletId, timezone, startOf(previousFrom, timezone), to === today ? sql`${cutoff.toISOString()}::timestamptz` : startOf(from, timezone));
        past = p;
        previous = { period: { from: previousFrom, to: addDays(to, -days), timezone }, ...totalsOf(p.rows, p.transactions) };
      }

      // One day is shown per hour, anything longer per day. Unknown and still to come are null; a quiet hour or day is zero.
      const granularity = days === 1 ? "hour" : "day";
      const slots = granularity === "hour" ? hoursOf(from) : dates;
      const previousSlots = granularity === "hour" ? hoursOf(previousFrom) : dates.map((d) => addDays(d, -days));
      const size = slots[0].length;
      const slotOf = (r: { hour: string }) => r.hour.slice(0, size);
      const pointsOf = (source: Pick<Awaited<ReturnType<typeof salesRows>>, "rows" | "perHour">) => {
        const amounts = groupBy(source.rows, slotOf);
        const counts = groupBy(source.perHour, slotOf);
        return (slot: string) => ({ ...addUp(amounts.get(slot) ?? []), transactions: countSales(counts.get(slot) ?? []) });
      };
      const point = pointsOf({ rows, perHour });
      const pastPoint = past && pointsOf(past);
      const [nowSlot, cutoffSlot] = [now, cutoff].map((at) => localHour(at, timezone).slice(0, size));
      const series: SalesPoint[] = slots.map((at, i) => ({
        at,
        sales: isRecorded(at.slice(0, 10)) && at <= nowSlot ? point(at) : null,
        previous: pastPoint && (to !== today || previousSlots[i] <= cutoffSlot) ? pastPoint(previousSlots[i]) : null,
      }));

      const stock = await loadStockInputs(tx, actor.outletId, timezone, now);
      return {
        asOf: now.toISOString(),
        today,
        actual,
        previous,
        granularity,
        series,
        products,
        stock: stockOutlook(stock.items, stock.quotes, stock.usage),
        insights: await activeInsights(tx, actor.outletId, timezone),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}
