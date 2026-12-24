import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import { businessEvents, jobs, outlets, stockEpisodes } from "@/db/schema";
import type { Database, Tx } from "@/db/types";
import type { StockOutlook } from "@/lib/analytics-view";
import { loadStockOutlook, RESTOCK_BUFFER_DAYS } from "./analytics";
import { enqueueJob, policyVersionRef } from "./job-store";
import { correctReports } from "./reports";

/** Proposed, needs Azfa: the need sent to Ops lasts this many days after the order arrives. */
const RESTOCK_COVER_DAYS = 7;

export type DispatchResult = { events: number; jobsCreated: number; failedOutlets: number };

type Outlet = typeof outlets.$inferSelect;

const isCritical = (row: StockOutlook) => row.status === "LOW" || row.status === "OUT";
const requiredQty = (row: StockOutlook) =>
  Math.ceil((row.avgDailyUse ?? 0) * ((row.leadTimeDays ?? 0) + RESTOCK_BUFFER_DAYS + RESTOCK_COVER_DAYS));

/**
 * Opens an episode, with one job, when an item becomes low and closes it when the stock is healthy again.
 * While it is open, further sales of that item create no new job.
 */
async function checkStock(tx: Tx, outlet: Outlet, eventId: string, now: Date): Promise<number> {
  const outlook = await loadStockOutlook(tx, outlet.id, outlet.timezone, now);
  const open = await tx
    .select({ episode: stockEpisodes, job: { state: jobs.state, errorCode: jobs.errorCode } })
    .from(stockEpisodes)
    .innerJoin(jobs, eq(jobs.id, stockEpisodes.jobId))
    .where(and(eq(stockEpisodes.outletId, outlet.id), eq(stockEpisodes.status, "OPEN")));
  const policyVersion = policyVersionRef(outlet.policyVersion);
  let created = 0;

  for (const item of outlook) {
    const current = open.find((o) => o.episode.inventoryItemId === item.itemId);
    if (current && item.status === "OK") {
      await tx.update(stockEpisodes).set({ status: "CLOSED", closedAt: now, closedByEventId: eventId }).where(eq(stockEpisodes.id, current.episode.id));
      continue;
    }
    const need = requiredQty(item);
    // Without recent use there is no quantity to ask Ops for; the dashboard still shows the item as out.
    if (!isCritical(item) || need <= 0) continue;
    // The runner refuses a job made under an older policy, so that episode gets a job under the current one.
    const isRefused = current?.job.state === "BLOCKED" && current.job.errorCode === "POLICY_CHANGED";
    if (current && !isRefused) continue;

    const episodeId = current?.episode.id ?? crypto.randomUUID();
    const queued = await enqueueJob(
      tx,
      {
        jobType: "STOCK_CRITICAL",
        workspaceId: outlet.workspaceId,
        outletId: outlet.id,
        dedupeKey: `STOCK_CRITICAL:${item.itemId}:${episodeId}:${policyVersion}`,
        policyVersion,
        // The finding is a calculation: it is kept even when no model can summarise it.
        payload: { itemId: item.itemId, requiredQty: need, persistDeterministicOnLlmFailure: true },
        allowedActions: ["persist_finding"],
      },
      now
    );
    if (queued.created) created++;
    if (current) {
      await tx.update(stockEpisodes).set({ jobId: queued.job.jobId }).where(eq(stockEpisodes.id, episodeId));
    } else {
      await tx.insert(stockEpisodes).values({
        id: episodeId,
        outletId: outlet.id,
        inventoryItemId: item.itemId,
        jobId: queued.job.jobId,
        availableBaseUnit: String(item.available ?? 0),
        requiredBaseUnit: String(need),
        openedAt: now,
        openedByEventId: eventId,
      });
    }
  }
  return created;
}

/** Events, episodes and jobs change together: after a crash the events are still pending and nothing is half done. */
async function dispatchOutlet(db: Database, outletId: string, now: Date): Promise<Omit<DispatchResult, "failedOutlets">> {
  return db.transaction(async (tx) => {
    // The lock every stock write takes: the stock read below is current, and two dispatchers take turns.
    const [outlet] = await tx.select().from(outlets).where(eq(outlets.id, outletId)).for("update");
    if (!outlet) return { events: 0, jobsCreated: 0 };
    const events = await tx
      .select({ id: businessEvents.id, type: businessEvents.type, entityId: businessEvents.entityId })
      .from(businessEvents)
      .where(and(eq(businessEvents.outletId, outletId), isNull(businessEvents.dispatchedAt)))
      .orderBy(asc(businessEvents.seq));
    if (events.length === 0) return { events: 0, jobsCreated: 0 };
    const voided = events.filter((e) => e.type === "SALE_VOIDED").map((e) => e.entityId);
    if (voided.length) await correctReports(tx, outlet, voided, now);
    // Every event type so far moves stock, and only the stock as it is now matters: one check covers them all.
    const jobsCreated = await checkStock(tx, outlet, events[events.length - 1].id, now);
    await tx
      .update(businessEvents)
      .set({ dispatchedAt: now })
      .where(inArray(businessEvents.id, events.map((e) => e.id)));
    return { events: events.length, jobsCreated };
  });
}

/** Turns committed business events into jobs. Safe to repeat and to run twice at once. A failing outlet does not stop the others. */
export async function dispatchEvents(db: Database, { outletId, now = new Date() }: { outletId?: string; now?: Date } = {}): Promise<DispatchResult> {
  const pending = await db
    .selectDistinct({ outletId: businessEvents.outletId })
    .from(businessEvents)
    .where(and(isNull(businessEvents.dispatchedAt), outletId ? eq(businessEvents.outletId, outletId) : undefined));
  const total: DispatchResult = { events: 0, jobsCreated: 0, failedOutlets: 0 };
  for (const target of pending) {
    try {
      const done = await dispatchOutlet(db, target.outletId, now);
      total.events += done.events;
      total.jobsCreated += done.jobsCreated;
    } catch (error) {
      total.failedOutlets++; // still pending, so the next run tries again
      console.error("Event dispatch failed for outlet", target.outletId, error);
    }
  }
  return total;
}

/** How many jobs are in each state, over all outlets. */
export async function queueCounts(db: Database): Promise<Record<string, number>> {
  const rows = await db.select({ state: jobs.state, n: count() }).from(jobs).groupBy(jobs.state);
  return Object.fromEntries(rows.map((r) => [r.state, r.n]));
}
