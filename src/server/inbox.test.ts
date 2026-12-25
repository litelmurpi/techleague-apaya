import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { catalogOffers, inventoryItems, inventorySnapshots, jobArtifacts, jobs, reports } from "@/db/schema";
import type { Database } from "@/db/types";
import type { InboxItem } from "@/lib/inbox-view";
import { approveDraft, createPromoPlan, listDrafts } from "./approvals";
import { createDemoSession, switchDemoRole } from "./demo";
import { dispatchEvents } from "./dispatcher";
import { createHandlers } from "./handlers";
import { listInbox, markInboxSeen } from "./inbox";
import { listReports, startDemoSchedules } from "./reports";
import { sessionCookieHeader, signSession, type ActorScope } from "./session";
import { adjustStock } from "./stock";
import { completeTask, createTask, listTasks } from "./tasks";

let db: Database;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: at(30) }); // code that reads the clock itself is on the same day as the data
  db = await createPgliteDb();
});

let key = 0;
const next = () => `i${++key}`;
const at = (minute: number) => new Date(Date.UTC(2026, 11, 24, 3, minute));

async function scenario() {
  const owner = (await createDemoSession(db, "kedai-kopi-senja", at(0))).actor;
  const staff = (await switchDemoRole(db, owner, "STAFF")).actor;
  const [oat] = await db.select().from(inventoryItems).where(and(eq(inventoryItems.outletId, owner.outletId), eq(inventoryItems.name, "Susu Oat")));
  const [paket] = await db.select().from(catalogOffers).where(and(eq(catalogOffers.outletId, owner.outletId), eq(catalogOffers.name, "Paket Wisuda")));
  const count = async (counted: number, now: Date) => {
    const [stock] = await db.select().from(inventorySnapshots).where(eq(inventorySnapshots.inventoryItemId, oat.id));
    await adjustStock(db, owner, { items: [{ itemId: oat.id, counted, unit: "ml", version: stock.version }], reason: "Hitung fisik", idempotencyKey: next() }, now);
    await dispatchEvents(db, { outletId: owner.outletId, now });
  };
  const plan = (now: Date) => createPromoPlan(db, owner, { offerId: paket.id, targetQty: 50, priceIdr: 22_000, idempotencyKey: next() }, now);
  const inbox = (now: Date) => listInbox(db, owner, now);
  return { owner, staff, oat, count, plan, inbox };
}
const brief = (items: InboxItem[]) => items.map((i) => [i.kind, i.status, i.title]);

describe("owner inbox", () => {
  it("collects shortages, drafts, reports and finished tasks from where they are stored", async () => {
    const s = await scenario();
    expect(await listInbox(db, s.owner, at(0))).toEqual([]);
    await startDemoSchedules(db, s.owner.outletId, at(1));
    await s.count(1_500, at(2));
    const [check] = (await listTasks(db, s.staff)).filter((t) => t.item?.itemId === s.oat.id);
    await completeTask(db, s.staff, check.id, { version: 1, note: "Satu bocor", observedQty: 1_200, unit: "ml", idempotencyKey: next() }, at(3));

    const items = await s.inbox(at(4));
    expect(brief(items)).toEqual([
      ["TASK", "INFO", "Tugas selesai: Periksa stok Susu Oat"],
      ["STOCK", "OPEN", "Susu Oat menipis"],
      ["REPORT", "INFO", "Laporan harian 23 Des 2026"],
    ]);
    expect(items[0].detail).toBe("Dihitung 1,2 L, tercatat 1,5 L · Satu bocor");
    expect(items.every((i) => i.isNew && i.aiSummary === null)).toBe(true);

    await s.count(9_000, at(5));
    expect((await s.inbox(at(6))).find((i) => i.kind === "STOCK")).toMatchObject({ status: "INFO", createdAt: at(2).toISOString(), detail: expect.stringContaining("Sudah aman lagi") });
  });

  it("a draft waits for the owner until it is decided", async () => {
    const s = await scenario();
    await s.plan(at(1));
    const [draft] = await listDrafts(db, s.owner, {}, at(1));
    const waiting = (await s.inbox(at(2))).filter((i) => i.kind === "PO_DRAFT");
    expect(waiting).toMatchObject([{ id: draft.id, status: "OPEN", title: "Draf PO Paket Wisuda", detail: expect.stringContaining("menunggu persetujuan") }]);
    await approveDraft(db, s.owner, draft.id, { idempotencyKey: next(), version: 1 }, at(3));
    expect((await s.inbox(at(4))).filter((i) => i.kind === "PO_DRAFT")).toEqual([]);
  });

  it("only what arrives after the last look is new, and reading never moves back", async () => {
    const s = await scenario();
    const finish = async (title: string, now: Date) => {
      const task = await createTask(db, s.owner, { title, idempotencyKey: next() }, now);
      await completeTask(db, s.staff, task.id, { version: 1, note: "Beres", idempotencyKey: next() }, now);
    };
    await finish("Cek kulkas", at(1));
    await markInboxSeen(db, s.owner, { seenAt: at(1).toISOString() }, at(2));
    await finish("Cek gelas", at(3));
    const news = async () => (await s.inbox(at(9))).filter((i) => i.isNew).map((i) => i.title);
    expect(await news()).toEqual(["Tugas selesai: Cek gelas"]);
    await markInboxSeen(db, s.owner, { seenAt: at(0).toISOString() }, at(4));
    expect(await news()).toEqual(["Tugas selesai: Cek gelas"]);
    // A clock that runs ahead cannot hide what still has to arrive.
    expect(await markInboxSeen(db, s.owner, { seenAt: "2030-01-01T00:00:00Z" }, at(4))).toEqual({ seenAt: at(4).toISOString() });
    await finish("Cek mesin", at(5));
    expect(await news()).toEqual(["Tugas selesai: Cek mesin"]);
    await expect(markInboxSeen(db, s.owner, { seenAt: "kemarin" }, at(6))).rejects.toMatchObject({ status: 400 });
  });

  it("a correction of an old period is news, also with more than twenty newer periods", async () => {
    const s = await scenario();
    await startDemoSchedules(db, s.owner.outletId, at(1));
    const [stored] = await db.select().from(reports).where(eq(reports.outletId, s.owner.outletId));
    const row = { ...stored, id: undefined };
    const day = (n: number) => new Date(Date.UTC(2026, 10, n)).toISOString().slice(0, 10);
    const older = Array.from({ length: 25 }, (_, i) => ({ ...row, periodStart: day(i + 1), periodEndExclusive: day(i + 2), createdAt: at(2) }));
    await db.insert(reports).values(older);
    await markInboxSeen(db, s.owner, { seenAt: at(3).toISOString() }, at(3));
    await db.insert(reports).values({ ...older[0], revision: 2, trigger: "CORRECTION", createdAt: at(4) });

    const items = (await s.inbox(at(5))).filter((i) => i.kind === "REPORT");
    expect(items).toHaveLength(20);
    expect(items[0]).toMatchObject({ title: "Laporan harian 1 Nov 2026", isNew: true, createdAt: at(4).toISOString() });
    expect(items[0].detail).toContain("dihitung ulang");
    expect(items.filter((i) => i.isNew)).toHaveLength(1);
    expect((await s.inbox(at(5))).map((i) => i.id)).toEqual((await s.inbox(at(5))).map((i) => i.id));
    // The report page keeps the order of the periods.
    expect((await listReports(db, s.owner, 3)).map((r) => r.period.from)).toEqual(["2026-12-23", "2026-11-25", "2026-11-24"]);
  });

  it("shows the summary of a finding once a job has written one", async () => {
    const s = await scenario();
    await s.count(1_500, at(1));
    const job = (await db.select().from(jobs).where(eq(jobs.outletId, s.owner.outletId))).find((j) => (j.payloadJson as { itemId?: string }).itemId === s.oat.id)!;
    await db.insert(jobArtifacts).values({
      jobId: job.id, workspaceId: job.workspaceId, outletId: job.outletId, artifactKey: "k", artifactType: "ops_finding", contentJson: { aiSummary: "Pesan hari ini." }, sourceRefs: [],
    });
    expect((await s.inbox(at(2))).find((i) => i.kind === "STOCK")!.aiSummary).toBe("Pesan hari ini.");
  });

  it("AT-09 over HTTP: staff, visitors and other outlets see nothing of it", async () => {
    const s = await scenario();
    const other = await scenario();
    await s.plan(at(1));
    const handlers = createHandlers(async () => db);
    const request = async (actor: ActorScope | null, body?: unknown) =>
      new Request("http://localhost/api/inbox", {
        method: body ? "POST" : "GET",
        headers: {
          "content-type": "application/json",
          ...(actor ? { cookie: sessionCookieHeader(await signSession({ uid: actor.userId, wid: actor.workspaceId, oid: actor.outletId })).split(";")[0] } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    expect((await handlers.inboxList(await request(null))).status).toBe(401);
    expect((await handlers.inboxList(await request(s.staff))).status).toBe(403);
    expect((await handlers.inboxSeen(await request(s.staff, { seenAt: at(1).toISOString() }))).status).toBe(403);
    expect((await handlers.inboxList(await request(s.owner))).status).toBe(200);
    expect(await listInbox(db, other.owner, at(2))).toEqual([]);
  });
});
