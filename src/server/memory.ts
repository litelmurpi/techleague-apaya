import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { businessInsights, campaignEvaluations, catalogOffers, chatConversations, chatMessages, inventoryItems, outlets, promoPlans, sales, stockEpisodes, workspaces } from "@/db/schema";
import type { Executor, Tx } from "@/db/types";
import { computeWeekdayWeekendDemand, demandInsightInput } from "@/lib/ai/learning";
import { createMemoryStore, createTrustedScope, type BusinessInsight, type InsightInput, type MemoryStore, type PromoOutcomeRecord, type StockShortageEpisode, type ThreadEntry, type TypedRef } from "@/lib/ai/memory";
import { MIN_PATTERN_DAYS } from "@/lib/analytics-view";
import type { BaseUnit } from "@/lib/umkm-engine";
import { ACTIVE_INSIGHT, loadPeriodSales } from "./analytics";
import { toEvaluationView } from "./evaluations";
import { addDays, localDate, startOf } from "./local-time";
import { loadOutletData } from "./outlet-data";
import type { ActorScope } from "./session";

// The database behind the memory of the agents. The rules (who reads what, identity, revisions) stay in src/lib/ai/memory.ts:
// a store is filled from the tables, and what a calculation changed in it is written back in the transaction of its cause.

type Outlet = typeof outlets.$inferSelect;
type InsightRow = typeof businessInsights.$inferSelect;

/** Proposed, needs Azfa: the pattern is read from at most the last eight weeks, so an old season does not hide a new one. */
export const DEMAND_DAYS = 56;
/** shortcut: the newest rows of each kind; the store itself answers with at most 20. */
const MAX_ROWS = 100;

const toInsight = (row: InsightRow, workspaceId: string) =>
  ({
    id: row.id,
    workspaceId,
    outletId: row.outletId,
    kind: row.kind,
    subjectRef: { entityType: row.subjectType, id: row.subjectId, sourceKind: row.sourceKind },
    periodStart: row.periodStart,
    periodEndExclusive: row.periodEndExclusive,
    asOf: row.asOf.toISOString(),
    metricVersion: row.metricVersion,
    method: row.method,
    value: row.valueJson,
    unit: row.unit,
    sampleCount: row.sampleCount,
    coverage: row.coverage,
    sourceKind: row.sourceKind,
    sourceRefs: row.sourceRefs,
    sourceHash: row.sourceHash,
    status: row.status,
    revision: row.revision,
    producerRunId: row.producerRunId,
    createdAt: row.createdAt.toISOString(),
    ...(row.supersedesId ? { supersedesId: row.supersedesId } : {}),
    ...(row.staleBy ? { staleBy: row.staleBy } : {}),
  }) as BusinessInsight;

const snapshotOf = (parts: { insights?: BusinessInsight[]; promoOutcomes?: PromoOutcomeRecord[]; episodes?: StockShortageEpisode[]; threads?: ThreadEntry[] }) =>
  createMemoryStore({ version: 2, insights: [], promoOutcomes: [], episodes: [], stockEvents: [], threads: [], ...parts });

// ---------------------------------------------------------------------------
// Demand pattern (AT-23)
// ---------------------------------------------------------------------------

const activeDemand = (tx: Tx, outletId: string) =>
  tx
    .select()
    .from(businessInsights)
    .where(and(eq(businessInsights.outletId, outletId), eq(businessInsights.kind, "WEEKDAY_WEEKEND_DEMAND"), inArray(businessInsights.status, ACTIVE_INSIGHT)));

/** One active row per subject: a later period or other figures take its place. The same figures change nothing. */
async function saveInsight(tx: Tx, outlet: Outlet, input: InsightInput, active: InsightRow | undefined, run: { id: string; staleBy?: TypedRef; now: Date }): Promise<boolean> {
  if (active && active.periodEndExclusive > input.periodEndExclusive) return false; // a late run never brings an older period back
  const chain = await tx
    .select()
    .from(businessInsights)
    .where(
      and(
        eq(businessInsights.outletId, outlet.id),
        eq(businessInsights.kind, input.kind),
        eq(businessInsights.subjectType, input.subjectRef.entityType),
        eq(businessInsights.subjectId, input.subjectRef.id),
        eq(businessInsights.metricVersion, input.metricVersion),
        eq(businessInsights.periodStart, input.periodStart),
        eq(businessInsights.periodEndExclusive, input.periodEndExclusive)
      )
    );
  const store = snapshotOf({ insights: chain.map((row) => toInsight(row, outlet.workspaceId)) });
  const saved = store.upsertInsight(createTrustedScope({ workspaceId: outlet.workspaceId, outletId: outlet.id, agentRole: "FINANCE", jobId: run.id }), input);
  if (!saved.data) throw new Error(`Insight refused: ${JSON.stringify(saved.issues)}`);
  const { insight, idempotentReplay } = saved.data;
  if (idempotentReplay || saved.status === "stale" || saved.status === "conflict") return false;
  if (active) await tx.update(businessInsights).set({ status: "SUPERSEDED", staleBy: run.staleBy ?? null }).where(eq(businessInsights.id, active.id));
  await tx.insert(businessInsights).values({
    id: insight.id,
    outletId: outlet.id,
    kind: insight.kind,
    subjectType: insight.subjectRef.entityType,
    subjectId: insight.subjectRef.id,
    periodStart: insight.periodStart,
    periodEndExclusive: insight.periodEndExclusive,
    metricVersion: insight.metricVersion,
    revision: insight.revision,
    status: insight.status,
    method: insight.method,
    valueJson: insight.value,
    unit: insight.unit,
    sampleCount: insight.sampleCount,
    coverage: insight.coverage,
    sourceKind: insight.sourceKind,
    sourceRefs: insight.sourceRefs,
    sourceHash: insight.sourceHash,
    asOf: run.now,
    supersedesId: active?.id ?? null,
    producerRunId: run.id,
    createdAt: run.now,
  });
  return true;
}

/** Local days on which the till was used. A sale that was voided later counts too: the day was recorded, its sales are zero. */
export async function recordedDays(tx: Executor, outlet: Pick<Outlet, "id" | "timezone">, from: string): Promise<Set<string>> {
  const rows = await tx
    .selectDistinct({ date: sql<string>`to_char(${sales.createdAt} at time zone ${outlet.timezone}, 'YYYY-MM-DD')` })
    .from(sales)
    .where(and(eq(sales.outletId, outlet.id), gte(sales.createdAt, startOf(from, outlet.timezone))));
  return new Set(rows.map((r) => r.date));
}

/**
 * Compares weekends with weekdays over the closed days up to `closedThrough`. Only days with a recorded sale count (rule
 * of Azfa, PR #9): without one nobody knows whether the day was quiet, the shop was closed or the till was not used, so
 * the day is missing and lowers the coverage, never the average. The caller holds the outlet lock.
 */
export async function refreshDemandInsight(tx: Tx, outlet: Outlet, closedThrough: string, run: { id: string; staleBy?: TypedRef; now: Date }): Promise<boolean> {
  const from = addDays(closedThrough, 1 - DEMAND_DAYS);
  const { rows, dates, actual } = await loadPeriodSales(tx, outlet.id, outlet.timezone, from, closedThrough);
  const recorded = await recordedDays(tx, outlet, from);
  const days = dates.filter((date) => recorded.has(date));
  if (days.length === 0) return false;
  const units = new Map<string, number>();
  for (const row of rows) units.set(row.hour.slice(0, 10), (units.get(row.hour.slice(0, 10)) ?? 0) + row.units);
  const sourceKind = actual.sourceKind ?? "actual";
  const demand = computeWeekdayWeekendDemand(
    days.map((date) => ({ date, offerId: "all", qtySold: units.get(date) ?? 0, source: sourceKind })),
    { closedThroughDate: closedThrough, periodStart: days[0], minClosedDays: MIN_PATTERN_DAYS, completeDailyAggregate: true }
  );
  if (demand.status === "invalid_input") throw new Error(`Demand pattern refused: ${JSON.stringify(demand.issues)}`);
  const input = demandInsightInput(demand, {
    subjectRef: { entityType: "workspace", id: outlet.workspaceId, sourceKind },
    sourceRefs: [{ entityType: "sales_history", id: outlet.workspaceId, sourceKind }],
    asOf: run.now.toISOString(),
  });
  const [active] = await activeDemand(tx, outlet.id);
  return saveInsight(tx, outlet, input, active, run);
}

/** A void in the period of the current pattern makes it wrong: it is calculated once more, and the old row names the void. */
export async function correctInsights(tx: Tx, outlet: Outlet, voidedSaleIds: string[], now: Date): Promise<void> {
  const [active] = await activeDemand(tx, outlet.id);
  if (!active) return;
  const voided = await tx.select({ id: sales.id, at: sales.createdAt }).from(sales).where(inArray(sales.id, voidedSaleIds));
  const cause = voided.find((s) => {
    const date = localDate(s.at, outlet.timezone);
    return date >= active.periodStart && date < active.periodEndExclusive;
  });
  if (!cause) return;
  await refreshDemandInsight(tx, outlet, addDays(active.periodEndExclusive, -1), {
    id: `SALE_VOIDED:${cause.id}`,
    staleBy: { entityType: "pos_correction", id: cause.id, sourceKind: active.sourceKind as "actual" | "synthetic" },
    now,
  });
}

// ---------------------------------------------------------------------------
// Reading (AT-22, AT-24)
// ---------------------------------------------------------------------------

/** The newest evaluation of each plan version. `campaign_evaluations` stays the only place an outcome is stored. */
async function promoOutcomes(ex: Executor, outletId: string, workspaceId: string): Promise<PromoOutcomeRecord[]> {
  const rows = await ex
    .select({ evaluation: campaignEvaluations, plan: promoPlans })
    .from(campaignEvaluations)
    .innerJoin(promoPlans, eq(promoPlans.id, campaignEvaluations.promoPlanId))
    .where(eq(promoPlans.outletId, outletId))
    .orderBy(desc(campaignEvaluations.createdAt))
    .limit(MAX_ROWS);
  const seen = new Set<string>();
  return rows.flatMap(({ evaluation, plan }) => {
    if (!plan.offerId || seen.has(plan.id)) return [];
    seen.add(plan.id);
    const view = toEvaluationView(plan, evaluation);
    const sourceKind = evaluation.isSynthetic ? "synthetic" : "actual";
    const at = evaluation.createdAt.toISOString();
    return {
      id: evaluation.id,
      workspaceId,
      outletId,
      offerId: plan.offerId,
      planId: plan.id,
      planVersion: evaluation.planVersion,
      targetQty: view.targetQty,
      actualUnitsSold: view.actualUnitsSold,
      priceIdr: view.priceIdr,
      hppIdr: view.hppIdr,
      targetRevenueIdr: view.targetRevenueIdr,
      actualRevenueIdr: view.actualRevenueIdr,
      actualCogsIdr: view.actualCogsIdr,
      actualGrossProfitIdr: view.actualGrossProfitIdr,
      achievementPct: view.achievementPct,
      posUnits: view.posUnits,
      posCogsIdr: view.posCogsIdr,
      asOf: at,
      sourceKind,
      sourceRefs: [
        { entityType: "campaign_evaluation", id: evaluation.id, sourceKind },
        { entityType: "promo_plan", id: plan.id, version: evaluation.planVersion, sourceKind },
      ],
      ...(plan.status === "EXECUTED" ? { ownerDecision: "APPROVED" as const } : {}), // READY had nothing to approve
      payloadHash: evaluation.id,
      producerRunId: evaluation.id,
      createdAt: at,
    };
  });
}

async function shortageEpisodes(ex: Executor, outletId: string, workspaceId: string, sourceKind: "actual" | "synthetic"): Promise<StockShortageEpisode[]> {
  const rows = await ex
    .select({ row: stockEpisodes, unit: inventoryItems.baseUnit })
    .from(stockEpisodes)
    .innerJoin(inventoryItems, eq(inventoryItems.id, stockEpisodes.inventoryItemId))
    .where(eq(stockEpisodes.outletId, outletId))
    .orderBy(desc(stockEpisodes.openedAt))
    .limit(MAX_ROWS);
  return rows.flatMap(({ row, unit }) => {
    // Closed before these two figures were kept: without them the end cannot be shown.
    if (row.closedAt && (row.closedAvailableBaseUnit === null || row.closedThresholdBaseUnit === null)) return [];
    const eventIds = [row.openedByEventId ?? row.id, ...(row.closedByEventId && row.closedByEventId !== row.openedByEventId ? [row.closedByEventId] : [])];
    return {
      id: row.id,
      workspaceId,
      outletId,
      itemId: row.inventoryItemId,
      episodeId: row.id,
      status: row.closedAt ? "CLOSED" : "OPEN",
      unit: unit as BaseUnit,
      threshold: Number(row.requiredBaseUnit),
      availableAtOpen: Number(row.availableBaseUnit),
      openedAt: row.openedAt.toISOString(),
      ...(row.closedAt ? { closedAt: row.closedAt.toISOString(), availableAtClose: Number(row.closedAvailableBaseUnit), thresholdAtClose: Number(row.closedThresholdBaseUnit) } : {}),
      eventIds,
      sourceKind,
      sourceRefs: eventIds.map((id) => ({ entityType: "stock_event", id, sourceKind })),
      updatedAt: (row.closedAt ?? row.openedAt).toISOString(),
    };
  });
}

type ThreadActor = Omit<ActorScope, "isDemo">;

/** One conversation, and only for the user who had it. */
async function threadEntries(ex: Executor, actor: ThreadActor, threadId: string): Promise<ThreadEntry[]> {
  const rows = await ex
    .select({ message: chatMessages, route: chatConversations.route })
    .from(chatMessages)
    .innerJoin(chatConversations, eq(chatConversations.id, chatMessages.conversationId))
    .where(and(eq(chatConversations.id, threadId), eq(chatConversations.outletId, actor.outletId), eq(chatConversations.userId, actor.userId)))
    .orderBy(desc(chatMessages.seq))
    .limit(MAX_ROWS);
  return rows.reverse().flatMap(({ message, route }) =>
    message.text
      ? {
          id: message.id,
          workspaceId: actor.workspaceId,
          outletId: actor.outletId,
          threadId,
          actorId: actor.userId,
          actorRole: actor.role,
          agentRole: route as ThreadEntry["agentRole"],
          content: message.text.slice(0, 4000),
          createdAt: message.createdAt.toISOString(),
        }
      : []
  );
}

/** Units sold per closed day and menu, for the sales summary and the forecast. A menu without a sale on a recorded day sold 0. */
async function salesHistory(ex: Executor, outletId: string, timezone: string, offerIds: string[], now: Date) {
  const yesterday = addDays(localDate(now, timezone), -1);
  const { rows, dates, isRecorded } = await loadPeriodSales(ex, outletId, timezone, addDays(yesterday, 1 - DEMAND_DAYS), yesterday);
  const days = new Map(dates.filter(isRecorded).flatMap((date) => offerIds.map((offerId) => [`${date}:${offerId}`, { date, offerId, qtySold: 0, revenueIdr: 0, cogsIdr: 0, source: "synthetic" as const }])));
  for (const r of rows) {
    const day = days.get(`${r.hour.slice(0, 10)}:${r.offerId}`);
    if (!day) return undefined; // a sale that fits no menu: no total is better than one that is too low
    day.qtySold += r.units;
    day.revenueIdr += r.revenueIdr;
    day.cogsIdr += r.cogsIdr;
  }
  return days.size ? [...days.values()] : undefined;
}

export type OutletMemory = { store: MemoryStore; readFixture: () => unknown };

/**
 * Everything the agents may know about one outlet, as it is committed now: the store for the past and `readFixture` for
 * the current cost, stock, quotes and policy, and in a demo the sales of the last closed days. Load it for each run or job, never keep it: the next one has to see newer
 * facts. What a caller writes into the store is not kept; insights, evaluations and stock episodes have their own writers.
 *
 * The scope comes from the session or from the lease of the job. `thread` adds one conversation of that user.
 * The current context reader accepts synthetic data only, so for a real outlet it answers INVALID_FIXTURE.
 */
export async function loadMemory(ex: Executor, scope: { workspaceId: string; outletId: string }, thread?: { actor: ThreadActor; threadId: string }, now = new Date()): Promise<OutletMemory | null> {
  const [found] = await ex
    .select({ isDemo: workspaces.isDemo, timezone: outlets.timezone })
    .from(outlets)
    .innerJoin(workspaces, eq(workspaces.id, outlets.workspaceId))
    .where(and(eq(outlets.id, scope.outletId), eq(outlets.workspaceId, scope.workspaceId)));
  if (!found) return null;
  const { outletId, workspaceId } = scope;
  const insights = await ex.select().from(businessInsights).where(eq(businessInsights.outletId, outletId)).orderBy(desc(businessInsights.createdAt)).limit(MAX_ROWS);
  const isOwnThread = thread && thread.actor.outletId === outletId && thread.actor.workspaceId === workspaceId;
  const store = snapshotOf({
    insights: insights.map((row) => toInsight(row, workspaceId)),
    promoOutcomes: await promoOutcomes(ex, outletId, workspaceId),
    episodes: await shortageEpisodes(ex, outletId, workspaceId, found.isDemo ? "synthetic" : "actual"),
    threads: isOwnThread ? await threadEntries(ex, thread.actor, thread.threadId) : [],
  });
  const { outletName, ...data } = await loadOutletData(ex, outletId);
  const prices = await ex.select({ id: catalogOffers.id, priceIdr: catalogOffers.priceIdr }).from(catalogOffers).where(eq(catalogOffers.outletId, outletId));
  const referencePricesIdr = Object.fromEntries(prices.flatMap((p) => (p.priceIdr ? [[p.id, p.priceIdr]] : [])));
  // The reader knows synthetic history only, so a real outlet gets none.
  const rows = found.isDemo ? await salesHistory(ex, outletId, found.timezone, data.offers.map((o) => o.id), now) : undefined;
  const fixture = { synthetic: found.isDemo, referencePricesIdr, ...(rows ? { history: { workspaceId, rows } } : {}), workspace: { ...data, id: workspaceId, name: outletName, outletName } };
  return { store, readFixture: () => fixture };
}
