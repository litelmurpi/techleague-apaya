import { and, desc, eq, sql } from "drizzle-orm";
import { inventoryItems, jobArtifacts, jobs, memberships, stockEpisodes } from "@/db/schema";
import type { Database } from "@/db/types";
import type { InboxItem } from "@/lib/inbox-view";
import { REPORT_LABEL, reportPeriodLabel } from "@/lib/reports-view";
import { formatQty, formatRupiah, formatWib, type BaseUnit } from "@/lib/umkm-engine";
import { listDrafts } from "./approvals";
import { latestRuns } from "./custom-automations";
import { ApiError, forbidden } from "./errors";
import { listReports, summaryOf } from "./reports";
import type { ActorScope } from "./session";
import { listTasks } from "./tasks";

/** Per kind. Whatever waits for the owner is never cut off; older news is on its own page. */
const MAX_NEWS = 20;

const DRAFT_STATE: Record<string, string> = {
  PENDING: "menunggu persetujuan",
  BLOCKED: "terblokir, periksa alasannya",
  STALE: "datanya sudah berubah, hitung ulang dulu",
};

type Entry = Omit<InboxItem, "isNew">;

function requireOwner(actor: ActorScope): void {
  if (actor.role !== "OWNER") throw forbidden("Inbox berisi angka keuangan, jadi hanya untuk pemilik.");
}

async function stockEntries(db: Database, outletId: string): Promise<Entry[]> {
  const rows = await db
    .select({ episode: stockEpisodes, name: inventoryItems.name, unit: inventoryItems.baseUnit, foundAt: jobs.createdAt, content: jobArtifacts.contentJson })
    .from(stockEpisodes)
    .innerJoin(inventoryItems, eq(inventoryItems.id, stockEpisodes.inventoryItemId))
    .innerJoin(jobs, eq(jobs.id, stockEpisodes.jobId))
    .leftJoin(jobArtifacts, eq(jobArtifacts.jobId, stockEpisodes.jobId))
    .where(eq(stockEpisodes.outletId, outletId))
    .orderBy(desc(jobs.createdAt), desc(stockEpisodes.id));
  const entries = rows.map(({ episode, name, unit, foundAt, content }): Entry => {
    const left = Number(episode.availableBaseUnit);
    const qty = (value: string | number) => formatQty(Number(value), unit as BaseUnit);
    return {
      id: episode.id,
      kind: "STOCK",
      title: `${name} ${left > 0 ? "menipis" : "habis"}`,
      detail: episode.closedAt ? `Sudah aman lagi sejak ${formatWib(episode.closedAt.getTime())}` : `Tersisa ${qty(left)} dari kebutuhan ${qty(episode.requiredBaseUnit)}`,
      status: episode.closedAt ? "INFO" : "OPEN",
      // When it was found, not when it began: a check that runs late must still show up as new.
      createdAt: foundAt.toISOString(),
      aiSummary: summaryOf(content),
      resultRefs: [{ entityType: "stock_episode", id: episode.id }],
    };
  });
  return [...entries.filter((e) => e.status === "OPEN"), ...entries.filter((e) => e.status === "INFO").slice(0, MAX_NEWS)];
}

async function draftEntries(db: Database, actor: ActorScope, now: Date): Promise<Entry[]> {
  return (await listDrafts(db, actor, {}, now)).filter((d) => d.status in DRAFT_STATE).map((d) => ({
    id: d.id,
    kind: "PO_DRAFT",
    title: `Draf PO ${d.offerName}`,
    detail: `${d.supplierName ?? "Tanpa supplier"} · ${formatRupiah(d.totalIdr)} · ${DRAFT_STATE[d.status]}`,
    status: "OPEN",
    createdAt: d.createdAt,
    aiSummary: null,
    resultRefs: [{ entityType: "po_draft", id: d.id }],
  }));
}

async function reportEntries(db: Database, actor: ActorScope): Promise<Entry[]> {
  return (await listReports(db, actor, MAX_NEWS, "published")).map((r) => ({
    id: r.id,
    kind: "REPORT",
    title: `${REPORT_LABEL[r.jobType]} ${reportPeriodLabel(r.jobType, r.period)}`,
    detail: `Omzet ${formatRupiah(r.metrics.revenueIdr)} · laba kotor ${formatRupiah(r.metrics.grossProfitIdr)}${r.revision > 1 ? " · dihitung ulang karena ada pembatalan" : ""}`,
    status: "INFO",
    createdAt: r.createdAt,
    aiSummary: r.aiSummary,
    resultRefs: [{ entityType: "report", id: r.id }],
  }));
}

async function taskEntries(db: Database, actor: ActorScope): Promise<Entry[]> {
  return (await listTasks(db, actor, { status: "DONE" })).slice(0, MAX_NEWS).map((t) => {
    const unit = t.item?.unit;
    const counted =
      unit && t.observedQty !== null ? `Dihitung ${formatQty(t.observedQty, unit)}, tercatat ${t.recordedQty === null ? "belum diisi" : formatQty(t.recordedQty, unit)} · ` : "";
    return {
      id: t.id,
      kind: "TASK",
      title: `Tugas selesai: ${t.title}`,
      detail: `${counted}${t.note}`,
      status: "INFO",
      createdAt: t.completedAt!,
      aiSummary: null,
      resultRefs: [{ entityType: "staff_task", id: t.id }],
    };
  });
}

/** From this delay on, an entry says when the task was planned: the cron runs once a day, so a task can run hours late. */
const LATE_MS = 15 * 60 * 1000;

/** Runs that made or point to a draft are left out: that draft has its own entry. One that waits for an ordered delivery has none, so it stays. */
async function automationEntries(db: Database, outletId: string): Promise<Entry[]> {
  return (await latestRuns(db, outletId, MAX_NEWS, { withoutDrafts: true })).map(({ run, name }) => ({
    id: run.id,
    kind: "AUTOMATION",
    title: name,
    detail: run.slotAt && run.createdAt.getTime() - run.slotAt.getTime() >= LATE_MS ? `${run.summary} · dijadwalkan ${formatWib(run.slotAt.getTime())}, dijalankan ${formatWib(run.createdAt.getTime())}` : run.summary,
    status: "INFO",
    createdAt: run.createdAt.toISOString(),
    aiSummary: null,
    resultRefs: [{ entityType: "custom_automation_run", id: run.id }],
  }));
}

const ownMembership = (actor: ActorScope) => and(eq(memberships.userId, actor.userId), eq(memberships.outletId, actor.outletId));

/**
 * OWNER only: what the automatic work found or finished. Nothing is copied into an inbox: every entry is read from
 * where it is stored, so it cannot disagree with the page it belongs to.
 */
export async function listInbox(db: Database, actor: ActorScope, now = new Date()): Promise<InboxItem[]> {
  requireOwner(actor);
  const [membership] = await db.select({ seenAt: memberships.inboxSeenAt }).from(memberships).where(ownMembership(actor));
  const seenAt = membership?.seenAt?.getTime() ?? 0;
  const groups = await Promise.all([stockEntries(db, actor.outletId), draftEntries(db, actor, now), reportEntries(db, actor), taskEntries(db, actor), automationEntries(db, actor.outletId)]);
  return groups
    .flat()
    .map((e) => ({ ...e, isNew: Date.parse(e.createdAt) > seenAt }))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id)); // the same order on every read
}

/**
 * OWNER only: everything up to `seenAt`, the time of the newest entry on screen, counts as read. It never moves back,
 * so repeating it is harmless, and never past now, so nothing that arrives later is marked as read.
 */
export async function markInboxSeen(db: Database, actor: ActorScope, input: { seenAt: unknown }, now = new Date()): Promise<{ seenAt: string }> {
  requireOwner(actor);
  const at = typeof input.seenAt === "string" ? Date.parse(input.seenAt) : NaN;
  if (!Number.isFinite(at)) throw new ApiError(400, "INVALID_INPUT", "Waktu baca tidak valid.", { fieldErrors: { seenAt: "Pakai waktu ISO." } });
  const seen = new Date(Math.min(at, now.getTime())).toISOString();
  const [row] = await db
    .update(memberships)
    .set({ inboxSeenAt: sql`greatest(${memberships.inboxSeenAt}, ${seen}::timestamptz)` })
    .where(ownMembership(actor))
    .returning({ seenAt: memberships.inboxSeenAt });
  return { seenAt: row.seenAt!.toISOString() };
}
