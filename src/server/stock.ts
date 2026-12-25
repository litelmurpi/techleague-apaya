import { and, asc, desc, eq, inArray, isNotNull, sum } from "drizzle-orm";
import {
  businessEvents,
  inventoryItems,
  inventorySnapshots,
  outlets,
  poDrafts,
  purchaseOrders,
  stockMovements,
  stockOperations,
} from "@/db/schema";
import type { Database, Executor, Tx } from "@/db/types";
import { normalizeQty, type BaseUnit, type InputUnit, type ItemKind } from "@/lib/umkm-engine";
import { writeAudit } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import type { ActorScope } from "./session";
import { hashRequest, idempotencyConflict, isUuid, requireIdempotencyKey, requireReason } from "./validate";

export type MovementKind = "SALE" | "VOID" | "RECEIPT" | "ADJUSTMENT";
export type OperationalStock = {
  itemId: string;
  name: string;
  unit: BaseUnit;
  /** null = never counted, distinct from 0. */
  available: number | null;
  asOf: string;
  version: number;
};
/** What only the OWNER sees. `itemVersion` counts Data Usaha edits; `version` belongs to the stock balance. */
export type OwnerStock = OperationalStock & { unitCostIdr: number | null; kind: ItemKind; isPerishable: boolean; itemVersion: number };
export type StockMovementResult = { operationId: string; movementIds: string[]; stock: OperationalStock[]; replayed: boolean };

/** Stock columns are numeric(12,4); rounding here keeps float noise (0.1 + 0.2) out of the ledger. */
export const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
export const MAX_STOCK = 99_999_999;
const MAX_ITEMS = 100;

/** The outlet row is the mutex shared with PO approval: every stock write takes it before reading anything. */
export async function lockOutlet(tx: Tx, outletId: string): Promise<void> {
  await tx.select({ id: outlets.id }).from(outlets).where(eq(outlets.id, outletId)).for("update");
}

/**
 * Applies signed quantities to the stock balance and appends one ledger row per item. The only code that changes stock.
 * Every item is checked before the first write, and the caller must hold the outlet lock.
 */
export async function applyMovements(
  tx: Tx,
  input: {
    actor: ActorScope;
    kind: MovementKind;
    deltas: ReadonlyMap<string, number>;
    saleId?: string;
    operationId?: string;
    /** A physical count may set the first balance of an item that was never counted. */
    counted?: boolean;
    now: Date;
  }
): Promise<string[]> {
  const { actor, kind, deltas, now } = input;
  const itemIds = [...deltas.keys()];
  const rows = await tx
    .select({ item: inventoryItems, snapshot: inventorySnapshots })
    .from(inventoryItems)
    .leftJoin(inventorySnapshots, eq(inventorySnapshots.inventoryItemId, inventoryItems.id))
    .where(and(eq(inventoryItems.outletId, actor.outletId), inArray(inventoryItems.id, itemIds)));
  if (rows.length !== itemIds.length) throw notFound("Bahan");

  const unknown = rows.filter((r) => r.snapshot === null || (r.snapshot.stockBaseUnit === null && !input.counted));
  if (unknown.length > 0) {
    throw new ApiError(422, "STOCK_UNKNOWN", `Stok belum diisi: ${unknown.map((r) => r.item.name).join(", ")}.`, {
      details: { items: unknown.map((r) => ({ itemId: r.item.id, name: r.item.name })) },
    });
  }

  const changes = rows.map(({ item, snapshot }) => {
    const before = Number(snapshot!.stockBaseUnit ?? 0);
    const delta = round4(deltas.get(item.id)!);
    return { item, snapshot: snapshot!, before, delta, after: round4(before + delta) };
  });
  const short = changes.filter((c) => c.after < 0);
  if (short.length > 0) {
    throw new ApiError(409, "INSUFFICIENT_STOCK", `Stok tidak cukup: ${short.map((c) => c.item.name).join(", ")}.`, {
      details: {
        items: short.map((c) => ({ itemId: c.item.id, name: c.item.name, unit: c.item.baseUnit, needed: -c.delta, available: c.before })),
      },
    });
  }
  if (changes.some((c) => c.after > MAX_STOCK)) {
    throw new ApiError(400, "INVALID_INPUT", "Jumlah stok melebihi batas yang dapat dicatat.");
  }

  const ids: string[] = [];
  for (const c of changes) {
    await tx
      .update(inventorySnapshots)
      .set({ stockBaseUnit: c.after.toFixed(4), version: c.snapshot.version + 1, updatedAt: now })
      .where(eq(inventorySnapshots.id, c.snapshot.id));
    const [row] = await tx
      .insert(stockMovements)
      .values({
        outletId: actor.outletId,
        inventoryItemId: c.item.id,
        kind,
        deltaBaseUnit: c.delta.toFixed(4),
        balanceAfter: c.after.toFixed(4),
        saleId: input.saleId ?? null,
        operationId: input.operationId ?? null,
        actorId: actor.userId,
        createdAt: now,
      })
      .returning({ id: stockMovements.id });
    ids.push(row.id);
  }
  return ids;
}

/** Outbox row in the same transaction as the change; the dispatcher only ever sees committed events. */
export async function emitEvent(
  tx: Tx,
  actor: ActorScope,
  event: { type: string; entityType: string; entityId: string; entityVersion: number; now: Date }
): Promise<void> {
  await tx.insert(businessEvents).values({
    workspaceId: actor.workspaceId,
    outletId: actor.outletId,
    type: event.type,
    entityType: event.entityType,
    entityId: event.entityId,
    entityVersion: event.entityVersion,
    occurredAt: event.now,
  });
}

async function readStock(ex: Executor, outletId: string, itemIds?: string[]) {
  const rows = await ex
    .select({ item: inventoryItems, snapshot: inventorySnapshots })
    .from(inventoryItems)
    .leftJoin(inventorySnapshots, eq(inventorySnapshots.inventoryItemId, inventoryItems.id))
    .where(and(eq(inventoryItems.outletId, outletId), itemIds ? inArray(inventoryItems.id, itemIds) : undefined))
    .orderBy(inventoryItems.name);
  return rows.map(({ item, snapshot }) => ({
    owner: {
      unitCostIdr: item.unitCostIdr === null ? null : Number(item.unitCostIdr),
      kind: item.itemKind as ItemKind,
      isPerishable: item.isPerishable,
      itemVersion: item.version,
    },
    stock: {
      itemId: item.id,
      name: item.name,
      unit: item.baseUnit as BaseUnit,
      available: snapshot?.stockBaseUnit == null ? null : Number(snapshot.stockBaseUnit),
      asOf: (snapshot?.updatedAt ?? item.updatedAt).toISOString(),
      version: snapshot?.version ?? 1,
    } satisfies OperationalStock,
  }));
}

/** STAFF gets quantities only; cost and item settings are added for the OWNER. */
export async function listInventory(db: Executor, actor: ActorScope): Promise<{ items: (OperationalStock | OwnerStock)[]; nextCursor: null }> {
  const rows = await readStock(db, actor.outletId);
  const items = rows.map((r) => (actor.role === "OWNER" ? { ...r.stock, ...r.owner } : r.stock));
  return { items, nextCursor: null };
}

/** The ledger, newest first. Quantities only, so both roles may read it. */
export async function listMovements(db: Database, actor: ActorScope, opts: { itemId?: string; limit?: number } = {}) {
  if (opts.itemId !== undefined && !isUuid(opts.itemId)) throw notFound("Bahan");
  const rows = await db
    .select({ m: stockMovements, name: inventoryItems.name, unit: inventoryItems.baseUnit, reason: stockOperations.reason })
    .from(stockMovements)
    .innerJoin(inventoryItems, eq(inventoryItems.id, stockMovements.inventoryItemId))
    .leftJoin(stockOperations, eq(stockOperations.id, stockMovements.operationId))
    .where(
      and(
        eq(stockMovements.outletId, actor.outletId),
        opts.itemId ? eq(stockMovements.inventoryItemId, opts.itemId) : undefined
      )
    )
    .orderBy(desc(stockMovements.seq))
    .limit(Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200));
  const items = rows.map(({ m, name, unit, reason }) => ({
    movementId: m.id,
    itemId: m.inventoryItemId,
    name,
    unit: unit as BaseUnit,
    kind: m.kind as MovementKind,
    delta: Number(m.deltaBaseUnit),
    balanceAfter: Number(m.balanceAfter),
    saleId: m.saleId,
    operationId: m.operationId,
    reason,
    createdAt: m.createdAt.toISOString(),
  }));
  return { items, nextCursor: null };
}

// "pack"/"box"/"cup" are left out on purpose: the engine counts them as 1 pcs, which would under-record a delivery.
export const INPUT_UNITS: readonly string[] = ["g", "kg", "ml", "L", "pcs"];

/** `countedAt`: `qty` is the counted balance, valid only for the stock version the owner saw. */
type RawLine = { itemId: string; qty: number; unit: InputUnit; countedAt?: number };

function parseLines(items: unknown, qtyField: "qty" | "delta" | "counted"): RawLine[] {
  const invalid = (message: string) =>
    new ApiError(400, "INVALID_INPUT", message, { fieldErrors: { items: message } });
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) {
    throw invalid(`Isi 1 sampai ${MAX_ITEMS} bahan.`);
  }
  const lines = items.map((raw: unknown) => {
    const line = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const qty = line[qtyField];
    if (!isUuid(line.itemId)) throw invalid("Bahan tidak valid.");
    if (typeof line.unit !== "string" || !INPUT_UNITS.includes(line.unit)) throw invalid("Satuan harus g, kg, ml, L, atau pcs.");
    if (typeof qty !== "number" || !Number.isFinite(qty) || Math.abs(qty) > MAX_STOCK) throw invalid("Jumlah harus berupa angka.");
    if (qtyField === "counted") {
      if (qty < 0) throw invalid("Stok tidak boleh negatif.");
      if (!Number.isInteger(line.version)) throw invalid("Versi stok wajib disertakan.");
      return { itemId: line.itemId.toLowerCase(), qty, unit: line.unit as InputUnit, countedAt: line.version as number };
    }
    if (qtyField === "qty" ? qty <= 0 : qty === 0) {
      throw invalid(qtyField === "qty" ? "Jumlah harus lebih dari 0." : "Selisih tidak boleh 0.");
    }
    return { itemId: line.itemId.toLowerCase(), qty, unit: line.unit as InputUnit };
  });
  if (new Set(lines.map((l) => l.itemId)).size !== lines.length) throw invalid("Bahan yang sama hanya boleh ditulis sekali.");
  return lines;
}

type Operation = { kind: "RECEIPT" | "ADJUSTMENT"; lines: RawLine[]; reason: string; poRef: string | null; key: string };

const recordOperation = (db: Database, actor: ActorScope, input: Operation, now: Date) => db.transaction((tx) => recordOperationIn(tx, actor, input, now));

/** Shared body of goods receipts and corrections: idempotent, atomic, audited. */
async function recordOperationIn(tx: Tx, actor: ActorScope, input: Operation, now: Date): Promise<StockMovementResult> {
  const { kind, lines, reason, poRef, key } = input;
  const requestHash = hashRequest({ kind, lines, reason, poRef });
  const itemIds = lines.map((l) => l.itemId);

  await lockOutlet(tx, actor.outletId);
  const currentStock = async () => (await readStock(tx, actor.outletId, itemIds)).map((r) => r.stock);

  const [existing] = await tx
    .select()
    .from(stockOperations)
    .where(and(eq(stockOperations.outletId, actor.outletId), eq(stockOperations.idempotencyKey, key)));
  if (existing) {
    if (existing.requestHash !== requestHash) throw idempotencyConflict();
    const moved = await tx.select({ id: stockMovements.id }).from(stockMovements).where(eq(stockMovements.operationId, existing.id));
    return { operationId: existing.id, movementIds: moved.map((m) => m.id), stock: await currentStock(), replayed: true };
  }

  const known = await readStock(tx, actor.outletId, itemIds);
  const deltas = new Map<string, number>();
  for (const line of lines) {
    const item = known.find((k) => k.stock.itemId === line.itemId)?.stock;
    if (!item) throw notFound("Bahan");
    const qty = normalizeQty(line.qty, line.unit, item.unit);
    if (!qty.ok) {
      throw new ApiError(422, "INCOMPATIBLE_UNIT", `${item.name} dicatat dalam ${item.unit}, bukan ${line.unit}.`);
    }
    const counted = line.countedAt !== undefined;
    if (counted && line.countedAt !== item.version) {
      throw new ApiError(409, "VERSION_CONFLICT", `Stok ${item.name} sudah berubah sejak halaman dibuka. Muat ulang lalu hitung lagi.`, { currentVersion: item.version });
    }
    const delta = round4(counted ? qty.qty - (item.available ?? 0) : qty.qty);
    if (counted && delta === 0 && item.available !== null) throw new ApiError(400, "INVALID_INPUT", `Stok ${item.name} sudah tercatat sejumlah itu.`);
    if (!counted && delta === 0) throw new ApiError(400, "INVALID_INPUT", `Jumlah ${item.name} terlalu kecil untuk dicatat.`);
    deltas.set(line.itemId, delta);
  }
  if (poRef) await assertWithinOrder(tx, actor, poRef, deltas);

  const [operation] = await tx
    .insert(stockOperations)
    .values({
      outletId: actor.outletId,
      kind,
      reason,
      purchaseOrderId: poRef,
      idempotencyKey: key,
      requestHash,
      createdBy: actor.userId,
      createdAt: now,
    })
    .returning();
  const movementIds = await applyMovements(tx, { actor, kind, deltas, operationId: operation.id, counted: lines.every((l) => l.countedAt !== undefined), now });
  await writeAudit(tx, {
    actor,
    action: kind === "RECEIPT" ? "STOCK_RECEIVED" : "STOCK_ADJUSTED",
    entityType: "stock_operation",
    entityId: operation.id,
    payload: {
      reason,
      ...(poRef ? { purchaseOrderId: poRef } : {}),
      items: known.map((k) => ({ name: k.stock.name, delta: deltas.get(k.stock.itemId), unit: k.stock.unit })),
    },
  });
  await emitEvent(tx, actor, {
    type: kind === "RECEIPT" ? "STOCK_RECEIVED" : "STOCK_ADJUSTED",
    entityType: "stock_operation",
    entityId: operation.id,
    entityVersion: 1,
    now,
  });
  return { operationId: operation.id, movementIds, stock: await currentStock(), replayed: false };
}

type OrderLine = { itemId: string; name: string; unit: BaseUnit; ordered: number; received: number; remaining: number };
export type OpenOrder = { poRef: string; poNumber: string; orderedAt: string; lines: OrderLine[]; supplierName?: string };

/** Purchase orders of the outlet, oldest first, with what has arrived of each line so far. */
async function readOrders(ex: Executor, outletId: string, poId?: string): Promise<Required<OpenOrder>[]> {
  const orders = await ex
    .select({ po: purchaseOrders, itemsJson: poDrafts.itemsJson, supplierName: poDrafts.supplierName })
    .from(purchaseOrders)
    .innerJoin(poDrafts, eq(poDrafts.id, purchaseOrders.draftId))
    .where(and(eq(purchaseOrders.outletId, outletId), poId ? eq(purchaseOrders.id, poId) : undefined))
    .orderBy(asc(purchaseOrders.createdAt), asc(purchaseOrders.poNumber));
  if (orders.length === 0) return [];
  const arrived = await ex
    .select({ poId: stockOperations.purchaseOrderId, itemId: stockMovements.inventoryItemId, qty: sum(stockMovements.deltaBaseUnit) })
    .from(stockMovements)
    .innerJoin(stockOperations, eq(stockOperations.id, stockMovements.operationId))
    .where(and(eq(stockOperations.outletId, outletId), poId ? eq(stockOperations.purchaseOrderId, poId) : isNotNull(stockOperations.purchaseOrderId)))
    .groupBy(stockOperations.purchaseOrderId, stockMovements.inventoryItemId);
  return orders.map(({ po, itemsJson, supplierName }) => ({
    poRef: po.id,
    poNumber: po.poNumber,
    orderedAt: po.createdAt.toISOString(),
    supplierName,
    lines: (itemsJson as { items: { itemId: string; itemName: string; baseUnit: BaseUnit; buyQty: number }[] }).items.map((line) => {
      const received = Number(arrived.find((a) => a.poId === po.id && a.itemId === line.itemId)?.qty ?? 0);
      return { itemId: line.itemId, name: line.itemName, unit: line.baseUnit, ordered: line.buyQty, received, remaining: round4(line.buyQty - received) };
    }),
  }));
}

/** Orders that still wait for goods. Both roles receive goods, so quantities only; the supplier is for the OWNER. */
export async function listOpenOrders(db: Database, actor: ActorScope): Promise<{ items: OpenOrder[]; nextCursor: null }> {
  const open = (await readOrders(db, actor.outletId)).filter((order) => order.lines.some((line) => line.remaining > 0));
  const items = open.map(({ supplierName, ...order }) => (actor.role === "OWNER" ? { ...order, supplierName } : order));
  return { items, nextCursor: null };
}

/** A delivery against a PO may arrive in parts, but never add up to more than was ordered. */
async function assertWithinOrder(tx: Tx, actor: ActorScope, poId: string, deltas: ReadonlyMap<string, number>): Promise<void> {
  const [order] = await readOrders(tx, actor.outletId, poId);
  if (!order) throw notFound("PO");
  for (const [itemId, qty] of deltas) {
    const line = order.lines.find((l) => l.itemId === itemId);
    if (!line) throw new ApiError(422, "NOT_IN_ORDER", "Ada bahan yang tidak termasuk dalam PO ini.");
    if (qty > line.remaining) {
      throw new ApiError(409, "OVER_RECEIPT", `Penerimaan ${line.name} melebihi sisa pesanan.`, {
        details: { itemId, ordered: line.ordered, remaining: line.remaining },
      });
    }
  }
}

/** Goods received. OWNER and STAFF of the outlet; this, not PO approval, is what adds stock. */
export async function receiveStock(
  db: Database,
  actor: ActorScope,
  input: { items: unknown; reason: unknown; poRef?: unknown; idempotencyKey: unknown },
  now = new Date()
): Promise<StockMovementResult> {
  const key = requireIdempotencyKey(input.idempotencyKey);
  const lines = parseLines(input.items, "qty");
  const reason = requireReason(input.reason);
  if (input.poRef != null && !isUuid(input.poRef)) throw notFound("PO");
  return recordOperation(db, actor, { kind: "RECEIPT", lines, reason, poRef: input.poRef ?? null, key }, now);
}

/** One counted balance inside the caller's transaction, for an item created with its opening stock. */
export function recordCount(
  tx: Tx,
  actor: ActorScope,
  input: { itemId: string; counted: number; unit: BaseUnit; version: number; reason: string; key: string },
  now: Date
): Promise<StockMovementResult> {
  const { itemId, counted, unit, version, reason, key } = input;
  return recordOperationIn(tx, actor, { kind: "ADJUSTMENT", lines: [{ itemId, qty: counted, unit, countedAt: version }], reason, poRef: null, key }, now);
}

/**
 * Signed correction (`delta`) after a spill or waste, or a counted balance (`counted` with the stock `version` seen).
 * OWNER only until the team agrees a staff rule.
 */
export async function adjustStock(
  db: Database,
  actor: ActorScope,
  input: { items: unknown; reason: unknown; idempotencyKey: unknown },
  now = new Date()
): Promise<StockMovementResult> {
  if (actor.role !== "OWNER") {
    await writeAudit(db, { actor, action: "STOCK_ADJUST_DENIED", entityType: "outlet", entityId: actor.outletId });
    throw forbidden();
  }
  const key = requireIdempotencyKey(input.idempotencyKey);
  const isCount = Array.isArray(input.items) && input.items.some((i) => typeof i === "object" && i !== null && "counted" in i);
  const lines = parseLines(input.items, isCount ? "counted" : "delta");
  const reason = requireReason(input.reason);
  return recordOperation(db, actor, { kind: "ADJUSTMENT", lines, reason, poRef: null, key }, now);
}
