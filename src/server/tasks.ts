import { and, desc, eq, sql } from "drizzle-orm";
import { inventoryItems, inventorySnapshots, staffTasks, users } from "@/db/schema";
import type { Database, Executor } from "@/db/types";
import type { StaffTask } from "@/lib/staff-task-view";
import { formatQty, normalizeQty, type BaseUnit, type InputUnit } from "@/lib/umkm-engine";
import { writeAudit } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import { findReplay, saveReplay } from "./idempotency";
import type { ActorScope } from "./session";
import { INPUT_UNITS, lockOutlet, MAX_STOCK, round4 } from "./stock";
import { hashRequest, isUuid, requireIdempotencyKey, requireText } from "./validate";

const MAX_TASKS = 100;
const numberOrNull = (value: string | null) => (value === null ? null : Number(value));

async function readTasks(ex: Executor, outletId: string, filter: { id?: string; status?: StaffTask["status"] } = {}): Promise<StaffTask[]> {
  const rows = await ex
    .select({ task: staffTasks, name: inventoryItems.name, unit: inventoryItems.baseUnit, stock: inventorySnapshots.stockBaseUnit, completedBy: users.name })
    .from(staffTasks)
    .leftJoin(inventoryItems, eq(inventoryItems.id, staffTasks.inventoryItemId))
    .leftJoin(inventorySnapshots, eq(inventorySnapshots.inventoryItemId, staffTasks.inventoryItemId))
    .leftJoin(users, eq(users.id, staffTasks.completedBy))
    .where(and(eq(staffTasks.outletId, outletId), filter.id ? eq(staffTasks.id, filter.id) : undefined, filter.status ? eq(staffTasks.status, filter.status) : undefined))
    .orderBy(desc(staffTasks.status), desc(sql`coalesce(${staffTasks.completedAt}, ${staffTasks.createdAt})`)) // OPEN before DONE
    .limit(MAX_TASKS);
  return rows.map(({ task, name, unit, stock, completedBy }) => ({
    id: task.id,
    title: task.title,
    status: task.status as StaffTask["status"],
    version: task.version,
    assignedActorId: null,
    createdFrom: task.createdBy ? "OWNER" : "OPS",
    sourceRef: task.episodeId ? { entityType: "stock_episode", id: task.episodeId } : null,
    item: task.inventoryItemId && name && unit ? { itemId: task.inventoryItemId, name, unit: unit as BaseUnit, available: numberOrNull(stock) } : null,
    createdAt: task.createdAt.toISOString(),
    note: task.note,
    observedQty: numberOrNull(task.observedBaseUnit),
    recordedQty: numberOrNull(task.recordedBaseUnit),
    completedAt: task.completedAt?.toISOString() ?? null,
    completedBy,
  }));
}

/** Both roles: the tasks of the session's outlet, open ones first. */
export async function listTasks(db: Database, actor: ActorScope, { status }: { status?: string } = {}): Promise<StaffTask[]> {
  if (status !== undefined && status !== "OPEN" && status !== "DONE") {
    throw new ApiError(400, "INVALID_INPUT", "Status harus OPEN atau DONE.", { fieldErrors: { status: "OPEN atau DONE." } });
  }
  return readTasks(db, actor.outletId, { status });
}

/**
 * OWNER only: a task for the staff of this outlet, optionally about one item. An item has one open check at a time,
 * whoever asked for it; the dispatcher keeps the same rule under the same lock.
 */
export async function createTask(
  db: Database,
  actor: ActorScope,
  input: { title: unknown; itemId?: unknown; idempotencyKey: unknown },
  now = new Date()
): Promise<StaffTask & { replayed: boolean }> {
  if (actor.role !== "OWNER") {
    await writeAudit(db, { actor, action: "TASK_CREATE_DENIED", entityType: "outlet", entityId: actor.outletId });
    throw forbidden();
  }
  const key = requireIdempotencyKey(input.idempotencyKey);
  const title = requireText(input.title, "title", "judul tugas");
  const itemId = input.itemId ?? null;
  if (itemId !== null && !isUuid(itemId)) throw notFound("Bahan");
  const request = { scope: "task_create", key, requestHash: hashRequest({ title, itemId }) };

  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor.outletId);
    const earlier = await findReplay<{ id: string }>(tx, actor.outletId, request);
    if (earlier) return { ...(await readTasks(tx, actor.outletId, { id: earlier.id }))[0], replayed: true };
    if (itemId) {
      const [item] = await tx.select({ id: inventoryItems.id }).from(inventoryItems).where(and(eq(inventoryItems.id, itemId), eq(inventoryItems.outletId, actor.outletId)));
      if (!item) throw notFound("Bahan");
      const [open] = await tx
        .select({ id: staffTasks.id, title: staffTasks.title })
        .from(staffTasks)
        .where(and(eq(staffTasks.outletId, actor.outletId), eq(staffTasks.inventoryItemId, itemId), eq(staffTasks.status, "OPEN")));
      if (open) {
        throw new ApiError(409, "TASK_ALREADY_OPEN", `Bahan ini masih punya tugas terbuka: "${open.title}". Tunggu tugas itu selesai, atau buat tugas tanpa memilih bahan.`, { details: { taskId: open.id } });
      }
    }
    const [{ id }] = await tx
      .insert(staffTasks)
      .values({ outletId: actor.outletId, title, inventoryItemId: itemId, createdBy: actor.userId, createdAt: now })
      .returning({ id: staffTasks.id });
    await writeAudit(tx, { actor, action: "TASK_CREATED", entityType: "staff_task", entityId: id, payload: { name: title } });
    await saveReplay(tx, actor.outletId, request, { id }, now);
    return { ...(await readTasks(tx, actor.outletId, { id }))[0], replayed: false };
  });
}

/**
 * Both roles: records what was found and closes the task. It never changes stock, also when the count differs from the
 * record: that takes a stock correction by the owner, with its own ledger row.
 */
export async function completeTask(
  db: Database,
  actor: ActorScope,
  id: string,
  input: { version: unknown; note: unknown; observedQty?: unknown; unit?: unknown; idempotencyKey: unknown },
  now = new Date()
): Promise<StaffTask & { replayed: boolean }> {
  const key = requireIdempotencyKey(input.idempotencyKey);
  const note = requireText(input.note, "note", "hasil pemeriksaan");
  const { version, unit } = input;
  const observed = input.observedQty ?? null;
  const fieldErrors: Record<string, string> = {};
  if (!Number.isInteger(version)) fieldErrors.version = "Versi tugas wajib disertakan.";
  if (observed !== null && (typeof observed !== "number" || !Number.isFinite(observed) || observed < 0 || observed > MAX_STOCK)) fieldErrors.observedQty = "Hasil hitung harus angka 0 atau lebih.";
  if (observed !== null && !INPUT_UNITS.includes(String(unit))) fieldErrors.unit = "Satuan harus g, kg, ml, L, atau pcs.";
  if (Object.keys(fieldErrors).length) throw new ApiError(400, "INVALID_INPUT", Object.values(fieldErrors)[0], { fieldErrors });
  if (!isUuid(id)) throw notFound("Tugas");
  const request = { scope: "task_complete", key, requestHash: hashRequest({ id: id.toLowerCase(), version, note, observed, unit: observed === null ? null : unit }) };

  return db.transaction(async (tx) => {
    // Stock writes take this lock too, so the recorded balance belongs to the moment of completion.
    await lockOutlet(tx, actor.outletId);
    const [task] = await readTasks(tx, actor.outletId, { id });
    if (!task) throw notFound("Tugas");
    if (await findReplay(tx, actor.outletId, request)) return { ...task, replayed: true };
    if (task.status === "DONE") throw new ApiError(409, "INVALID_STATE", "Tugas ini sudah diselesaikan.", { currentVersion: task.version });
    if (version !== task.version) throw new ApiError(409, "VERSION_CONFLICT", "Tugas sudah berubah. Muat ulang lalu coba lagi.", { currentVersion: task.version });

    let observedQty: number | null = null;
    if (observed !== null) {
      if (!task.item) throw new ApiError(400, "INVALID_INPUT", "Tugas ini tidak terkait bahan, jadi cukup tulis catatannya.", { fieldErrors: { observedQty: "Tidak berlaku." } });
      const qty = normalizeQty(observed as number, unit as InputUnit, task.item.unit);
      if (!qty.ok) throw new ApiError(422, "INCOMPATIBLE_UNIT", `${task.item.name} dicatat dalam ${task.item.unit}, bukan ${unit}.`);
      if (qty.qty > MAX_STOCK) throw new ApiError(400, "INVALID_INPUT", "Hasil hitung melebihi batas yang dapat dicatat.", { fieldErrors: { observedQty: "Terlalu besar." } });
      observedQty = round4(qty.qty);
    }
    const recordedQty = observedQty === null ? null : task.item!.available;
    await tx
      .update(staffTasks)
      .set({
        status: "DONE",
        version: task.version + 1,
        note,
        observedBaseUnit: observedQty === null ? null : String(observedQty),
        recordedBaseUnit: recordedQty === null ? null : String(recordedQty),
        completedBy: actor.userId,
        completedAt: now,
      })
      .where(eq(staffTasks.id, task.id));
    await writeAudit(tx, {
      actor,
      action: "TASK_COMPLETED",
      entityType: "staff_task",
      entityId: task.id,
      payload: { name: task.title, ...(observedQty === null ? {} : { counted: formatQty(observedQty, task.item!.unit) }), note },
    });
    await saveReplay(tx, actor.outletId, request, { id: task.id }, now);
    return { ...(await readTasks(tx, actor.outletId, { id: task.id }))[0], replayed: false };
  });
}
