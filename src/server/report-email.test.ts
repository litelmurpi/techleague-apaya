import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { rateLimits, reportDeliveries, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { listAudit } from "./approvals";
import { createDemoSession, switchDemoRole } from "./demo";
import { createEmailSender, EmailRejected, type Email } from "./email";
import type { ApiError } from "./errors";
import { addRecipient, confirmRecipient, deliverScheduledReports, listRecipients, removeRecipient, sendLatestReport } from "./report-email";
import { runSchedules } from "./reports";

let db: Database;
beforeAll(async () => { db = await createPgliteDb(); }, 60_000);
afterEach(async () => { vi.unstubAllEnvs(); await db.delete(rateLimits); });

const NOW = new Date("2026-12-24T03:00:00.000Z"); // 24 Dec 10.00 WIB
const NEXT = new Date("2026-12-25T00:01:00.000Z"); // 25 Dec 07.01 WIB, right after the daily slot
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: ApiError) => [e.status, e.code]);
const box = () => { const sent: Email[] = []; return { sent, send: async (e: Email) => { sent.push(e); return `id-${sent.length}`; } }; };
const codeIn = (e: Email) => e.subject.slice(0, 6);

async function scenario() {
  const owner = (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor, mail = box();
  await db.update(workspaces).set({ expiresAt: null }).where(eq(workspaces.id, owner.workspaceId));
  const confirmed = async (email = "rina@example.test") => {
    const { id } = await addRecipient(db, owner, { email }, mail.send, NOW);
    await confirmRecipient(db, owner, id, { code: codeIn(mail.sent.at(-1)!) }, NOW);
    return id;
  };
  const deliveries = (id: string) => db.select().from(reportDeliveries).where(eq(reportDeliveries.recipientId, id));
  return { owner, mail, confirmed, deliveries };
}

describe("report recipients", () => {
  it("needs the code from the email before anything else is sent", async () => {
    const { owner, mail } = await scenario();
    const { id } = await addRecipient(db, owner, { email: " Rina@Example.test " }, mail.send, NOW);
    expect(mail.sent[0]).toMatchObject({ to: "rina@example.test" });
    expect(await refusal(sendLatestReport(db, owner, id, mail.send, NOW))).toEqual([422, "NOT_CONFIRMED"]);
    const wrong = codeIn(mail.sent[0]) === "000000" ? "111111" : "000000";
    expect(await refusal(confirmRecipient(db, owner, id, { code: wrong }, NOW))).toEqual([422, "CODE_WRONG"]);
    await confirmRecipient(db, owner, id, { code: codeIn(mail.sent[0]) }, NOW);
    expect((await listRecipients(db, owner, mail.send)).items).toMatchObject([{ id, email: "rina@example.test", verified: true, lastDelivery: null }]);
    expect(await refusal(addRecipient(db, owner, { email: "rina@example.test" }, mail.send, NOW))).toEqual([409, "ALREADY_ADDED"]);
    expect(JSON.stringify(await listAudit(db, owner))).not.toContain("rina@example.test"); // masked in the audit log
  });

  it("refuses a code after five wrong guesses or fifteen minutes", async () => {
    const { owner, mail } = await scenario();
    const { id } = await addRecipient(db, owner, { email: "a@example.test" }, mail.send, NOW), code = codeIn(mail.sent[0]);
    expect(await refusal(confirmRecipient(db, owner, id, { code }, new Date(NOW.getTime() + 16 * 60_000)))).toEqual([422, "CODE_EXPIRED"]);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await refusal(confirmRecipient(db, owner, id, { code: wrong }, NOW));
    expect(await refusal(confirmRecipient(db, owner, id, { code }, NOW))).toEqual([422, "CODE_EXPIRED"]);
  });

  it("keeps staff and other businesses out", async () => {
    const a = await scenario(), b = await scenario(), id = await a.confirmed(), staff = (await switchDemoRole(db, a.owner, "STAFF")).actor;
    expect(await refusal(listRecipients(db, staff, a.mail.send))).toEqual([403, "FORBIDDEN"]);
    expect(await refusal(addRecipient(db, staff, { email: "x@example.test" }, a.mail.send, NOW))).toEqual([403, "FORBIDDEN"]);
    for (const run of [() => sendLatestReport(db, b.owner, id, b.mail.send, NOW), () => removeRecipient(db, b.owner, id), () => confirmRecipient(db, b.owner, id, { code: "123456" }, NOW)]) expect(await refusal(run())).toEqual([404, "NOT_FOUND"]);
  });

  it("limits addresses, emails per hour, and bad input", async () => {
    const { owner, mail } = await scenario();
    for (const email of ["", "bukan-email", "a@b.id, c@d.id", "a@b.id\nBcc: x@y.id"]) expect(await refusal(addRecipient(db, owner, { email }, mail.send, NOW))).toEqual([400, "INVALID_INPUT"]);
    for (const n of [1, 2, 3]) await addRecipient(db, owner, { email: `r${n}@example.test` }, mail.send, NOW);
    expect(await refusal(addRecipient(db, owner, { email: "r4@example.test" }, mail.send, NOW))).toEqual([422, "TOO_MANY_RECIPIENTS"]);
    for (let i = 0; i < 2; i++) await addRecipient(db, owner, { email: "r1@example.test" }, mail.send, NOW);
    expect(await refusal(addRecipient(db, owner, { email: "r1@example.test" }, mail.send, NOW))).toEqual([429, "RATE_LIMITED"]);
    expect(mail.sent).toHaveLength(5);
  });

  it("says that email is off when there is no provider", async () => {
    const { owner } = await scenario();
    expect(await listRecipients(db, owner, null)).toEqual({ items: [], enabled: false });
    expect(await refusal(addRecipient(db, owner, { email: "a@example.test" }, null, NOW))).toEqual([503, "EMAIL_UNAVAILABLE"]);
  });
});

describe("report delivery", () => {
  it("sends each scheduled report once, also with two schedulers at the same time", async () => {
    const { owner, mail, confirmed, deliveries } = await scenario(), id = await confirmed();
    await addRecipient(db, owner, { email: "belum@example.test" }, mail.send, NOW);
    mail.sent.length = 0;
    await runSchedules(db, { outletId: owner.outletId, now: NEXT });
    const runs = await Promise.all([deliverScheduledReports(db, mail.send, NEXT, 0), deliverScheduledReports(db, mail.send, NEXT, 0)]);
    expect(runs.reduce((n, r) => n + r.emailsSent, 0)).toBe(1);
    expect(await deliverScheduledReports(db, mail.send, NEXT, 0)).toEqual({ emailsSent: 0, failedEmails: 0 });
    expect(mail.sent.map((e) => e.to)).toEqual(["rina@example.test"]);
    expect(mail.sent[0].subject).toMatch(/^Laporan harian .*Kedai Kopi Senja$/);
    expect(mail.sent[0].text).toMatch(/Omzet: Rp[\d.]+\nModal bahan: Rp[\d.]+\nLaba kotor: Rp[\d.]+/);
    expect(await deliveries(id)).toMatchObject([{ status: "SENT", attempts: 1 }]);
  });

  it("repeats an unanswered send with the same key, and gives up on a refusal", async () => {
    const { owner, confirmed, deliveries } = await scenario(), id = await confirmed();
    await runSchedules(db, { outletId: owner.outletId, now: NEXT });
    const keys: string[] = [];
    await deliverScheduledReports(db, async (e) => { keys.push(e.idempotencyKey); if (keys.length === 1) throw new Error("timeout"); return "ok"; }, NEXT, 0);
    expect(keys[0]).toBe(keys[1]);
    expect(await deliveries(id)).toMatchObject([{ status: "SENT" }]);
    const refuse = vi.fn(async () => { throw new EmailRejected("no"); });
    expect(await refusal(sendLatestReport(db, owner, id, refuse, NEXT))).toEqual([503, "EMAIL_FAILED"]);
    expect(refuse).toHaveBeenCalledTimes(1);
    expect(await deliveries(id)).toMatchObject([{ status: "FAILED", attempts: 2 }]);
  });

  it("tries a failed report again the next day, once per run and three times at most", async () => {
    const { owner, mail, confirmed, deliveries } = await scenario(), id = await confirmed(), later = (hours: number) => new Date(NEXT.getTime() + hours * 3_600_000);
    await runSchedules(db, { outletId: owner.outletId, now: NEXT });
    const keys: string[] = [], refuse = async (e: Email) => { keys.push(e.idempotencyKey); throw new EmailRejected("no"); };
    expect(await deliverScheduledReports(db, refuse, NEXT, 0)).toEqual({ emailsSent: 0, failedEmails: 1 });
    expect(await deliverScheduledReports(db, refuse, later(0.5), 0)).toEqual({ emailsSent: 0, failedEmails: 0 }); // too soon
    expect(await deliverScheduledReports(db, refuse, later(24), 0)).toEqual({ emailsSent: 0, failedEmails: 1 });
    expect(new Set(keys).size).toBe(2); // another key, or the provider would repeat its first answer

    mail.sent.length = 0;
    const runs = await Promise.all([deliverScheduledReports(db, mail.send, later(47), 0), deliverScheduledReports(db, mail.send, later(47), 0)]);
    expect(runs.reduce((n, r) => n + r.emailsSent, 0)).toBe(1);
    expect(mail.sent).toHaveLength(1);
    expect(await deliveries(id)).toMatchObject([{ status: "SENT", attempts: 3 }]);
    expect(await deliverScheduledReports(db, mail.send, later(47.9), 0)).toEqual({ emailsSent: 0, failedEmails: 0 });
  });

  it("recovers a send that stopped halfway, and leaves a used up, old or delivered one alone", async () => {
    const { owner, mail, confirmed, deliveries } = await scenario(), id = await confirmed(), later = (hours: number) => new Date(NEXT.getTime() + hours * 3_600_000);
    await runSchedules(db, { outletId: owner.outletId, now: NEXT });
    await deliverScheduledReports(db, async () => { throw new EmailRejected("no"); }, NEXT, 0);
    const put = (set: Partial<typeof reportDeliveries.$inferInsert>) => db.update(reportDeliveries).set({ status: "FAILED", attempts: 1, providerId: null, updatedAt: NEXT, ...set }).where(eq(reportDeliveries.recipientId, id));
    const none = { emailsSent: 0, failedEmails: 0 };
    await put({ attempts: 3 });
    expect(await deliverScheduledReports(db, mail.send, later(24), 0)).toEqual(none);
    await put({ providerId: "mail-1" }); // it arrived before; only sending it again by hand failed
    expect(await deliverScheduledReports(db, mail.send, later(24), 0)).toEqual(none);
    await put({});
    expect(await deliverScheduledReports(db, mail.send, later(49), 0)).toEqual(none);
    await put({ status: "SENDING" });
    expect(await deliverScheduledReports(db, mail.send, later(0.5), 0)).toEqual(none); // may still be running
    expect(await deliverScheduledReports(db, mail.send, later(24), 0)).toEqual({ emailsSent: 1, failedEmails: 0 });
    expect(await deliveries(id)).toMatchObject([{ status: "SENT", attempts: 2 }]);
  });

  it("keeps the newer result when an old retry fails after the owner already sent the report", async () => {
    const { owner, mail, confirmed, deliveries } = await scenario(), id = await confirmed(), later = (hours: number) => new Date(NEXT.getTime() + hours * 3_600_000);
    await runSchedules(db, { outletId: owner.outletId, now: NEXT });
    await deliverScheduledReports(db, async () => { throw new EmailRejected("no"); }, NEXT, 0);
    // The owner presses the button while the retry is still waiting for the provider.
    const slow = async () => { await sendLatestReport(db, owner, id, mail.send, later(24)); throw new EmailRejected("no"); };
    expect(await deliverScheduledReports(db, slow, later(24), 0)).toEqual({ emailsSent: 0, failedEmails: 1 });
    expect(await deliveries(id)).toMatchObject([{ status: "SENT", attempts: 3 }]);
  });

  it("sends nothing after the address is removed", async () => {
    const { owner, mail, confirmed } = await scenario(), id = await confirmed();
    await runSchedules(db, { outletId: owner.outletId, now: NEXT });
    await removeRecipient(db, owner, id);
    mail.sent.length = 0;
    await deliverScheduledReports(db, mail.send, NEXT, 0);
    expect(mail.sent).toEqual([]);
  });
});

describe("Resend transport", () => {
  const email = { to: "a@example.test", subject: "s", text: "t", html: "h", idempotencyKey: "k" }, env = { RESEND_API_KEY: "key", RESEND_FROM_EMAIL: "Kopilot <laporan@example.test>" };
  const answer = (status: number, body: object = {}) => vi.fn<typeof fetch>(async () => Response.json(body, { status }));

  it("is off without settings and never logs in production", () => {
    expect(createEmailSender({})).toBeNull();
    expect(createEmailSender({ EMAIL_LOG: "1", NODE_ENV: "production" })).toBeNull();
  });

  it("sends the key and tells a refusal from an unknown outcome", async () => {
    const ok = answer(200, { id: "mail-1" });
    expect(await createEmailSender(env, ok)!(email)).toBe("mail-1");
    expect(ok.mock.calls[0][1]?.headers).toMatchObject({ Authorization: "Bearer key", "Idempotency-Key": "k" });
    expect(JSON.parse(String(ok.mock.calls[0][1]?.body))).toMatchObject({ from: env.RESEND_FROM_EMAIL, to: ["a@example.test"] });
    await expect(createEmailSender(env, answer(422))!(email)).rejects.toBeInstanceOf(EmailRejected);
    for (const status of [409, 500]) await expect(createEmailSender(env, answer(status))!(email)).rejects.not.toBeInstanceOf(EmailRejected);
  });
});
