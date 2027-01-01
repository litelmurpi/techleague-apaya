import { and, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { catalogOffers, customAutomationRuns, customAutomations, outlets, workspaces } from "@/db/schema";
import type { Database, Executor, Tx } from "@/db/types";
import { periodLabel } from "@/lib/analytics-view";
import { AUTOMATION_KINDS, CADENCES, type AutomationKind, type AutomationRun, type Cadence, type CustomAutomation } from "@/lib/custom-automation-view";
import { calculateOfferHpp, calculateStockAndPoDrafts, evaluateMargin, formatNumber, formatPct, formatQty, formatRupiah, type DraftItem } from "@/lib/umkm-engine";
import { loadPeriodSales } from "./analytics";
import { listDrafts } from "./approvals";
import { writeAudit, type AuditInput } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import { findReplay, saveReplay } from "./idempotency";
import { addDays, instantOf, localDate } from "./local-time";
import { loadOutletData } from "./outlet-data";
import { findOpenPlan, OPEN_STATUSES, storeChatPlan } from "./plans";
import { closedPeriodOn, lockedOutlet, requireOwner } from "./reports";
import type { ActorScope } from "./session";
import { listOpenOrders } from "./stock";
import { hashRequest, isUuid, requireIdempotencyKey } from "./validate";

// The recurring tasks an owner makes. Every result is calculated here, without a model. A task may prepare PO drafts;
// approving them stays with the owner.

type Outlet = typeof outlets.$inferSelect;
type Row = typeof customAutomations.$inferSelect;
type RunRow = typeof customAutomationRuns.$inferSelect;
type Result = Pick<AutomationRun, "status" | "summary" | "draftIds">;

const MAX_AUTOMATIONS = 20;
const MAX_RUNS = 50;
const MAX_QTY = 100_000;
const MAX_PRICE = 1_000_000_000;

const runsOn = (date: string, cadence: Cadence, days: number[] | null) => {
  const day = new Date(date).getUTCDay();
  if (days) return days.includes(day);
  if (cadence === "monthly") return date.endsWith("-01");
  return cadence === "daily" || (cadence === "weekly" ? day === 1 : day >= 1 && day <= 5);
};

/** The first moment after `after` at which the task runs, on the clock of the outlet. */
export function nextCustomSlot(s: { cadence: Cadence; days: number[] | null; time: string }, timezone: string, after: Date): Date {
  for (let date = localDate(after, timezone); ; date = addDays(date, 1)) {
    if (!runsOn(date, s.cadence, s.days)) continue;
    const slot = instantOf(date, s.time, timezone);
    if (slot > after) return slot;
  }
}

const scheduleOf = (row: Row) => ({ cadence: row.cadence as Cadence, days: row.daysJson as number[] | null, time: row.runAt });

const toView = (row: Row, timezone: string): CustomAutomation => ({
  id: row.id,
  kind: row.kind as AutomationKind,
  name: row.name,
  ...scheduleOf(row),
  timezone,
  offerId: row.offerId,
  targetQty: row.targetQty,
  priceIdr: row.priceIdr,
  note: row.note,
  enabled: row.enabled,
  version: row.version,
  nextDueAt: row.enabled ? row.nextDueAt.toISOString() : null,
  createdAt: row.createdAt.toISOString(),
});

const toRun = (row: RunRow): AutomationRun => ({
  id: row.id,
  automationId: row.automationId,
  trigger: row.slotAt ? "SCHEDULE" : "MANUAL",
  slotAt: row.slotAt?.toISOString() ?? null,
  status: row.status as AutomationRun["status"],
  summary: row.summary,
  draftIds: row.draftIdsJson as string[],
  createdAt: row.createdAt.toISOString(),
});

// ---------------------------------------------------------------------------
// What each kind does
// ---------------------------------------------------------------------------

const sent = (summary: string): Result => ({ status: "SENT", summary, draftIds: [] });
const ownerOf = (row: Row): ActorScope => ({ userId: row.createdBy, outletId: row.outletId, role: "OWNER", workspaceId: "", isDemo: false });

async function salesReport(tx: Tx, outlet: Outlet, row: Row, date: string): Promise<Result> {
  const { cadence, days } = scheduleOf(row);
  const monthly = !days && cadence === "monthly";
  const { start, end } = !days && cadence === "weekly" ? { start: addDays(date, -7), end: date } : closedPeriodOn(monthly ? "MONTHLY_REPORT" : "DAILY_REPORT", date);
  const to = addDays(end, -1);
  const label = periodLabel({ from: start, to });
  const { actual, products } = await loadPeriodSales(tx, outlet.id, outlet.timezone, start, to);
  if (!actual.transactions) return sent(`Belum ada penjualan yang tercatat pada ${label}.`);
  const best = products[0];
  return sent(
    `Omzet ${label} ${formatRupiah(actual.revenueIdr)}, laba kotor ${formatRupiah(actual.grossProfitIdr)}, dari ${actual.units} porsi dan ${actual.transactions} transaksi.` +
      (best ? ` Paling laris ${best.name}, ${best.units} porsi.` : "")
  );
}

async function openDrafts(tx: Tx, row: Row, now: Date) {
  return (await listDrafts(tx, ownerOf(row), {}, now)).filter((d) => (OPEN_STATUSES as readonly string[]).includes(d.status));
}

async function draftReminder(tx: Tx, row: Row, now: Date): Promise<Result> {
  const drafts = await openDrafts(tx, row, now);
  if (!drafts.length) return sent("Tidak ada draf PO yang menunggu keputusanmu.");
  const count = (status: string) => drafts.filter((d) => d.status === status).length;
  const parts = [
    [count("PENDING"), "menunggu persetujuan"],
    [count("BLOCKED"), "terblokir"],
    [count("STALE"), "perlu dihitung ulang"],
  ] as const;
  return sent(`Draf PO: ${parts.filter(([n]) => n).map(([n, text]) => `${n} ${text}`).join(", ")}.`);
}

/** The menu of the task with today's data, or what the owner has to do first. */
async function menuOf(tx: Tx, row: Row) {
  const data = await loadOutletData(tx, row.outletId);
  const offer = data.offers.find((o) => o.id === row.offerId);
  if (!offer) return { problem: "Menu tugas ini sudah dihapus. Pilih menu lain." };
  if (!offer.isActive) return { problem: `${offer.name} sedang nonaktif. Aktifkan dulu di Data Usaha.` };
  const hpp = calculateOfferHpp(offer, data.items);
  if (!hpp.ok) return { problem: `HPP ${offer.name} belum bisa dihitung. Periksa biaya dan takaran ${hpp.issues.map((i) => i.name).join(", ")} di Data Usaha.` };
  return { data, offer, hppIdr: hpp.hppIdr, margin: evaluateMargin(row.priceIdr!, hpp.hppIdr, data.policy.marginThresholdPct) };
}

async function marginCheck(tx: Tx, row: Row): Promise<Result> {
  const menu = await menuOf(tx, row);
  if ("problem" in menu) return sent(menu.problem!);
  const { offer, hppIdr, margin } = menu;
  const limit = `${formatNumber(margin.thresholdPct)}%`;
  return sent(
    `${offer.name} di harga ${formatRupiah(margin.priceIdr)}: HPP ${formatRupiah(hppIdr)}, margin ${formatPct(margin.marginPct)}. ` +
      (margin.passes ? `Masih memenuhi batas ${limit}.` : `Di bawah batas ${limit}, harga paling rendah ${formatRupiah(margin.minPriceIdr)}.`)
  );
}

/** Prepares drafts for what is short, but never twice: not while the item is in an open draft or on its way. */
async function stockCheck(tx: Tx, row: Row, auditActor: AuditInput["actor"], now: Date): Promise<Result> {
  const menu = await menuOf(tx, row);
  if ("problem" in menu) return sent(menu.problem!);
  const { data, offer, margin } = menu;
  const targetQty = row.targetQty!;
  const stock = calculateStockAndPoDrafts({ offer, items: data.items, quotes: data.quotes, targetQty, policy: data.policy });
  if (stock.missingStock.length) return sent(`${offer.name}: isi dulu stok ${stock.missingStock.map((m) => m.name).join(", ")} di Data Usaha.`);
  const short = stock.lines.filter((l) => !l.sufficient);
  if (!short.length) return sent(`Stok cukup untuk ${targetQty} porsi ${offer.name}.`);

  const facts = `Untuk ${targetQty} porsi ${offer.name}: ${short.map((l) => `${l.name} ${formatQty(l.stock ?? 0, l.baseUnit)} dari ${formatQty(l.need, l.baseUnit)}`).join(", ")}.`;
  const isShort = (line: { itemId: string }) => short.some((s) => s.itemId === line.itemId);
  const waiting = (await openDrafts(tx, row, now)).filter((d) => {
    const { items, unsourced } = d.items as { items: DraftItem[]; unsourced: { itemId: string }[] };
    return [...items, ...unsourced].some(isShort);
  });
  if (waiting.length) return { status: "LINKED", summary: `${facts} Sudah ada ${waiting.length} draf PO terkait yang menunggu keputusanmu.`, draftIds: waiting.map((d) => d.id) };
  const ordered = (await listOpenOrders(tx, ownerOf(row))).items.filter((o) => o.lines.some((l) => l.remaining > 0 && isShort(l)));
  if (ordered.length) return { status: "LINKED", summary: `${facts} Sudah dipesan di ${ordered.map((o) => o.poNumber).join(", ")}, barangnya belum datang semua.`, draftIds: [] };
  if (!margin.passes) return sent(`${facts} Draf PO tidak dibuat karena margin di harga ${formatRupiah(margin.priceIdr)} hanya ${formatPct(margin.marginPct)}, harga paling rendah ${formatRupiah(margin.minPriceIdr)}.`);
  // A plan is only replaced when the owner chooses to (Azfa, PR #10).
  if (await findOpenPlan(tx, row.outletId, offer.id)) return sent(`${facts} Draf PO tidak dibuat karena masih ada rencana ${offer.name} yang terbuka. Perbarui rencana itu lewat Chat HQ.`);

  const plan = await storeChatPlan(tx, ownerOf(row), { offerId: offer.id, targetQty, priceIdr: row.priceIdr! }, `Otomasi ${row.name}`, now, auditActor);
  if (plan.status !== "CREATED") throw new Error(`Stock check ${row.id} passed its checks but gave ${plan.status}`);
  const blocked = plan.stock.drafts.filter((d) => d.status === "BLOCKED").length;
  return { status: "DRAFTED", summary: `${facts} ${plan.draftIds.length} draf PO disiapkan, total ${formatRupiah(plan.stock.totalIdr)}.${blocked ? ` ${blocked} terblokir, periksa alasannya di Persetujuan.` : ""}`, draftIds: plan.draftIds };
}

/** Runs one task and stores the result. The caller holds the outlet lock. */
async function execute(tx: Tx, outlet: Outlet, row: Row, slotAt: Date | null, auditActor: AuditInput["actor"], now: Date): Promise<RunRow> {
  const result = await {
    REPORT: () => salesReport(tx, outlet, row, localDate(slotAt ?? now, outlet.timezone)),
    STOCK: () => stockCheck(tx, row, auditActor, now),
    MARGIN: () => marginCheck(tx, row),
    DRAFTS: () => draftReminder(tx, row, now),
    NOTE: async () => sent(row.note!),
  }[row.kind as AutomationKind]();
  const [run] = await tx
    .insert(customAutomationRuns)
    .values({ automationId: row.id, slotAt, status: result.status, summary: result.summary, draftIdsJson: result.draftIds, createdAt: now })
    .returning();
  return run;
}

/** Runs the latest slot that has passed. Older missed ones are skipped: a check is about now. The caller holds the outlet lock. */
async function runIfDue(tx: Tx, outlet: Outlet, row: Row, now: Date): Promise<boolean> {
  if (!row.enabled || row.nextDueAt > now) return false;
  let slot = row.nextDueAt;
  let next = nextCustomSlot(scheduleOf(row), outlet.timezone, slot);
  while (next <= now) [slot, next] = [next, nextCustomSlot(scheduleOf(row), outlet.timezone, next)];
  await execute(tx, outlet, row, slot, { userId: null, role: "SYSTEM", outletId: outlet.id }, now);
  await tx.update(customAutomations).set({ nextDueAt: next }).where(eq(customAutomations.id, row.id));
  return true;
}

/** Runs the tasks that are due. Safe to repeat and to run twice at once. A failing task does not stop the others. */
export async function runCustomAutomations(db: Database, { outletId, now = new Date() }: { outletId?: string; now?: Date } = {}) {
  const due = await db
    .select({ id: customAutomations.id, outletId: customAutomations.outletId })
    .from(customAutomations)
    .innerJoin(outlets, eq(outlets.id, customAutomations.outletId))
    .innerJoin(workspaces, eq(workspaces.id, outlets.workspaceId))
    .where(
      and(
        eq(customAutomations.enabled, true),
        lte(customAutomations.nextDueAt, now),
        or(isNull(workspaces.expiresAt), gt(workspaces.expiresAt, now)),
        outletId ? eq(customAutomations.outletId, outletId) : undefined
      )
    )
    .orderBy(customAutomations.nextDueAt, customAutomations.id);
  const total = { automationsRun: 0, failedAutomations: 0 };
  for (const target of due) {
    try {
      const ran = await db.transaction(async (tx) => {
        const outlet = await lockedOutlet(tx, target.outletId);
        const [row] = await tx.select().from(customAutomations).where(eq(customAutomations.id, target.id)); // again, under the lock
        return row ? runIfDue(tx, outlet, row, now) : false;
      });
      if (ran) total.automationsRun++;
    } catch (error) {
      total.failedAutomations++; // still due, so the next run tries again
      console.error("Custom automation failed", target.id, error);
    }
  }
  return total;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

type Settings = Pick<Row, "kind" | "name" | "cadence" | "daysJson" | "runAt" | "offerId" | "targetQty" | "priceIdr" | "note">;

const isInt = (value: unknown, max: number): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= max;
const trimmed = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** Checks a complete set of settings. Fields that do not belong to the kind are dropped. */
function readSettings(body: Record<string, unknown>): Settings {
  const fieldErrors: Record<string, string> = {};
  const kind = body.kind as AutomationKind;
  if (!AUTOMATION_KINDS.includes(kind)) fieldErrors.kind = "Pilih jenis tugas yang tersedia.";
  const name = trimmed(body.name);
  if (name.length < 3 || name.length > 100) fieldErrors.name = "3-100 karakter.";
  if (!CADENCES.includes(body.cadence as Cadence)) fieldErrors.cadence = "Pilih jadwal yang tersedia.";
  const days = body.days ?? null;
  const daysOk = days === null || (Array.isArray(days) && days.length > 0 && days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6));
  if (!daysOk) fieldErrors.days = "Pilih minimal satu hari.";
  const time = body.time;
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || time < "07:00" || time > "23:00") fieldErrors.time = "Pilih jam antara 07.00 dan 23.00.";
  const needsMenu = kind === "STOCK" || kind === "MARGIN";
  if (needsMenu && !isUuid(body.offerId)) fieldErrors.offerId = "Pilih menunya.";
  if (needsMenu && !isInt(body.priceIdr, MAX_PRICE)) fieldErrors.priceIdr = "Harga harus Rupiah bulat lebih dari Rp0.";
  if (kind === "STOCK" && !isInt(body.targetQty, MAX_QTY)) fieldErrors.targetQty = "Jumlah porsi harus bilangan bulat minimal 1.";
  const note = trimmed(body.note);
  if (kind === "NOTE" && (note.length < 3 || note.length > 1000)) fieldErrors.note = "3-1.000 karakter.";
  // Dropping it silently would promise an email nobody sends.
  if (body.email != null) fieldErrors.email = "Hasil tugas belum bisa dikirim ke email.";
  if (Object.keys(fieldErrors).length) throw new ApiError(400, "INVALID_INPUT", "Pengaturan tugas otomatis tidak valid.", { fieldErrors });
  return {
    kind,
    name,
    cadence: body.cadence as Cadence,
    daysJson: days && [...new Set(days as number[])].sort(),
    runAt: time as string,
    offerId: needsMenu ? (body.offerId as string).toLowerCase() : null,
    priceIdr: needsMenu ? (body.priceIdr as number) : null,
    targetQty: kind === "STOCK" ? (body.targetQty as number) : null,
    note: kind === "NOTE" ? note : null,
  };
}

async function assertOwnOffer(tx: Tx, outletId: string, offerId: string | null): Promise<void> {
  if (!offerId) return;
  const [offer] = await tx.select({ id: catalogOffers.id }).from(catalogOffers).where(and(eq(catalogOffers.id, offerId), eq(catalogOffers.outletId, outletId)));
  if (!offer) throw notFound("Paket");
}

async function ownRow(tx: Tx, outletId: string, id: string): Promise<Row> {
  const [row] = isUuid(id) ? await tx.select().from(customAutomations).where(and(eq(customAutomations.id, id), eq(customAutomations.outletId, outletId))) : [];
  if (!row) throw notFound("Tugas otomatis");
  return row;
}

const audit = (tx: Tx, actor: ActorScope, action: string, row: Row, payload: Record<string, unknown> = {}) =>
  writeAudit(tx, { actor, action, entityType: "automation", entityId: row.id, payload: { name: row.name, ...payload } });

/** OWNER only: the tasks, oldest first, and their latest runs, newest first. */
export async function listCustomAutomations(db: Database, actor: ActorScope): Promise<{ items: CustomAutomation[]; runs: AutomationRun[] }> {
  if (actor.role !== "OWNER") throw forbidden();
  const rows = await db
    .select({ row: customAutomations, timezone: outlets.timezone })
    .from(customAutomations)
    .innerJoin(outlets, eq(outlets.id, customAutomations.outletId))
    .where(eq(customAutomations.outletId, actor.outletId))
    .orderBy(customAutomations.createdAt, customAutomations.id);
  const runs = await latestRuns(db, actor.outletId, MAX_RUNS);
  return { items: rows.map((r) => toView(r.row, r.timezone)), runs: runs.map((r) => toRun(r.run)) };
}

/** Newest first, with the name of their task. `withoutDrafts` leaves out the runs that made or point to a draft. */
export function latestRuns(ex: Executor, outletId: string, limit: number, { withoutDrafts = false } = {}) {
  return ex
    .select({ run: customAutomationRuns, name: customAutomations.name })
    .from(customAutomationRuns)
    .innerJoin(customAutomations, eq(customAutomations.id, customAutomationRuns.automationId))
    .where(and(eq(customAutomations.outletId, outletId), withoutDrafts ? sql`${customAutomationRuns.draftIdsJson} = '[]'::jsonb` : undefined))
    .orderBy(desc(customAutomationRuns.createdAt), desc(customAutomationRuns.id))
    .limit(limit);
}

/** OWNER only. The first run is the first slot from now on. */
export async function createCustomAutomation(db: Database, actor: ActorScope, body: Record<string, unknown>, idempotencyKey: unknown, now = new Date()): Promise<CustomAutomation & { replayed: boolean }> {
  await requireOwner(db, actor, "AUTOMATION_CREATE");
  const key = requireIdempotencyKey(idempotencyKey);
  const settings = readSettings(body);
  const request = { scope: "automation_create", key, requestHash: hashRequest(settings) };
  return db.transaction(async (tx) => {
    const outlet = await lockedOutlet(tx, actor.outletId);
    const earlier = await findReplay<{ id: string }>(tx, outlet.id, request);
    if (earlier) return { ...toView(await ownRow(tx, outlet.id, earlier.id), outlet.timezone), replayed: true };
    await assertOwnOffer(tx, outlet.id, settings.offerId);
    if ((await tx.$count(customAutomations, eq(customAutomations.outletId, outlet.id))) >= MAX_AUTOMATIONS) {
      throw new ApiError(409, "AUTOMATION_LIMIT", `Paling banyak ${MAX_AUTOMATIONS} tugas otomatis. Hapus satu dulu.`);
    }
    const nextDueAt = nextCustomSlot({ cadence: settings.cadence as Cadence, days: settings.daysJson as number[] | null, time: settings.runAt }, outlet.timezone, now);
    const [row] = await tx.insert(customAutomations).values({ ...settings, outletId: outlet.id, nextDueAt, createdBy: actor.userId, createdAt: now, updatedAt: now }).returning();
    await audit(tx, actor, "AUTOMATION_CREATED", row);
    await saveReplay(tx, outlet.id, request, { id: row.id }, now);
    return { ...toView(row, outlet.timezone), replayed: false };
  });
}

/** OWNER only: `{version}` with the fields to change, or `enabled` to pause. A change after a slot has passed still runs that slot as it was planned. */
export async function updateCustomAutomation(db: Database, actor: ActorScope, id: string, body: Record<string, unknown>, now = new Date()): Promise<CustomAutomation> {
  await requireOwner(db, actor, "AUTOMATION_UPDATE");
  const { version, enabled, ...fields } = body;
  const fieldErrors: Record<string, string> = {};
  if (!Number.isInteger(version)) fieldErrors.version = "Versi data wajib disertakan.";
  if (enabled !== undefined && typeof enabled !== "boolean") fieldErrors.enabled = "Pilihan harus ya atau tidak.";
  if (Object.keys(fieldErrors).length) throw new ApiError(400, "INVALID_INPUT", "Pengaturan tugas otomatis tidak valid.", { fieldErrors });
  return db.transaction(async (tx) => {
    const outlet = await lockedOutlet(tx, actor.outletId);
    const row = await ownRow(tx, outlet.id, id);
    if (version !== row.version) {
      throw new ApiError(409, "VERSION_CONFLICT", "Tugas ini sudah diubah dari tempat lain. Muat ulang lalu ulangi perubahanmu.", { currentVersion: row.version });
    }
    // Only pausing must also work for a task whose menu was removed.
    const settings: Partial<Settings> = Object.keys(fields).length ? readSettings({ ...toView(row, outlet.timezone), ...fields }) : {};
    if (settings.offerId && settings.offerId !== row.offerId) await assertOwnOffer(tx, outlet.id, settings.offerId);
    // Pausing skips a slot that has not run. A failing run is undone alone, so a broken task can still be paused or repaired.
    if (enabled !== false) {
      await tx
        .transaction((attempt) => runIfDue(attempt, outlet, row, now))
        .catch((error) => console.error("Custom automation failed", row.id, error));
    }
    const next = { ...row, ...settings, enabled: (enabled as boolean | undefined) ?? row.enabled };
    const [saved] = await tx
      .update(customAutomations)
      .set({ ...settings, enabled: next.enabled, nextDueAt: nextCustomSlot(scheduleOf(next), outlet.timezone, now), version: row.version + 1, updatedAt: now })
      .where(eq(customAutomations.id, row.id))
      .returning();
    await audit(tx, actor, "AUTOMATION_UPDATED", saved, { changes: [next.enabled === row.enabled ? "pengaturan diubah" : next.enabled ? "diaktifkan" : "dijeda"] });
    return toView(saved, outlet.timezone);
  });
}

/** OWNER only: removes the task with its runs. Drafts it prepared stay. */
export async function deleteCustomAutomation(db: Database, actor: ActorScope, id: string): Promise<{ deleted: true }> {
  await requireOwner(db, actor, "AUTOMATION_DELETE");
  return db.transaction(async (tx) => {
    const outlet = await lockedOutlet(tx, actor.outletId);
    const row = await ownRow(tx, outlet.id, id);
    await tx.delete(customAutomations).where(eq(customAutomations.id, row.id));
    await audit(tx, actor, "AUTOMATION_DELETED", row);
    return { deleted: true as const };
  });
}

/** OWNER only: one run right now, also while the task is paused. The schedule does not move. */
export async function runCustomAutomationNow(db: Database, actor: ActorScope, id: string, idempotencyKey: unknown, now = new Date()): Promise<AutomationRun & { replayed: boolean }> {
  await requireOwner(db, actor, "AUTOMATION_RUN");
  const request = { scope: "automation_run", key: requireIdempotencyKey(idempotencyKey), requestHash: hashRequest({ id: id.toLowerCase() }) };
  return db.transaction(async (tx) => {
    const outlet = await lockedOutlet(tx, actor.outletId);
    const row = await ownRow(tx, outlet.id, id);
    const earlier = await findReplay<AutomationRun>(tx, outlet.id, request);
    if (earlier) return { ...earlier, replayed: true };
    const run = toRun(await execute(tx, outlet, row, null, actor, now));
    await audit(tx, actor, "AUTOMATION_RUN", row);
    await saveReplay(tx, outlet.id, request, run, now);
    return { ...run, replayed: false };
  });
}
