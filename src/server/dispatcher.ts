import { and, asc, count, eq, inArray, isNull, or } from "drizzle-orm";
import { businessEvents, jobs, outlets, staffTasks, stockEpisodes, stockMovements } from "@/db/schema";
import type { Database, Tx } from "@/db/types";
import type { StockOutlook } from "@/lib/analytics-view";
import { loadStockInputs, RESTOCK_BUFFER_DAYS, stockOutlook } from "./analytics";
import { enqueueJob, policyVersionRef } from "./job-store";
import { correctInsights } from "./memory";
import { correctReports } from "./reports";

/** Proposed, needs Azfa: the need sent to Ops lasts this many days after the order arrives. */
const RESTOCK_COVER_DAYS = 7;

export type DispatchResult = { events: number; jobsCreated: number; failedOutlets: number };

type Outlet = typeof outlets.$inferSelect;
type StockEvent = Pick<typeof businessEvents.$inferSelect, "id" | "type" | "entityId" | "occurredAt">;

const isCritical = (row: StockOutlook) => row.status === "LOW" || row.status === "OUT";
const requiredQty = (row: StockOutlook) =>
  row.leadTimeDays === null ? 0 : Math.ceil((row.avgDailyUse ?? 0) * (row.leadTimeDays + RESTOCK_BUFFER_DAYS + RESTOCK_COVER_DAYS));

/** The balance of each item after each of these events, oldest first. */
async function balancesAfter(tx: Tx, events: StockEvent[]) {
  const ids = events.map((e) => e.entityId);
  const moves = await tx
    .select()
    .from(stockMovements)
    .where(or(inArray(stockMovements.saleId, ids), inArray(stockMovements.operationId, ids)))
    .orderBy(asc(stockMovements.seq));
  const byItem = new Map<string, { event: StockEvent; balance: number }[]>();
  for (const move of moves) {
    // A sale and its void share the sale id, and only one of the two may still be pending.
    const event = events.find((e) => (move.saleId ? e.entityId === move.saleId && (e.type === "SALE_VOIDED") === (move.kind === "VOID") : e.entityId === move.operationId));
    if (event) byItem.set(move.inventoryItemId, [...(byItem.get(move.inventoryItemId) ?? []), { event, balance: Number(move.balanceAfter) }]);
  }
  return byItem;
}

/**
 * Opens an episode, with one job and one task for the staff to count the item, when an item becomes low and closes it when the stock is healthy again.
 * While it is open, further sales of that item create no new job. The events are read in the order they were
 * committed, so a recovery between two shortages counts even when one run has to catch up with all of it. A shortage
 * that began and ended before this run gets no job: there is nothing left to buy.
 *
 * An item whose stock was never recorded gets a task only, once: without a balance there is no shortage to report. No
 * item gets a task while another one about it is open, also when the owner wrote that one.
 */
async function checkStock(tx: Tx, outlet: Outlet, events: StockEvent[], now: Date): Promise<number> {
  const { items, quotes, usage } = await loadStockInputs(tx, outlet.id, outlet.timezone, now);
  const balances = await balancesAfter(tx, events);
  const latest = { event: events[events.length - 1], at: now };
  const open = await tx
    .select({ episode: stockEpisodes, job: { state: jobs.state, errorCode: jobs.errorCode } })
    .from(stockEpisodes)
    .innerJoin(jobs, eq(jobs.id, stockEpisodes.jobId))
    .where(and(eq(stockEpisodes.outletId, outlet.id), eq(stockEpisodes.status, "OPEN")));
  const policyVersion = policyVersionRef(outlet.policyVersion);
  const tasks = await tx
    .select({ itemId: staffTasks.inventoryItemId, status: staffTasks.status, createdBy: staffTasks.createdBy, episodeId: staffTasks.episodeId })
    .from(staffTasks)
    .where(eq(staffTasks.outletId, outlet.id));
  const addCheck = async (item: StockOutlook, episodeId: string | null) => {
    if (tasks.some((t) => t.itemId === item.itemId && t.status === "OPEN")) return;
    await tx.insert(staffTasks).values({ outletId: outlet.id, title: `Periksa stok ${item.name}`, inventoryItemId: item.itemId, episodeId, createdAt: now });
  };
  let created = 0;

  for (const item of stockOutlook(items, quotes, usage)) {
    const source = items.find((i) => i.id === item.itemId)!;
    const history = (balances.get(item.itemId) ?? []).map(({ event, balance }) => ({
      event,
      at: event.occurredAt,
      balance,
      isOk: stockOutlook([{ ...source, stock: balance }], quotes, usage)[0].status === "OK",
    }));
    // Once: after the count it is up to the owner to record it, and asking again after every sale would not help.
    if (item.status === "UNKNOWN" && !tasks.some((t) => t.itemId === item.itemId && !t.createdBy && !t.episodeId)) await addCheck(item, null);
    if (item.leadTimeDays === null) continue; // no active supplier: neither a shortage nor its end can be told
    let current = open.find((o) => o.episode.inventoryItemId === item.itemId);
    const recovery = history.find((h) => h.isOk) ?? (item.status === "OK" ? { ...latest, balance: item.available ?? 0 } : undefined);
    if (current && recovery) {
      const line = (usage.get(item.itemId) ?? 0) * (item.leadTimeDays + RESTOCK_BUFFER_DAYS);
      await tx
        .update(stockEpisodes)
        .set({
          status: "CLOSED",
          closedAt: recovery.at,
          closedByEventId: recovery.event.id,
          closedAvailableBaseUnit: String(recovery.balance),
          closedThresholdBaseUnit: String(Math.floor(line * 10_000) / 10_000), // down, so the balance never ends up under it
        })
        .where(eq(stockEpisodes.id, current.episode.id));
      current = undefined;
    }
    const need = requiredQty(item);
    // Without recent use there is no quantity to ask Ops for; the dashboard still shows the item as out.
    if (!isCritical(item) || need <= 0) continue;
    // The runner refuses a job made under an older policy, so that episode gets a job under the current one.
    const isRefused = current?.job.state === "BLOCKED" && current.job.errorCode === "POLICY_CHANGED";
    if (current && !isRefused) continue;

    const start = history[history.findLastIndex((h) => h.isOk) + 1] ?? latest; // the event that made it low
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
        openedAt: start.at,
        openedByEventId: start.event.id,
      });
      await addCheck(item, episodeId); // a calculation too, so it does not wait for the job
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
      .select({ id: businessEvents.id, type: businessEvents.type, entityId: businessEvents.entityId, occurredAt: businessEvents.occurredAt })
      .from(businessEvents)
      .where(and(eq(businessEvents.outletId, outletId), isNull(businessEvents.dispatchedAt)))
      .orderBy(asc(businessEvents.seq));
    if (events.length === 0) return { events: 0, jobsCreated: 0 };
    const voided = events.filter((e) => e.type === "SALE_VOIDED").map((e) => e.entityId);
    if (voided.length) {
      await correctReports(tx, outlet, voided, now);
      await correctInsights(tx, outlet, voided, now);
    }
    const jobsCreated = await checkStock(tx, outlet, events, now); // every event type so far moves stock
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
