import { isDeepStrictEqual } from "node:util";
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { automations, inventoryItems, jobArtifacts, outlets, reports, sales, stockEpisodes, workspaces } from "@/db/schema";
import type { Database, Executor, Tx } from "@/db/types";
import { REPORT_LABEL, reportPeriodLabel, type Automation, type Report, type ReportMetrics, type ReportType, type StockFinding } from "@/lib/reports-view";
import type { BaseUnit } from "@/lib/umkm-engine";
import { loadPeriodSales } from "./analytics";
import { writeAudit } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import { enqueueJob, policyVersionRef } from "./job-store";
import { addDays, daysBetween, instantOf, localDate } from "./local-time";
import { refreshDemandInsight } from "./memory";
import type { ActorScope } from "./session";
import { isUuid } from "./validate";

// Reports are calculated here, from committed sales. The AI job runner only adds a summary, so a report never waits for a model.

type Outlet = typeof outlets.$inferSelect;
type AutomationRow = typeof automations.$inferSelect;
type ReportRow = typeof reports.$inferSelect;

const TYPES: ReportType[] = ["DAILY_REPORT", "MONTHLY_REPORT"];
const DEFAULT_RUN_AT = "07:00";
/** After a long stop only the last slots are caught up. */
const MAX_CATCH_UP = 7;
const MAX_REPORTS = 60;

const monthStart = (date: string, months = 0) =>
  new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 + months, 1)).toISOString().slice(0, 10);

/** The last day or month that is closed on this local date. */
export function closedPeriodOn(jobType: ReportType, date: string): { start: string; end: string } {
  return jobType === "DAILY_REPORT" ? { start: addDays(date, -1), end: date } : { start: monthStart(date, -1), end: monthStart(date) };
}

/** The first moment after `after` at which the schedule runs: every day, or on the first day of the month. */
export function nextSlot(jobType: ReportType, runAt: string, timezone: string, after: Date): Date {
  const today = localDate(after, timezone);
  const [first, second] = jobType === "DAILY_REPORT" ? [today, addDays(today, 1)] : [monthStart(today), monthStart(today, 1)];
  const slot = instantOf(first, runAt, timezone);
  return slot > after ? slot : instantOf(second, runAt, timezone);
}

export async function lockedOutlet(tx: Tx, outletId: string): Promise<Outlet> {
  const [outlet] = await tx.select().from(outlets).where(eq(outlets.id, outletId)).for("update");
  if (!outlet) throw notFound("Outlet");
  return outlet;
}

/**
 * Stores the report of a closed period with the job for its summary. The same figures give the report that is already
 * there, however often this runs; other figures give the next revision. null = nothing was on record in that period.
 * The caller holds the outlet lock.
 */
async function saveReport(tx: Tx, outlet: Outlet, jobType: ReportType, period: { start: string; end: string }, trigger: Report["trigger"], now: Date) {
  const { actual, products } = await loadPeriodSales(tx, outlet.id, outlet.timezone, period.start, addDays(period.end, -1));
  if (actual.observedDays === 0) return null;
  const { units, revenueIdr, cogsIdr, grossProfitIdr, grossMarginPct, transactions, observedDays, sourceKind } = actual;
  const metrics: ReportMetrics = {
    units, revenueIdr, cogsIdr, grossProfitIdr, grossMarginPct, transactions, observedDays, sourceKind, products,
    days: daysBetween(period.start, period.end),
  };
  const [latest] = await tx
    .select()
    .from(reports)
    .where(and(eq(reports.outletId, outlet.id), eq(reports.jobType, jobType), eq(reports.periodStart, period.start)))
    .orderBy(desc(reports.revision))
    .limit(1);
  if (latest && isDeepStrictEqual(latest.metricsJson, metrics)) return { report: latest, created: false };

  const revision = (latest?.revision ?? 0) + 1;
  const { job } = await enqueueJob(
    tx,
    {
      jobType,
      workspaceId: outlet.workspaceId,
      outletId: outlet.id,
      dedupeKey: `${jobType}:${period.start}${revision > 1 ? `:r${revision}` : ""}`,
      policyVersion: policyVersionRef(outlet.policyVersion),
      payload: { periodStart: period.start, periodEndExclusive: period.end, revision },
      allowedActions: ["persist_report"],
    },
    now
  );
  const [report] = await tx
    .insert(reports)
    .values({
      outletId: outlet.id, jobType, periodStart: period.start, periodEndExclusive: period.end,
      revision, trigger, metricsJson: metrics, jobId: job.jobId, createdAt: now,
    })
    .returning();
  return { report, created: true };
}

/** Adds the two schedules to an outlet that has none yet. Existing ones are left alone. */
export async function ensureAutomations(ex: Executor, outletId: string, enabled: boolean, now: Date): Promise<void> {
  const [outlet] = await ex.select({ timezone: outlets.timezone }).from(outlets).where(eq(outlets.id, outletId));
  await ex
    .insert(automations)
    .values(TYPES.map((jobType) => ({ outletId, jobType, runAt: DEFAULT_RUN_AT, enabled, nextDueAt: nextSlot(jobType, DEFAULT_RUN_AT, outlet.timezone, now), updatedAt: now })))
    .onConflictDoNothing({ target: [automations.outletId, automations.jobType] });
}

/** Runs every slot of this outlet that has passed. Returns the number of new reports. The caller holds the outlet lock. */
async function runDue(tx: Tx, outlet: Outlet, now: Date): Promise<number> {
  const due = await tx
    .select()
    .from(automations)
    .where(and(eq(automations.outletId, outlet.id), eq(automations.enabled, true), lte(automations.nextDueAt, now)));
  let created = 0;
  for (const automation of due) {
    const jobType = automation.jobType as ReportType;
    const slots: Date[] = [];
    let next = automation.nextDueAt;
    for (; next <= now; next = nextSlot(jobType, automation.runAt, outlet.timezone, next)) slots.push(next);
    let saved: Awaited<ReturnType<typeof saveReport>> = null;
    for (const slot of slots.slice(-MAX_CATCH_UP)) {
      saved = await saveReport(tx, outlet, jobType, closedPeriodOn(jobType, localDate(slot, outlet.timezone)), "SCHEDULE", now);
      if (saved?.created) created++;
    }
    if (jobType === "DAILY_REPORT") {
      const day = closedPeriodOn(jobType, localDate(slots[slots.length - 1], outlet.timezone));
      await refreshDemandInsight(tx, outlet, day.start, { id: `DAILY_REPORT:${day.start}`, now });
    }
    await tx
      .update(automations)
      .set({ nextDueAt: next, lastRunAt: now, lastResult: saved ? "REPORTED" : "NO_DATA" })
      .where(eq(automations.id, automation.id));
  }
  return created;
}

/** A demo outlet has sales from before the visitor came, so the daily report of its last slot is written at once. */
export async function startDemoSchedules(db: Database, outletId: string, now = new Date()): Promise<void> {
  const isDaily = and(eq(automations.outletId, outletId), eq(automations.jobType, "DAILY_REPORT"));
  const [row] = await db.select({ runAt: automations.runAt, timezone: outlets.timezone }).from(automations).innerJoin(outlets, eq(outlets.id, automations.outletId)).where(isDaily);
  if (!row) return;
  const lastSlot = nextSlot("DAILY_REPORT", row.runAt, row.timezone, new Date(now.getTime() - 24 * 60 * 60 * 1000));
  await db.update(automations).set({ nextDueAt: lastSlot }).where(isDaily);
  await runSchedules(db, { outletId, now });
}

/** Writes the reports that are due. Safe to repeat and to run twice at once. A failing outlet does not stop the others. */
export async function runSchedules(db: Database, { outletId, now = new Date() }: { outletId?: string; now?: Date } = {}) {
  const due = await db
    .selectDistinct({ outletId: automations.outletId })
    .from(automations)
    .innerJoin(outlets, eq(outlets.id, automations.outletId))
    .innerJoin(workspaces, eq(workspaces.id, outlets.workspaceId))
    .where(
      and(
        eq(automations.enabled, true),
        lte(automations.nextDueAt, now),
        or(isNull(workspaces.expiresAt), gt(workspaces.expiresAt, now)), // nobody reads the reports of an expired demo
        outletId ? eq(automations.outletId, outletId) : undefined
      )
    );
  const total = { reportsCreated: 0, failedOutlets: 0 };
  for (const target of due) {
    try {
      total.reportsCreated += await db.transaction(async (tx) => runDue(tx, await lockedOutlet(tx, target.outletId), now));
    } catch (error) {
      total.failedOutlets++; // still due, so the next run tries again
      console.error("Report schedule failed for outlet", target.outletId, error);
    }
  }
  return total;
}

/** A sale voided after its day was reported changes that report: the ones that cover it get a new revision. */
export async function correctReports(tx: Tx, outlet: Outlet, voidedSaleIds: string[], now: Date): Promise<void> {
  const voided = await tx.select({ at: sales.createdAt }).from(sales).where(inArray(sales.id, voidedSaleIds));
  const dates = [...new Set(voided.map((s) => localDate(s.at, outlet.timezone)))];
  const periods = await tx
    .selectDistinct({ jobType: reports.jobType, start: reports.periodStart, end: reports.periodEndExclusive })
    .from(reports)
    .where(eq(reports.outletId, outlet.id));
  for (const { jobType, start, end } of periods) {
    if (dates.some((d) => d >= start && d < end)) await saveReport(tx, outlet, jobType as ReportType, { start, end }, "CORRECTION", now);
  }
}

// ---------------------------------------------------------------------------
// Owner
// ---------------------------------------------------------------------------

const toAutomation = (row: AutomationRow, timezone: string): Automation => ({
  id: row.id,
  jobType: row.jobType as ReportType,
  runAt: row.runAt,
  timezone,
  enabled: row.enabled,
  version: row.version,
  nextDueAt: row.enabled ? row.nextDueAt.toISOString() : null,
  lastRunAt: row.lastRunAt?.toISOString() ?? null,
  lastResult: row.lastResult as Automation["lastResult"],
});

/** The summary in what a job wrote, or null when no model wrote one. */
export function summaryOf(content: unknown): string | null {
  const summary = (content as { aiSummary?: unknown } | null)?.aiSummary;
  return typeof summary === "string" ? summary : null;
}

const toReport = (row: ReportRow, content: unknown = null): Report => {
  return {
    id: row.id,
    jobType: row.jobType as ReportType,
    period: { from: row.periodStart, to: addDays(row.periodEndExclusive, -1) },
    revision: row.revision,
    trigger: row.trigger as Report["trigger"],
    metrics: row.metricsJson as ReportMetrics,
    aiSummary: summaryOf(content),
    createdAt: row.createdAt.toISOString(),
  };
};

export async function requireOwner(db: Database, actor: ActorScope, action: string): Promise<void> {
  if (actor.role === "OWNER") return;
  await writeAudit(db, { actor, action: `${action}_DENIED`, entityType: "automation", entityId: actor.outletId, payload: { reason: "Hanya OWNER yang dapat mengatur otomasi." } });
  throw forbidden();
}

async function ownAutomation(tx: Tx, outlet: Outlet, id: string): Promise<AutomationRow> {
  const [row] = isUuid(id) ? await tx.select().from(automations).where(and(eq(automations.id, id), eq(automations.outletId, outlet.id))) : [];
  if (!row) throw notFound("Otomasi");
  return row;
}

/** OWNER only: the report schedules, and the items the stock watch found, open ones first. */
export async function listAutomations(db: Database, actor: ActorScope): Promise<{ items: Automation[]; stockFindings: StockFinding[] }> {
  if (actor.role !== "OWNER") throw forbidden();
  const rows = await db
    .select({ row: automations, timezone: outlets.timezone })
    .from(automations)
    .innerJoin(outlets, eq(outlets.id, automations.outletId))
    .where(eq(automations.outletId, actor.outletId))
    .orderBy(asc(automations.jobType));
  const findings = await db
    .select({ episode: stockEpisodes, name: inventoryItems.name, unit: inventoryItems.baseUnit })
    .from(stockEpisodes)
    .innerJoin(inventoryItems, eq(inventoryItems.id, stockEpisodes.inventoryItemId))
    .where(eq(stockEpisodes.outletId, actor.outletId))
    .orderBy(desc(stockEpisodes.status), desc(stockEpisodes.openedAt))
    .limit(10);
  return {
    items: rows.map((r) => toAutomation(r.row, r.timezone)),
    stockFindings: findings.map(({ episode, name, unit }) => ({
      id: episode.id,
      name,
      unit: unit as BaseUnit,
      available: Number(episode.availableBaseUnit),
      requiredQty: Number(episode.requiredBaseUnit),
      openedAt: episode.openedAt.toISOString(),
      closedAt: episode.closedAt?.toISOString() ?? null,
    })),
  };
}

/** OWNER only: switch a schedule on or off, or change its time. */
export async function updateAutomation(db: Database, actor: ActorScope, id: string, body: Record<string, unknown>, now = new Date()): Promise<Automation> {
  await requireOwner(db, actor, "AUTOMATION_UPDATE");
  const fieldErrors: Record<string, string> = {};
  if (!Number.isInteger(body.version)) fieldErrors.version = "Versi data wajib disertakan.";
  if (body.enabled !== undefined && typeof body.enabled !== "boolean") fieldErrors.enabled = "Pilihan harus ya atau tidak.";
  // The scheduler calls once a day, so another hour would be a promise nobody keeps. Custom schedules are P1-2.
  if (body.runAt !== undefined) fieldErrors.runAt = "Jam laporan tetap dan belum bisa diubah.";
  if (Object.keys(fieldErrors).length) throw new ApiError(400, "INVALID_INPUT", "Pengaturan otomasi tidak valid.", { fieldErrors });

  return db.transaction(async (tx) => {
    const outlet = await lockedOutlet(tx, actor.outletId);
    await runDue(tx, outlet, now); // a slot that has passed still runs as it was planned
    const row = await ownAutomation(tx, outlet, id);
    if (body.version !== row.version) {
      throw new ApiError(409, "VERSION_CONFLICT", "Otomasi ini sudah diubah dari tempat lain. Muat ulang lalu ulangi perubahanmu.", { currentVersion: row.version });
    }
    const enabled = (body.enabled as boolean | undefined) ?? row.enabled;
    if (enabled === row.enabled) return toAutomation(row, outlet.timezone);
    const jobType = row.jobType as ReportType;
    const [saved] = await tx
      .update(automations)
      .set({ enabled, nextDueAt: nextSlot(jobType, row.runAt, outlet.timezone, now), version: row.version + 1, updatedAt: now })
      .where(eq(automations.id, row.id))
      .returning();
    const changes = [enabled ? "diaktifkan" : "dijeda"];
    await writeAudit(tx, { actor, action: "AUTOMATION_UPDATED", entityType: "automation", entityId: row.id, payload: { name: REPORT_LABEL[jobType], changes } });
    return toAutomation(saved, outlet.timezone);
  });
}

/** OWNER only, "Jalankan sekarang": the report of the last closed period. PRD P1-2, so no route offers it until the team turns it on. */
export async function triggerAutomation(db: Database, actor: ActorScope, id: string, now = new Date()): Promise<{ report: Report; created: boolean }> {
  await requireOwner(db, actor, "AUTOMATION_RUN");
  return db.transaction(async (tx) => {
    const outlet = await lockedOutlet(tx, actor.outletId);
    const row = await ownAutomation(tx, outlet, id);
    const jobType = row.jobType as ReportType;
    const period = closedPeriodOn(jobType, localDate(now, outlet.timezone));
    const label = reportPeriodLabel(jobType, { from: period.start, to: addDays(period.end, -1) });
    const saved = await saveReport(tx, outlet, jobType, period, "MANUAL", now);
    if (!saved) throw new ApiError(422, "NO_SALES_ON_RECORD", `Belum ada penjualan yang tercatat pada ${label}, jadi laporannya belum bisa dibuat.`);
    await tx.update(automations).set({ lastRunAt: now, lastResult: "REPORTED" }).where(eq(automations.id, row.id));
    if (saved.created) {
      await writeAudit(tx, { actor, action: "REPORT_CREATED", entityType: "report", entityId: saved.report.id, payload: { name: `${REPORT_LABEL[jobType]} ${label}` } });
    }
    return { report: toReport(saved.report), created: saved.created };
  });
}

/**
 * OWNER only: the current revision of each report, newest period first. `published` puts the latest written first: a correction of an old
 * period is news, although its period is not.
 */
export async function listReports(db: Database, actor: ActorScope, limit = MAX_REPORTS, order: "period" | "published" = "period"): Promise<Report[]> {
  if (actor.role !== "OWNER") throw forbidden();
  const rows = await db
    .select({ report: reports, content: jobArtifacts.contentJson })
    .from(reports)
    // By job: a summary written for an earlier revision never appears under corrected figures.
    .leftJoin(jobArtifacts, eq(jobArtifacts.jobId, reports.jobId))
    .where(
      and(
        eq(reports.outletId, actor.outletId),
        sql`not exists (select 1 from ${reports} newer where newer.outlet_id = ${reports.outletId} and newer.job_type = ${reports.jobType} and newer.period_start = ${reports.periodStart} and newer.revision > ${reports.revision})`
      )
    )
    .orderBy(...(order === "published" ? [desc(reports.createdAt), desc(reports.id)] : [desc(reports.periodEndExclusive), asc(reports.jobType)]))
    .limit(Math.min(Math.max(Math.trunc(limit) || MAX_REPORTS, 1), MAX_REPORTS));
  return rows.map((r) => toReport(r.report, r.content));
}
