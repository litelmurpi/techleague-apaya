import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { auditEvents, inventoryItems, inventorySnapshots, staffTasks, stockMovements } from "@/db/schema";
import type { Database } from "@/db/types";
import type { StaffTask } from "@/lib/staff-task-view";
import { createItem } from "./business-data";
import { createDemoSession, switchDemoRole } from "./demo";
import { dispatchEvents } from "./dispatcher";
import { createHandlers } from "./handlers";
import { sessionCookieHeader, signSession, type ActorScope } from "./session";
import { adjustStock } from "./stock";
import { completeTask, createTask, listTasks } from "./tasks";

let db: Database;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW }); // code that reads the clock itself is on the same day as the data
  db = await createPgliteDb();
});

const NOW = new Date("2026-12-24T03:00:00.000Z");
let key = 0;
const next = () => `t${++key}`;

async function scenario() {
  const owner = (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor;
  const staff = (await switchDemoRole(db, owner, "STAFF")).actor;
  const [oat] = await db.select().from(inventoryItems).where(and(eq(inventoryItems.outletId, owner.outletId), eq(inventoryItems.name, "Susu Oat")));
  const stock = async () => (await db.select().from(inventorySnapshots).where(eq(inventorySnapshots.inventoryItemId, oat.id)))[0];
  /** A corrected count followed by the check of the stock watch. Oat milk is low below about 1,714 ml. */
  const count = async (counted: number) => {
    await adjustStock(db, owner, { items: [{ itemId: oat.id, counted, unit: "ml", version: (await stock()).version }], reason: "Hitung fisik", idempotencyKey: next() }, NOW);
    await dispatchEvents(db, { outletId: owner.outletId, now: NOW });
  };
  /** The demo also has an item without stock, which gets a check of its own. */
  const checks = async (actor: ActorScope, status?: string) => (await listTasks(db, actor, { status })).filter((t) => t.item?.itemId === oat.id);
  return { owner, staff, oat, stock, count, checks };
}

describe("staff tasks", () => {
  it("AT-21: a low item gives one check, the staff member records it and the owner sees the result", async () => {
    const s = await scenario();
    expect(await listTasks(db, s.staff)).toEqual([]);
    await s.count(1_500);
    await s.count(1_400);
    const [task, ...others] = await s.checks(s.staff);
    expect(others).toEqual([]);
    expect(task).toMatchObject({ title: "Periksa stok Susu Oat", status: "OPEN", version: 1, createdFrom: "OPS", sourceRef: { entityType: "stock_episode" }, item: { itemId: s.oat.id, unit: "ml", available: 1_400 } });
    expect(JSON.stringify(task)).not.toMatch(/cost|idr|supplier/i);

    const before = await s.stock();
    const movements = await db.$count(stockMovements, eq(stockMovements.outletId, s.owner.outletId));
    const done = await completeTask(db, s.staff, task.id, { version: 1, note: "Satu kemasan bocor", observedQty: 1.2, unit: "L", idempotencyKey: next() }, NOW);
    expect(done).toMatchObject({ status: "DONE", version: 2, observedQty: 1_200, recordedQty: 1_400, note: "Satu kemasan bocor", completedAt: NOW.toISOString(), replayed: false });
    expect(done.completedBy).toMatch(/^Staf Demo/);
    // A count that differs is news for the owner, not a stock change.
    expect(await s.stock()).toEqual(before);
    expect(await db.$count(stockMovements, eq(stockMovements.outletId, s.owner.outletId))).toBe(movements);

    expect((await s.checks(s.owner, "DONE")).map((t) => t.id)).toEqual([task.id]);
    expect(await s.checks(s.owner, "OPEN")).toEqual([]);
    const [audit] = await db.select().from(auditEvents).where(and(eq(auditEvents.outletId, s.owner.outletId), eq(auditEvents.action, "TASK_COMPLETED")));
    expect(audit).toMatchObject({ actorRole: "STAFF", payloadJson: { name: "Periksa stok Susu Oat", note: "Satu kemasan bocor" } });
  });

  it("a new shortage adds a check only when the earlier one is finished", async () => {
    const s = await scenario();
    await s.count(1_500);
    await s.count(5_000);
    await s.count(1_500); // second episode, first check still open
    const [first, ...others] = await s.checks(s.staff);
    expect(others).toEqual([]);
    await completeTask(db, s.staff, first.id, { version: 1, note: "Sudah dihitung", idempotencyKey: next() }, NOW);
    await s.count(5_000);
    await s.count(1_500);
    expect((await s.checks(s.staff)).map((t) => t.status)).toEqual(["OPEN", "DONE"]);
  });

  it("a task the owner already wrote about the item counts as its check", async () => {
    const s = await scenario();
    const own = await createTask(db, s.owner, { title: "Hitung susu oat", itemId: s.oat.id, idempotencyKey: next() }, NOW);
    await s.count(1_500);
    expect((await s.checks(s.staff)).map((t) => t.id)).toEqual([own.id]);
  });

  it("AT-21: an item with an open check gets no second one from the owner either", async () => {
    const s = await scenario();
    const write = (title: string, itemId?: string) => createTask(db, s.owner, { title, itemId, idempotencyKey: next() }, NOW);
    await s.count(1_500);
    const [check] = await s.checks(s.staff);
    await expect(write("Hitung susu oat", s.oat.id)).rejects.toMatchObject({ status: 409, code: "TASK_ALREADY_OPEN", extra: { details: { taskId: check.id } } });
    expect(await s.checks(s.staff)).toHaveLength(1);
    expect((await write("Rapikan rak susu")).item).toBeNull(); // other work is not held up
    // Two at once: one of them wins.
    await completeTask(db, s.staff, check.id, { version: 1, note: "Sudah dihitung", idempotencyKey: next() }, NOW);
    const both = await Promise.allSettled([write("Hitung lagi", s.oat.id), write("Hitung susu", s.oat.id)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await s.checks(s.staff, "OPEN")).toHaveLength(1);
  });

  it("an item whose stock was never recorded gets one check, also after it is finished", async () => {
    const s = await scenario();
    await createItem(db, s.owner, { name: "Bubuk Cokelat", kind: "RAW_MATERIAL", unit: "g" });
    await s.count(4_800);
    const about = async () => (await listTasks(db, s.staff)).filter((t) => t.item?.name === "Bubuk Cokelat");
    const [check, ...others] = await about();
    expect(others).toEqual([]);
    expect(check).toMatchObject({ createdFrom: "OPS", sourceRef: null, item: { available: null } });
    expect(await completeTask(db, s.staff, check.id, { version: 1, note: "Satu kantong utuh", observedQty: 1, unit: "kg", idempotencyKey: next() }, NOW)).toMatchObject({ observedQty: 1_000, recordedQty: null });
    await s.count(4_700);
    expect(await about()).toHaveLength(1);
  });

  it("completing is safe to repeat, and only the first of two people closes the task", async () => {
    const s = await scenario();
    const task = await createTask(db, s.owner, { title: "Cek kiriman gelas", idempotencyKey: next() }, NOW);
    expect(task).toMatchObject({ createdFrom: "OWNER", item: null, sourceRef: null });
    const request = { version: 1, note: "Lengkap, 100 gelas", idempotencyKey: next() };
    await completeTask(db, s.staff, task.id, request, NOW);
    expect(await completeTask(db, s.staff, task.id, request, NOW)).toMatchObject({ status: "DONE", version: 2, replayed: true });
    await expect(completeTask(db, s.staff, task.id, { ...request, note: "Kurang 10" }, NOW)).rejects.toMatchObject({ status: 409, code: "IDEMPOTENCY_CONFLICT" });
    await expect(completeTask(db, s.owner, task.id, { version: 1, note: "Beres", idempotencyKey: next() }, NOW)).rejects.toMatchObject({ status: 409, code: "INVALID_STATE" });
    expect((await listTasks(db, s.owner))[0].note).toBe("Lengkap, 100 gelas");
  });

  it("refuses incomplete or impossible results and leaves the task open", async () => {
    const s = await scenario();
    const check = await createTask(db, s.owner, { title: "Hitung susu oat", itemId: s.oat.id, idempotencyKey: next() }, NOW);
    const plain = await createTask(db, s.owner, { title: "Lap mesin kopi", idempotencyKey: next() }, NOW);
    const attempt = (id: string, change: object) => completeTask(db, s.staff, id, { version: 1, note: "Sudah dicek", idempotencyKey: next(), ...change }, NOW);
    await expect(attempt(check.id, { note: " " })).rejects.toMatchObject({ status: 400, extra: { fieldErrors: { note: expect.any(String) } } });
    await expect(attempt(check.id, { version: undefined })).rejects.toMatchObject({ status: 400 });
    await expect(attempt(check.id, { version: 9 })).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });
    await expect(attempt(check.id, { observedQty: -1, unit: "ml" })).rejects.toMatchObject({ status: 400 });
    await expect(attempt(check.id, { observedQty: 5 })).rejects.toMatchObject({ status: 400, extra: { fieldErrors: { unit: expect.any(String) } } });
    await expect(attempt(check.id, { observedQty: 5, unit: "kg" })).rejects.toMatchObject({ status: 422, code: "INCOMPATIBLE_UNIT" });
    await expect(attempt(plain.id, { observedQty: 5, unit: "pcs" })).rejects.toMatchObject({ status: 400 });
    expect((await listTasks(db, s.staff, { status: "OPEN" })).length).toBe(2);
    expect(await attempt(check.id, { observedQty: 0, unit: "L" })).toMatchObject({ observedQty: 0 }); // an empty shelf is a result
  });

  it("creating is safe to repeat and stays inside the outlet", async () => {
    const s = await scenario();
    const other = await scenario();
    const request = { title: "Hitung susu oat", itemId: s.oat.id, idempotencyKey: next() };
    const first = await createTask(db, s.owner, request, NOW);
    expect(await createTask(db, s.owner, request, NOW)).toMatchObject({ id: first.id, replayed: true });
    expect(await db.$count(staffTasks, eq(staffTasks.outletId, s.owner.outletId))).toBe(1);
    await expect(createTask(db, s.owner, { ...request, title: "Lain" }, NOW)).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(createTask(db, s.owner, { title: "Hitung susu", itemId: other.oat.id, idempotencyKey: next() }, NOW)).rejects.toMatchObject({ status: 404 });
    await expect(completeTask(db, other.staff, first.id, { version: 1, note: "Bukan outlet saya", idempotencyKey: next() }, NOW)).rejects.toMatchObject({ status: 404 });
    expect(await listTasks(db, other.owner)).toEqual([]);
  });

  it("AT-09 over HTTP: staff may complete a task but not create one, and nobody gets in without a session", async () => {
    const s = await scenario();
    const handlers = createHandlers(async () => db);
    const request = async (actor: ActorScope | null, body?: unknown) =>
      new Request("http://localhost/api/tasks", {
        method: body ? "POST" : "GET",
        headers: {
          "content-type": "application/json",
          "idempotency-key": next(),
          ...(actor ? { cookie: sessionCookieHeader(await signSession({ uid: actor.userId, wid: actor.workspaceId, oid: actor.outletId })).split(";")[0] } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    expect((await handlers.tasksList(await request(null))).status).toBe(401);
    expect((await handlers.taskCreate(await request(s.staff, { title: "Tugas sendiri" }))).status).toBe(403);
    expect(await db.$count(auditEvents, and(eq(auditEvents.outletId, s.owner.outletId), eq(auditEvents.action, "TASK_CREATE_DENIED")))).toBe(1);
    const created = await handlers.taskCreate(await request(s.owner, { title: "Cek suhu kulkas" }));
    expect(created.status).toBe(201);
    const { data } = (await created.json()) as { data: StaffTask };
    const listed = await handlers.tasksList(await request(s.staff));
    expect(((await listed.json()) as { data: { items: StaffTask[] } }).data.items.map((t) => t.id)).toEqual([data.id]);
    expect((await handlers.taskComplete(await request(s.staff, { version: 1, note: "4 derajat" }), { id: data.id })).status).toBe(200);
  });
});
