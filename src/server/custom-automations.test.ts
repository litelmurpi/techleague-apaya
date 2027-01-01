import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { auditEvents, catalogOffers, customAutomationRuns, customAutomations, inventoryItems, inventorySnapshots, poDrafts, promoPlans, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { approveDraft, listDrafts } from "./approvals";
import { createCustomAutomation, deleteCustomAutomation, listCustomAutomations, nextCustomSlot, runCustomAutomationNow, runCustomAutomations, updateCustomAutomation } from "./custom-automations";
import { createDemoSession, switchDemoRole } from "./demo";
import { ApiError } from "./errors";
import { createHandlers } from "./handlers";
import { listInbox } from "./inbox";
import { signSession } from "./session";
import { listOpenOrders, receiveStock } from "./stock";

let db: Database;
beforeAll(async () => {
  db = await createPgliteDb();
});
afterEach(() => vi.unstubAllEnvs());

const NOW = new Date("2026-12-24T03:00:00.000Z"); // Thursday 24 Dec 10.00 WIB
const wib = (date: string, time: string) => new Date(`${date}T${time}:00+07:00`);
const refusal = (promise: Promise<unknown>) => promise.then(() => null, (e: ApiError) => [e.status, e.code]);
let key = 0;
const nextKey = () => `k${++key}`;

async function scenario() {
  const owner = (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor;
  const staff = (await switchDemoRole(db, owner, "STAFF")).actor;
  await db.update(workspaces).set({ expiresAt: null }).where(eq(workspaces.id, owner.workspaceId)); // these tests run for days
  const [offer] = await db.select().from(catalogOffers).where(and(eq(catalogOffers.outletId, owner.outletId), eq(catalogOffers.name, "Paket Wisuda")));
  const base = { name: "Tugas uji", cadence: "daily", time: "21:00" };
  const create = (body: Record<string, unknown>, now = NOW) => createCustomAutomation(db, owner, { ...base, ...body }, nextKey(), now);
  const stock = (body: Record<string, unknown> = {}) => create({ kind: "STOCK", offerId: offer.id, targetQty: 50, priceIdr: 25_000, ...body });
  const runNow = (id: string, now = NOW) => runCustomAutomationNow(db, owner, id, nextKey(), now);
  const schedule = (now: Date) => runCustomAutomations(db, { outletId: owner.outletId, now });
  const runs = async () => (await listCustomAutomations(db, owner)).runs;
  const drafts = () => db.select().from(poDrafts).where(eq(poDrafts.outletId, owner.outletId));
  return { owner, staff, offer, base, create, stock, runNow, schedule, runs, drafts };
}

describe("slots", () => {
  const next = (cadence: "daily" | "weekdays" | "weekly" | "monthly", after: Date, days: number[] | null = null, zone = "Asia/Jakarta") =>
    nextCustomSlot({ cadence, days, time: "08:30" }, zone, after).toISOString();

  it("follows the cadence on the clock of the outlet", () => {
    expect(next("daily", wib("2026-12-24", "08:29"))).toBe(wib("2026-12-24", "08:30").toISOString());
    expect(next("daily", wib("2026-12-24", "08:30"))).toBe(wib("2026-12-25", "08:30").toISOString());
    expect(next("weekdays", wib("2026-12-25", "09:00"))).toBe(wib("2026-12-28", "08:30").toISOString()); // Friday to Monday
    expect(next("weekly", NOW)).toBe(wib("2026-12-28", "08:30").toISOString());
    expect(next("monthly", NOW)).toBe(wib("2027-01-01", "08:30").toISOString());
    expect(next("daily", wib("2026-12-24", "00:30"), null, "Asia/Jayapura")).toBe("2026-12-23T23:30:00.000Z");
  });

  it("lets chosen days replace the cadence", () => {
    expect(next("daily", NOW, [0, 6])).toBe(wib("2026-12-26", "08:30").toISOString());
    expect(next("monthly", NOW, [3])).toBe(wib("2026-12-30", "08:30").toISOString());
  });
});

describe("settings", () => {
  it("keeps only the fields of the kind", async () => {
    const { create, offer } = await scenario();
    const note = await create({ kind: "NOTE", note: "  Beli gas  ", offerId: offer.id, targetQty: 5, priceIdr: 5, days: [5, 1, 5] });
    expect(note).toMatchObject({ kind: "NOTE", note: "Beli gas", offerId: null, targetQty: null, priceIdr: null, days: [1, 5], enabled: true, version: 1, replayed: false });
    expect(note.nextDueAt).toBe(wib("2026-12-25", "21:00").toISOString());
  });

  it("refuses what it cannot keep", async () => {
    const { create, offer } = await scenario();
    const other = await scenario();
    const bad: Record<string, unknown>[] = [
      { kind: "POSTER" }, { kind: "NOTE" }, { kind: "NOTE", note: "x".repeat(1001) }, { kind: "REPORT", name: "ab" }, { kind: "REPORT", cadence: "hourly" },
      { kind: "REPORT", days: [] }, { kind: "REPORT", days: [7] }, { kind: "REPORT", days: "1" }, { kind: "REPORT", time: "06:59" }, { kind: "REPORT", time: "23:01" }, { kind: "REPORT", time: "8:00" },
      { kind: "STOCK", offerId: offer.id, priceIdr: 25_000 }, { kind: "STOCK", offerId: offer.id, priceIdr: 25_000, targetQty: 1.5 }, { kind: "MARGIN", offerId: offer.id, priceIdr: 0 }, { kind: "MARGIN", priceIdr: 5 },
      { kind: "REPORT", email: ["a@contoh.test"] },
    ];
    for (const body of bad) expect(await refusal(create(body)), JSON.stringify(body)).toEqual([400, "INVALID_INPUT"]);
    expect(await refusal(create({ kind: "MARGIN", offerId: other.offer.id, priceIdr: 25_000 }))).toEqual([404, "NOT_FOUND"]);
  });

  it("makes one task per key and at most twenty", async () => {
    const { owner, base } = await scenario();
    const send = (k: string, name = "Laporan") => createCustomAutomation(db, owner, { ...base, kind: "REPORT", name }, k, NOW);
    const [a, b] = [await send("same"), await send("same")];
    expect([b.id, b.replayed]).toEqual([a.id, true]);
    expect(await refusal(send("same", "Lain"))).toEqual([409, "IDEMPOTENCY_CONFLICT"]);
    for (let i = 1; i < 20; i++) await send(nextKey());
    expect(await refusal(send(nextKey()))).toEqual([409, "AUTOMATION_LIMIT"]);
  });

  it("changes, pauses and removes by version", async () => {
    const { owner, create, schedule, runs } = await scenario();
    const task = await create({ kind: "NOTE", note: "Beli gas" });
    const patch = (body: Record<string, unknown>) => updateCustomAutomation(db, owner, task.id, body, NOW);
    expect(await patch({ version: 1, time: "12:00" })).toMatchObject({ time: "12:00", note: "Beli gas", version: 2, nextDueAt: wib("2026-12-24", "12:00").toISOString() });
    expect(await refusal(patch({ version: 1, enabled: false }))).toEqual([409, "VERSION_CONFLICT"]);
    expect(await refusal(patch({ version: 2, time: "03:00" }))).toEqual([400, "INVALID_INPUT"]);
    expect(await patch({ version: 2, enabled: false })).toMatchObject({ enabled: false, nextDueAt: null });
    expect(await schedule(wib("2026-12-26", "12:00"))).toMatchObject({ automationsRun: 0 });
    // Switched on again it does not make up for the time it was off.
    await updateCustomAutomation(db, owner, task.id, { version: 3, enabled: true }, wib("2026-12-26", "13:00"));
    expect(await schedule(wib("2026-12-26", "13:01"))).toMatchObject({ automationsRun: 0 });
    expect(await runs()).toEqual([]);
    await deleteCustomAutomation(db, owner, task.id);
    expect(await refusal(deleteCustomAutomation(db, owner, task.id))).toEqual([404, "NOT_FOUND"]);
  });

  it("is for the owner of the outlet only", async () => {
    const { owner, staff, base, create } = await scenario();
    const other = await scenario();
    const task = await create({ kind: "REPORT" });
    const FORBIDDEN = [403, "FORBIDDEN"];
    expect(await refusal(listCustomAutomations(db, staff))).toEqual(FORBIDDEN);
    expect(await refusal(createCustomAutomation(db, staff, { ...base, kind: "REPORT" }, nextKey(), NOW))).toEqual(FORBIDDEN);
    expect(await refusal(updateCustomAutomation(db, staff, task.id, { version: 1, enabled: false }, NOW))).toEqual(FORBIDDEN);
    expect(await refusal(runCustomAutomationNow(db, staff, task.id, nextKey(), NOW))).toEqual(FORBIDDEN);
    expect(await refusal(deleteCustomAutomation(db, staff, task.id))).toEqual(FORBIDDEN);
    const denied = await db.select().from(auditEvents).where(and(eq(auditEvents.outletId, owner.outletId), eq(auditEvents.actorRole, "STAFF")));
    expect(denied.map((d) => d.action).sort()).toEqual(["AUTOMATION_CREATE_DENIED", "AUTOMATION_DELETE_DENIED", "AUTOMATION_RUN_DENIED", "AUTOMATION_UPDATE_DENIED"]);

    const NOT_FOUND = [404, "NOT_FOUND"];
    expect(await refusal(updateCustomAutomation(db, other.owner, task.id, { version: 1, enabled: false }, NOW))).toEqual(NOT_FOUND);
    expect(await refusal(runCustomAutomationNow(db, other.owner, task.id, nextKey(), NOW))).toEqual(NOT_FOUND);
    expect(await refusal(deleteCustomAutomation(db, other.owner, task.id))).toEqual(NOT_FOUND);
    expect((await listCustomAutomations(db, other.owner)).items).toEqual([]);
  });
});

describe("running", () => {
  it("runs a slot once, also when the scheduler calls twice at the same time", async () => {
    const { create, schedule, runs } = await scenario();
    await create({ kind: "NOTE", note: "Beli gas" });
    expect(await schedule(wib("2026-12-24", "20:59"))).toMatchObject({ automationsRun: 0 });
    const at = wib("2026-12-24", "21:00");
    const both = await Promise.all([schedule(at), schedule(at)]);
    expect(both.reduce((n, r) => n + r.automationsRun, 0)).toBe(1);
    expect(await runs()).toMatchObject([{ trigger: "SCHEDULE", slotAt: at.toISOString(), status: "SENT", summary: "Beli gas" }]);
  });

  it("runs only the latest of the slots it missed", async () => {
    const { create, schedule, runs } = await scenario();
    const task = await create({ kind: "NOTE", note: "Beli gas" });
    expect(await schedule(wib("2026-12-28", "07:00"))).toMatchObject({ automationsRun: 1 });
    expect((await runs()).map((r) => r.slotAt)).toEqual([wib("2026-12-27", "21:00").toISOString()]);
    const [row] = await db.select().from(customAutomations).where(eq(customAutomations.id, task.id));
    expect(row.nextDueAt).toEqual(wib("2026-12-28", "21:00"));
  });

  it("keeps the other tasks going when one fails", async () => {
    const { create, stock, schedule, runs } = await scenario();
    const broken = await stock();
    await db.update(customAutomations).set({ targetQty: -1 }).where(eq(customAutomations.id, broken.id));
    await create({ kind: "NOTE", note: "Beli gas" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await schedule(wib("2026-12-24", "21:00"))).toEqual({ automationsRun: 1, failedAutomations: 1 });
    log.mockRestore();
    expect((await runs()).map((r) => r.summary)).toEqual(["Beli gas"]);
  });

  it("pauses and repairs a task that fails, and pausing runs nothing", async () => {
    const { owner, create, stock, runs, drafts } = await scenario();
    const late = wib("2026-12-24", "22:00");
    const patch = (id: string, body: Record<string, unknown>) => updateCustomAutomation(db, owner, id, body, late);
    const [paused, repaired, healthy] = [await stock(), await stock(), await create({ kind: "NOTE", note: "Beli gas" })];
    for (const { id } of [paused, repaired]) await db.update(customAutomations).set({ targetQty: -1 }).where(eq(customAutomations.id, id));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await patch(paused.id, { version: 1, enabled: false })).toMatchObject({ enabled: false, nextDueAt: null });
    expect(await patch(repaired.id, { version: 1, targetQty: 10 })).toMatchObject({ targetQty: 10, version: 2, nextDueAt: wib("2026-12-25", "21:00").toISOString() });
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
    await patch(healthy.id, { version: 1, enabled: false });
    expect([await runs(), await drafts()]).toEqual([[], []]);
  });

  it("still runs a passed slot as planned when the task is changed afterwards", async () => {
    const { owner, create, runs } = await scenario();
    const task = await create({ kind: "NOTE", note: "Beli gas" });
    await updateCustomAutomation(db, owner, task.id, { version: 1, note: "Beli galon" }, wib("2026-12-24", "22:00"));
    expect((await runs()).map((r) => r.summary)).toEqual(["Beli gas"]);
  });

  it("runs by hand once per key, without moving the schedule, also while paused", async () => {
    const { owner, create, runs } = await scenario();
    const task = await create({ kind: "NOTE", note: "Beli gas" });
    await updateCustomAutomation(db, owner, task.id, { version: 1, enabled: false }, NOW);
    const send = () => runCustomAutomationNow(db, owner, task.id, "once", NOW);
    const [a, b] = [await send(), await send()];
    expect(a).toMatchObject({ trigger: "MANUAL", slotAt: null, replayed: false });
    expect(b).toEqual({ ...a, replayed: true });
    expect(await runs()).toHaveLength(1);
  });
});

describe("what a task reports", () => {
  it("gives the sales of yesterday, seven days or last month", async () => {
    const { create, runNow } = await scenario();
    const summary = async (cadence: string) => (await runNow((await create({ kind: "REPORT", cadence })).id)).summary;
    expect(await summary("daily")).toMatch(/^Omzet 23 Des 2026 Rp[\d.]+, laba kotor Rp[\d.]+, dari \d+ porsi dan \d+ transaksi\. Paling laris .+, \d+ porsi\.$/);
    expect(await summary("weekly")).toMatch(/17.*23 Des 2026/);
    expect(await summary("monthly")).toMatch(/Nov 2026/);
  });

  it("checks the margin at the price of the task", async () => {
    const { create, offer, runNow } = await scenario();
    const at = async (priceIdr: number) => (await runNow((await create({ kind: "MARGIN", offerId: offer.id, priceIdr })).id)).summary;
    expect(await at(25_000)).toContain("Masih memenuhi batas");
    expect(await at(15_000)).toMatch(/Di bawah batas .+, harga paling rendah Rp/);
    await db.update(catalogOffers).set({ isActive: false }).where(eq(catalogOffers.id, offer.id));
    expect(await at(25_000)).toBe("Paket Wisuda sedang nonaktif. Aktifkan dulu di Data Usaha.");
  });

  it("prepares pending drafts once, then points to them, then to the order", async () => {
    const { owner, stock, schedule, runs, drafts, create, runNow } = await scenario();
    await stock();
    const reminder = await create({ kind: "DRAFTS", cadence: "monthly" });
    expect((await runNow(reminder.id)).summary).toBe("Tidak ada draf PO yang menunggu keputusanmu.");

    await schedule(wib("2026-12-24", "21:00"));
    const made = await drafts();
    expect(made.length).toBeGreaterThan(0);
    expect(made.every((d) => d.status === "PENDING" && d.decidedAt === null)).toBe(true); // nothing is approved by itself
    expect((await runs())[0]).toMatchObject({ status: "DRAFTED", draftIds: made.map((d) => d.id) });
    const [created] = await db.select().from(auditEvents).where(and(eq(auditEvents.outletId, owner.outletId), eq(auditEvents.action, "PLAN_CREATED")));
    expect(created).toMatchObject({ actorRole: "SYSTEM", actorId: null });
    expect((await runNow(reminder.id, wib("2026-12-24", "21:30"))).summary).toBe(`Draf PO: ${made.length} menunggu persetujuan.`);

    // The next evening they are past their 24 hours but still undecided.
    await schedule(wib("2026-12-25", "21:30"));
    expect((await runs())[0]).toMatchObject({ status: "LINKED" });
    expect(await drafts()).toHaveLength(made.length);
  });

  it("does not order again what is on its way", async () => {
    const { owner, staff, stock, runNow, drafts } = await scenario();
    const task = await stock();
    await runNow(task.id);
    for (const d of await listDrafts(db, owner, { status: "PENDING" }, NOW)) await approveDraft(db, owner, d.id, { idempotencyKey: nextKey(), version: d.planVersion }, NOW);
    const before = (await drafts()).length;
    const again = await runNow(task.id);
    expect(again).toMatchObject({ status: "LINKED", draftIds: [] });
    expect(again.summary).toContain("Sudah dipesan di");
    // No draft is open any more, so the run itself has to tell the owner.
    expect((await listInbox(db, owner, NOW)).filter((e) => e.kind === "AUTOMATION" || e.kind === "PO_DRAFT")).toMatchObject([{ kind: "AUTOMATION", id: again.id, detail: again.summary }]);
    expect(await drafts()).toHaveLength(before);
    for (const o of (await listOpenOrders(db, staff)).items) {
      await receiveStock(db, staff, { poRef: o.poRef, items: o.lines.map((l) => ({ itemId: l.itemId, qty: l.remaining, unit: l.unit })), reason: "Barang datang", idempotencyKey: nextKey() }, NOW);
    }
    expect((await runNow(task.id)).summary).toBe("Stok cukup untuk 50 porsi Paket Wisuda.");
  });

  it("never makes drafts below the margin, without stock on record, or next to an open plan", async () => {
    const { owner, stock, runNow, drafts, offer } = await scenario();
    expect((await runNow((await stock({ priceIdr: 15_000 })).id)).summary).toContain("Draf PO tidak dibuat karena margin");
    const task = await stock();
    await db.insert(promoPlans).values({ outletId: owner.outletId, title: "Terbuka", offerId: offer.id, targetQty: 1, proposedPriceIdr: 25_000, hppIdr: 1, marginPct: "50", status: "READY" });
    expect((await runNow(task.id)).summary).toContain("masih ada rencana Paket Wisuda yang terbuka");
    const items = await db.select({ id: inventoryItems.id }).from(inventoryItems).where(eq(inventoryItems.outletId, owner.outletId));
    for (const { id } of items) await db.update(inventorySnapshots).set({ stockBaseUnit: null }).where(eq(inventorySnapshots.inventoryItemId, id));
    expect((await runNow(task.id)).summary).toContain("isi dulu stok");
    expect(await drafts()).toEqual([]);
  });

  it("keeps the drafts when the task is removed", async () => {
    const { owner, stock, runNow, drafts } = await scenario();
    const task = await stock();
    await runNow(task.id);
    const before = (await drafts()).length;
    await deleteCustomAutomation(db, owner, task.id);
    expect(await drafts()).toHaveLength(before);
    expect(await db.select().from(customAutomationRuns).where(eq(customAutomationRuns.automationId, task.id))).toEqual([]);
  });

  it("shows results in the inbox, but a draft only once", async () => {
    const { owner, create, stock, runNow } = await scenario();
    await runNow((await create({ kind: "NOTE", name: "Gas", note: "Beli gas" })).id);
    await runNow((await stock()).id);
    const inbox = await listInbox(db, owner, NOW);
    expect(inbox.filter((e) => e.kind === "AUTOMATION")).toMatchObject([{ title: "Gas", detail: "Beli gas", status: "INFO", isNew: true }]);
    expect(inbox.some((e) => e.kind === "PO_DRAFT")).toBe(true);
    const again = await runNow((await stock()).id); // points to that draft
    expect(again).toMatchObject({ status: "LINKED", draftIds: [expect.any(String)] });
    expect((await listInbox(db, owner, NOW)).filter((e) => e.kind === "AUTOMATION")).toHaveLength(1);
  });

  it("says when a task ran long after its hour", async () => {
    const { owner, create, schedule } = await scenario();
    await create({ kind: "NOTE", name: "Gas", note: "Beli gas", time: "21:00" });
    const details = async () => (await listInbox(db, owner, NOW)).filter((e) => e.kind === "AUTOMATION").map((e) => e.detail);
    await schedule(wib("2026-12-24", "21:05"));
    expect(await details()).toEqual(["Beli gas"]);
    await schedule(wib("2026-12-26", "07:00"));
    expect((await details())[0]).toMatch(/^Beli gas · dijadwalkan 25 Des.*21\.00\.00 WIB, dijalankan 26 Des.*07\.00\.00 WIB$/);
  });
});

describe("over HTTP", () => {
  it("creates, runs and lists for the owner, and runs from the scheduler", async () => {
    vi.stubEnv("CRON_SECRET", "test-secret");
    const { owner, staff, base } = await scenario();
    const handlers = createHandlers(async () => db);
    const call = async (role: typeof owner, method: string, path: string, body?: unknown) =>
      new Request(`http://localhost${path}`, {
        method,
        headers: { cookie: `aihq_session=${await signSession({ uid: role.userId, wid: role.workspaceId, oid: role.outletId })}`, origin: "http://localhost", host: "localhost", "idempotency-key": nextKey(), "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const body = { ...base, kind: "NOTE", note: "Beli gas" };
    expect((await handlers.customAutomationCreate(await call(staff, "POST", "/api/custom-automations", body))).status).toBe(403);
    const created = await handlers.customAutomationCreate(await call(owner, "POST", "/api/custom-automations", body));
    expect(created.status).toBe(201);
    const { data } = await created.json();
    expect((await handlers.customAutomationRun(await call(owner, "POST", `/api/custom-automations/${data.id}/run`), { id: data.id })).status).toBe(201);
    const list = await (await handlers.customAutomationsList(await call(owner, "GET", "/api/custom-automations"))).json();
    expect([list.data.items.length, list.data.runs.length]).toEqual([1, 1]);

    await db.update(customAutomations).set({ nextDueAt: new Date(Date.now() - 1000) }).where(eq(customAutomations.id, data.id));
    const cron = await handlers.cronDispatch(new Request("http://localhost/api/cron/dispatch", { headers: { authorization: "Bearer test-secret" } }));
    expect((await cron.json()).data.automationsRun).toBeGreaterThanOrEqual(1);
    expect((await handlers.customAutomationDelete(await call(owner, "DELETE", `/api/custom-automations/${data.id}`), { id: data.id })).status).toBe(200);
  });
});
