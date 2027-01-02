import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, gt, gte, isNotNull, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { outlets, reportDeliveries, reportRecipients, reports, workspaces } from "@/db/schema";
import type { Database, Tx } from "@/db/types";
import { MAX_RECIPIENTS, type ReportRecipient, type ReportRecipients } from "@/lib/report-email-view";
import { REPORT_LABEL, reportPeriodLabel, type ReportMetrics, type ReportType } from "@/lib/reports-view";
import { formatRupiah } from "@/lib/umkm-engine";
import { writeAudit } from "./audit";
import { EmailRejected, type SendEmail } from "./email";
import { ApiError, forbidden, notFound } from "./errors";
import { addDays } from "./local-time";
import { takeQuota } from "./rate-limit";
import { secretKey, type ActorScope } from "./session";
import { isUuid } from "./validate";

// Reports hold revenue and profit, so they only go to an address whose owner typed the code we sent there. Anyone can open
// a demo, so the codes are limited per business and for the whole deployment: this must not become a way to mail strangers.

const CODE_TTL_MS = 15 * 60_000;
const MAX_CODE_ATTEMPTS = 5;
const EMAILS_PER_OUTLET = 5; // per hour: codes and reports sent by hand
const EMAILS_PER_DEPLOYMENT = 40; // per hour, all businesses together
/** The scheduler runs once a day. What it missed for longer than this is old news. */
const MAX_REPORT_AGE_MS = 2 * 24 * 60 * 60_000;
/** A send that failed, or whose process stopped halfway, is tried again by a later run: at least this long after, and not for ever. */
const RETRY_AFTER_MS = 60 * 60_000;
const MAX_ATTEMPTS = 3;

/** ponytail: one email at a time, under Resend's two per second; a queue when one run has more than about 40. */
const PACE_MS = 600;
const SEND_BUDGET_MS = 40_000;

type RecipientRow = typeof reportRecipients.$inferSelect;
type ReportRow = typeof reports.$inferSelect;

const hashCode = (recipientId: string, code: string) => createHmac("sha256", secretKey()).update(`report-email:${recipientId}:${code}`).digest("hex");
const mask = (email: string) => email.replace(/^(.).*(@.*)$/, "$1***$2");
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function requireOwner(actor: ActorScope): void {
  if (actor.role !== "OWNER") throw forbidden("Hanya Pemilik yang dapat mengatur email laporan.");
}
function requireSender(send: SendEmail | null): SendEmail {
  if (!send) throw new ApiError(503, "EMAIL_UNAVAILABLE", "Pengiriman email belum diaktifkan.");
  return send;
}
const notSent = () => new ApiError(503, "EMAIL_FAILED", "Emailnya belum terkirim. Coba lagi sebentar lagi.");

async function countEmail(tx: Tx, actor: ActorScope, now: Date): Promise<void> {
  const retryAt = (await takeQuota(tx, [`email:outlet:${actor.outletId}`], now, EMAILS_PER_OUTLET)) ?? (await takeQuota(tx, ["email:all"], now, EMAILS_PER_DEPLOYMENT));
  if (retryAt) throw new ApiError(429, "RATE_LIMITED", "Terlalu banyak email dikirim. Coba lagi dalam satu jam.", { details: { retryAt } });
}

async function ownRecipient(tx: Tx, actor: ActorScope, id: string): Promise<RecipientRow> {
  const [row] = isUuid(id) ? await tx.select().from(reportRecipients).where(and(eq(reportRecipients.id, id), eq(reportRecipients.outletId, actor.outletId))).for("update") : [];
  if (!row) throw notFound("Alamat email");
  return row;
}

export async function listRecipients(db: Database, actor: ActorScope, send: SendEmail | null): Promise<ReportRecipients> {
  requireOwner(actor);
  const rows = await db.select().from(reportRecipients).where(eq(reportRecipients.outletId, actor.outletId)).orderBy(asc(reportRecipients.createdAt));
  const items = await Promise.all(rows.map(async (r): Promise<ReportRecipient> => {
    const [last] = await db.select().from(reportDeliveries).where(eq(reportDeliveries.recipientId, r.id)).orderBy(desc(reportDeliveries.updatedAt)).limit(1);
    return { id: r.id, email: r.email, verified: !!r.verifiedAt, lastDelivery: last ? { status: last.status as "SENDING", at: last.updatedAt.toISOString() } : null };
  }));
  return { items, enabled: !!send };
}

/** Adds an address, or sends a new code to one that is not confirmed yet. */
export async function addRecipient(db: Database, actor: ActorScope, body: Record<string, unknown>, sender: SendEmail | null, now = new Date()): Promise<{ id: string }> {
  requireOwner(actor);
  const send = requireSender(sender);
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}$/.test(email)) {
    throw new ApiError(400, "INVALID_INPUT", "Periksa lagi alamat emailnya.", { fieldErrors: { email: "Alamat email tidak valid." } });
  }
  const code = String(randomInt(1_000_000)).padStart(6, "0");
  const saved = await db.transaction(async (tx) => {
    const [outlet] = await tx.select({ name: outlets.name }).from(outlets).where(eq(outlets.id, actor.outletId)).for("update");
    const existing = await tx.select().from(reportRecipients).where(eq(reportRecipients.outletId, actor.outletId));
    const known = existing.find((r) => r.email === email);
    if (known?.verifiedAt) throw new ApiError(409, "ALREADY_ADDED", "Alamat ini sudah menerima laporan.");
    if (!known && existing.length >= MAX_RECIPIENTS) throw new ApiError(422, "TOO_MANY_RECIPIENTS", `Maksimal ${MAX_RECIPIENTS} alamat email.`);
    await countEmail(tx, actor, now);
    const id = known?.id ?? crypto.randomUUID();
    const values = { codeHash: hashCode(id, code), codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS), codeAttempts: 0 };
    await tx.insert(reportRecipients).values({ id, outletId: actor.outletId, email, createdAt: now, ...values }).onConflictDoUpdate({ target: reportRecipients.id, set: values });
    if (!known) await writeAudit(tx, { actor, action: "REPORT_EMAIL_ADDED", entityType: "report_recipient", entityId: id, payload: { name: mask(email) } });
    return { id, outletName: outlet.name };
  });
  const lines = [`Kode konfirmasi: ${code}`, `Masukkan kode ini di halaman Laporan untuk menerima laporan ${saved.outletName}. Berlaku 15 menit.`, "Kalau kamu tidak memintanya, abaikan email ini."];
  try {
    await send({ to: email, subject: `${code} adalah kode konfirmasi Kopilot`, text: lines.join("\n\n"), html: lines.map((l) => `<p>${escape(l)}</p>`).join(""), idempotencyKey: `code:${saved.id}:${now.getTime()}` });
  } catch (error) {
    console.error("Confirmation email failed", error instanceof Error ? error.message : error);
    throw notSent();
  }
  return { id: saved.id };
}

export async function confirmRecipient(db: Database, actor: ActorScope, id: string, body: Record<string, unknown>, now = new Date()): Promise<{ id: string }> {
  requireOwner(actor);
  const code = typeof body.code === "string" ? body.code.replace(/\s/g, "") : "";
  if (!/^\d{6}$/.test(code)) throw new ApiError(400, "INVALID_INPUT", "Masukkan 6 angka dari email.", { fieldErrors: { code: "6 angka." } });
  // The wrong guess has to be counted, so the refusal is thrown after the transaction.
  const refused = await db.transaction(async (tx) => {
    const row = await ownRecipient(tx, actor, id);
    if (row.verifiedAt) return null;
    if (!row.codeHash || !row.codeExpiresAt || row.codeExpiresAt <= now || row.codeAttempts >= MAX_CODE_ATTEMPTS) return new ApiError(422, "CODE_EXPIRED", "Kodenya sudah tidak berlaku. Kirim kode baru.");
    if (!timingSafeEqual(Buffer.from(row.codeHash, "hex"), Buffer.from(hashCode(row.id, code), "hex"))) {
      await tx.update(reportRecipients).set({ codeAttempts: row.codeAttempts + 1 }).where(eq(reportRecipients.id, row.id));
      return new ApiError(422, "CODE_WRONG", "Kodenya belum cocok. Periksa lagi emailnya.");
    }
    await tx.update(reportRecipients).set({ verifiedAt: now, codeHash: null, codeExpiresAt: null }).where(eq(reportRecipients.id, row.id));
    await writeAudit(tx, { actor, action: "REPORT_EMAIL_CONFIRMED", entityType: "report_recipient", entityId: row.id, payload: { name: mask(row.email) } });
    return null;
  });
  if (refused) throw refused;
  return { id };
}

export async function removeRecipient(db: Database, actor: ActorScope, id: string): Promise<{ id: string }> {
  requireOwner(actor);
  await db.transaction(async (tx) => {
    const row = await ownRecipient(tx, actor, id);
    await tx.delete(reportRecipients).where(eq(reportRecipients.id, row.id));
    await writeAudit(tx, { actor, action: "REPORT_EMAIL_REMOVED", entityType: "report_recipient", entityId: row.id, payload: { name: mask(row.email) } });
  });
  return { id };
}

export function renderReport(report: Pick<ReportRow, "jobType" | "periodStart" | "periodEndExclusive" | "metricsJson">, outletName: string) {
  const jobType = report.jobType as ReportType, m = report.metricsJson as ReportMetrics;
  const period = reportPeriodLabel(jobType, { from: report.periodStart, to: addDays(report.periodEndExclusive, -1) });
  const rows: [string, string][] = [
    ["Omzet", formatRupiah(m.revenueIdr)], ["Modal bahan", formatRupiah(m.cogsIdr)], ["Laba kotor", formatRupiah(m.grossProfitIdr)],
    ["Porsi terjual", m.units.toLocaleString("id-ID")], ["Transaksi", m.transactions.toLocaleString("id-ID")],
  ];
  const menu = [...m.products].sort((a, b) => b.revenueIdr - a.revenueIdr).slice(0, 10);
  const note = m.observedDays < m.days ? `Data tersedia untuk ${m.observedDays} dari ${m.days} hari.` : "";
  const cell = "padding:8px 0;border-bottom:1px solid #e6e5e1";
  const table = (body: [string, string][]) => `<table style="width:100%;border-collapse:collapse">${body.map(([k, v]) => `<tr><td style="${cell}">${escape(k)}</td><td style="${cell};text-align:right"><b>${escape(v)}</b></td></tr>`).join("")}</table>`;
  const perMenu = menu.map((p): [string, string] => [`${p.name}, ${p.units} porsi`, formatRupiah(p.revenueIdr)]);
  return {
    subject: `${REPORT_LABEL[jobType]} ${period}, ${outletName.replace(/\s+/g, " ")}`,
    text: [`${REPORT_LABEL[jobType]} ${outletName}`, period, "", ...rows.map(([k, v]) => `${k}: ${v}`), ...(note ? ["", note] : []), "", "Omzet per menu", ...perMenu.map(([k, v]) => `${k}: ${v}`)].join("\n"),
    html: `<div style="max-width:520px;margin:auto;font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#251C18"><h1 style="font-size:22px;margin:0">${escape(REPORT_LABEL[jobType])} ${escape(outletName)}</h1><p style="margin:4px 0 20px;color:#6b625d">${escape(period)}</p>${table(rows)}${note ? `<p>${escape(note)}</p>` : ""}<h2 style="font-size:16px;margin:28px 0 4px">Omzet per menu</h2>${table(perMenu)}</div>`,
  };
}

/** One attempt, repeated once with the same key when the provider did not answer: Resend sends one email per key. */
async function deliver(db: Database, send: SendEmail, delivery: { id: string; attempts: number }, to: string, content: ReturnType<typeof renderReport>, now: Date): Promise<boolean> {
  const email = { to, ...content, idempotencyKey: `report:${delivery.id}:${delivery.attempts}` };
  const save = (set: Partial<typeof reportDeliveries.$inferInsert>, ...only: SQL[]) => db.update(reportDeliveries).set({ ...set, updatedAt: now }).where(and(eq(reportDeliveries.id, delivery.id), ...only));
  for (let turn = 0; ; turn++) {
    try {
      const providerId = await send(email);
      await save({ status: "SENT", providerId });
      return true;
    } catch (error) {
      if (turn === 0 && !(error instanceof EmailRejected)) continue;
      console.error("Report email failed", delivery.id, error instanceof Error ? error.message : error);
      // A newer claim, such as the owner sending by hand meanwhile, owns the row now. A success above is always kept: that email left.
      await save({ status: "FAILED" }, eq(reportDeliveries.attempts, delivery.attempts));
      return false;
    }
  }
}

/** OWNER only, "Kirim laporan terakhir": the newest report to one confirmed address, also when it went out before. */
export async function sendLatestReport(db: Database, actor: ActorScope, id: string, sender: SendEmail | null, now = new Date()): Promise<{ id: string }> {
  requireOwner(actor);
  const send = requireSender(sender);
  const ready = await db.transaction(async (tx) => {
    const row = await ownRecipient(tx, actor, id);
    if (!row.verifiedAt) throw new ApiError(422, "NOT_CONFIRMED", "Konfirmasi dulu alamat email ini.");
    const [found] = await tx.select({ report: reports, name: outlets.name }).from(reports).innerJoin(outlets, eq(outlets.id, reports.outletId))
      .where(eq(reports.outletId, actor.outletId)).orderBy(desc(reports.periodEndExclusive), asc(reports.jobType), desc(reports.revision)).limit(1);
    if (!found) throw new ApiError(422, "NO_REPORT", "Belum ada laporan untuk dikirim.");
    await countEmail(tx, actor, now);
    const [delivery] = await tx.insert(reportDeliveries).values({ reportId: found.report.id, recipientId: row.id, status: "SENDING", createdAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: [reportDeliveries.reportId, reportDeliveries.recipientId], set: { status: "SENDING", attempts: sql`${reportDeliveries.attempts} + 1`, updatedAt: now } })
      .returning({ id: reportDeliveries.id, attempts: reportDeliveries.attempts });
    return { delivery, email: row.email, content: renderReport(found.report, found.name) };
  });
  if (!(await deliver(db, send, ready.delivery, ready.email, ready.content, now))) throw notSent();
  return { id };
}

/**
 * Sends the reports the schedule wrote since an address was confirmed. The delivery row is claimed before the email goes
 * out, so two schedulers at once never send the same report twice. A failed one is claimed again by a later run. When the
 * provider never answered, the first email may have arrived after all: a second copy is better than a report that is missing.
 */
export async function deliverScheduledReports(db: Database, send: SendEmail | null, now = new Date(), paceMs = PACE_MS): Promise<{ emailsSent: number; failedEmails: number }> {
  const total = { emailsSent: 0, failedEmails: 0 };
  if (!send) return total;
  // `providerId` is set once a report went out: only the owner sends that one again.
  const canRetry = and(ne(reportDeliveries.status, "SENT"), isNull(reportDeliveries.providerId), lt(reportDeliveries.attempts, MAX_ATTEMPTS), lt(reportDeliveries.updatedAt, new Date(now.getTime() - RETRY_AFTER_MS)));
  const due = await db
    .select({ report: reports, recipientId: reportRecipients.id, email: reportRecipients.email, name: outlets.name })
    .from(reports)
    .innerJoin(outlets, eq(outlets.id, reports.outletId))
    .innerJoin(workspaces, eq(workspaces.id, outlets.workspaceId))
    .innerJoin(reportRecipients, eq(reportRecipients.outletId, reports.outletId))
    .leftJoin(reportDeliveries, and(eq(reportDeliveries.reportId, reports.id), eq(reportDeliveries.recipientId, reportRecipients.id)))
    .where(and(
      eq(reports.trigger, "SCHEDULE"), isNotNull(reportRecipients.verifiedAt), gte(reports.createdAt, reportRecipients.verifiedAt), or(isNull(reportDeliveries.id), canRetry),
      gt(reports.createdAt, new Date(now.getTime() - MAX_REPORT_AGE_MS)), or(isNull(workspaces.expiresAt), gt(workspaces.expiresAt, now)),
    ))
    .orderBy(sql`${reportDeliveries.id} is not null`, asc(reports.createdAt)) // retries last, so they never hold up a new report
    .limit(100);
  const until = performance.now() + SEND_BUDGET_MS;
  for (const { report, recipientId, email, name } of due) {
    if (performance.now() > until) break; // the next run takes the rest
    const [claimed] = await db.insert(reportDeliveries).values({ reportId: report.id, recipientId, status: "SENDING", createdAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: [reportDeliveries.reportId, reportDeliveries.recipientId], set: { status: "SENDING", attempts: sql`${reportDeliveries.attempts} + 1`, updatedAt: now }, setWhere: canRetry })
      .returning({ id: reportDeliveries.id, attempts: reportDeliveries.attempts });
    if (!claimed) continue;
    if (await deliver(db, send, claimed, email, renderReport(report, name), now)) total.emailsSent++;
    else total.failedEmails++;
    if (paceMs) await new Promise((resolve) => setTimeout(resolve, paceMs));
  }
  return total;
}
