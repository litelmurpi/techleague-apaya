import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { catalogOffers, promoPlans, saleLines, sales, stockMovements } from "@/db/schema";
import type { Database, Executor } from "@/db/types";
import { calculateOfferHpp, formatRupiah, type CatalogOffer, type InventoryItem } from "@/lib/umkm-engine";
import { writeAudit } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import { loadOutletData } from "./outlet-data";
import type { ActorScope } from "./session";
import { applyMovements, emitEvent, lockOutlet, round4 } from "./stock";
import { hashRequest, idempotencyConflict, isUuid, requireIdempotencyKey, requireReason } from "./validate";

const MAX_LINES = 50;
const MAX_QTY = 999;
const MAX_TOTAL_IDR = 2_000_000_000; // integer column limit

/** Promo plans whose approved price may be charged at the till. */
const SELLABLE_PLAN = ["READY", "EXECUTED"];

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------

export type UnavailableReason = "NO_PRICE" | "DATA_INCOMPLETE" | "OUT_OF_STOCK";

/** How many units current stock covers when this is the only item sold. */
function availability(offer: CatalogOffer, items: InventoryItem[]): { maxQty: number; reason: UnavailableReason | null } {
  const hpp = calculateOfferHpp(offer, items);
  if (!hpp.ok) return { maxQty: 0, reason: "DATA_INCOMPLETE" };
  let maxQty = MAX_QTY;
  for (const [itemId, perUnit] of usageOf([{ qty: 1, recipe: hpp.lines }])) {
    const stock = items.find((i) => i.id === itemId)?.stock ?? null;
    if (stock === null) return { maxQty: 0, reason: "DATA_INCOMPLETE" };
    maxQty = Math.min(maxQty, Math.floor(round4(stock / perUnit)));
  }
  return { maxQty, reason: maxQty === 0 ? "OUT_OF_STOCK" : null };
}

/** Total ingredient use of a cart; an ingredient shared by several lines is added up. */
export function usageOf(lines: { qty: number; recipe: { itemId: string; qty: number }[] }[]): Map<string, number> {
  const usage = new Map<string, number>();
  for (const line of lines) {
    for (const c of line.recipe) usage.set(c.itemId, round4((usage.get(c.itemId) ?? 0) + c.qty * line.qty));
  }
  return usage;
}

/** Active menu with recipe quantities and availability. Contains no cost, so both roles share one projection. */
export async function listCatalog(db: Executor, actor: ActorScope, opts: { includeInactive?: boolean } = {}) {
  const data = await loadOutletData(db, actor.outletId);
  const rows = await db
    .select()
    .from(catalogOffers)
    .where(and(eq(catalogOffers.outletId, actor.outletId), opts.includeInactive ? undefined : eq(catalogOffers.isActive, true)))
    .orderBy(desc(catalogOffers.isBundle), asc(catalogOffers.name));
  const items = rows.map((row) => {
    const offer = data.offers.find((o) => o.id === row.id)!;
    const stock = availability(offer, data.items);
    return {
      id: row.id,
      name: row.name,
      isBundle: row.isBundle,
      priceIdr: row.priceIdr,
      version: row.offerVersion,
      active: row.isActive,
      components: offer.components.map((c) => {
        const item = data.items.find((i) => i.id === c.itemId)!;
        return { itemId: c.itemId, name: item.name, qty: c.qty, unit: item.baseUnit };
      }),
      maxQty: row.priceIdr === null ? 0 : stock.maxQty,
      unavailableReason: row.priceIdr === null ? ("NO_PRICE" as const) : stock.reason,
    };
  });
  return { items, nextCursor: null };
}

/**
 * Promo plans the till may charge, newest first. For both roles, so it leaves out HPP and margin.
 * A plan leaves the list when it is revised, rejected or evaluated.
 */
export async function listPromos(db: Database, actor: ActorScope) {
  const plans = await db
    .select()
    .from(promoPlans)
    .where(and(eq(promoPlans.outletId, actor.outletId), inArray(promoPlans.status, SELLABLE_PLAN)))
    .orderBy(desc(promoPlans.createdAt), desc(promoPlans.id));
  if (plans.length === 0) return { items: [], nextCursor: null };
  const data = await loadOutletData(db, actor.outletId);
  const active = await db
    .select({ id: catalogOffers.id })
    .from(catalogOffers)
    .where(and(eq(catalogOffers.outletId, actor.outletId), eq(catalogOffers.isActive, true)));
  const items = plans.flatMap((plan) => {
    const offer = active.some((o) => o.id === plan.offerId) ? data.offers.find((o) => o.id === plan.offerId) : undefined;
    if (!offer) return [];
    return [
      {
        planId: plan.id,
        version: plan.version,
        offerId: offer.id,
        offerName: offer.name,
        priceIdr: plan.proposedPriceIdr,
        targetQty: plan.targetQty,
        maxQty: availability(offer, data.items).maxQty,
      },
    ];
  });
  return { items, nextCursor: null };
}

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------

/** Safe for either role: recipe and HPP snapshots stay on the server. */
export type SaleReceipt = {
  saleId: string;
  status: "COMMITTED" | "VOIDED";
  version: number;
  lines: { offerId: string | null; name: string; qty: number; priceIdr: number; lineTotalIdr: number }[];
  totalIdr: number;
  promoRef: string | null;
  voidReason: string | null;
  createdAt: string;
};

function toReceipt(sale: typeof sales.$inferSelect, lines: (typeof saleLines.$inferSelect)[]): SaleReceipt {
  return {
    saleId: sale.id,
    status: sale.status as SaleReceipt["status"],
    version: sale.version,
    lines: lines.map((l) => ({
      offerId: l.offerId,
      name: l.offerName,
      qty: l.qty,
      priceIdr: l.unitPriceIdr,
      lineTotalIdr: l.lineTotalIdr,
    })),
    totalIdr: sale.totalIdr,
    promoRef: sale.promoPlanId,
    voidReason: sale.voidReason,
    createdAt: sale.createdAt.toISOString(),
  };
}

async function readReceipt(ex: Executor, sale: typeof sales.$inferSelect): Promise<SaleReceipt> {
  const lines = await ex.select().from(saleLines).where(eq(saleLines.saleId, sale.id)).orderBy(asc(saleLines.lineNo));
  return toReceipt(sale, lines);
}

/** Latest sales of the outlet, newest first. */
export async function listSales(db: Database, actor: ActorScope, limit = 50) {
  const rows = await db
    .select()
    .from(sales)
    .where(eq(sales.outletId, actor.outletId))
    .orderBy(desc(sales.createdAt), desc(sales.id))
    .limit(Math.min(Math.max(Math.trunc(limit), 1), 200));
  if (rows.length === 0) return { items: [], nextCursor: null };
  const lines = await db
    .select()
    .from(saleLines)
    .where(inArray(saleLines.saleId, rows.map((r) => r.id)))
    .orderBy(asc(saleLines.lineNo));
  return { items: rows.map((r) => toReceipt(r, lines.filter((l) => l.saleId === r.id))), nextCursor: null };
}

// ---------------------------------------------------------------------------
// Sell (AT-17)
// ---------------------------------------------------------------------------

type CartLine = { offerId: string; qty: number; sellingPriceIdr: number | null };

function parseCart(cart: unknown): CartLine[] {
  const invalid = (message: string) => new ApiError(400, "INVALID_INPUT", message, { fieldErrors: { cart: message } });
  if (!Array.isArray(cart) || cart.length === 0 || cart.length > MAX_LINES) throw invalid(`Isi 1 sampai ${MAX_LINES} baris menu.`);
  return cart.map((raw: unknown) => {
    const line = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    if (!isUuid(line.offerId)) throw invalid("Menu tidak valid.");
    if (typeof line.qty !== "number" || !Number.isInteger(line.qty) || line.qty < 1 || line.qty > MAX_QTY) {
      throw invalid(`Jumlah harus bilangan bulat 1 sampai ${MAX_QTY}.`);
    }
    if (line.sellingPriceIdr != null && !Number.isInteger(line.sellingPriceIdr)) throw invalid("Harga harus Rupiah bulat.");
    if (line.discountIdr != null && line.discountIdr !== 0) {
      throw new ApiError(422, "DISCOUNT_NOT_ALLOWED", "Diskon manual belum tersedia. Gunakan harga promo yang disetujui.");
    }
    return {
      offerId: line.offerId.toLowerCase(),
      qty: line.qty,
      sellingPriceIdr: (line.sellingPriceIdr as number | null | undefined) ?? null,
    };
  });
}

/**
 * Records a sale. Price, recipe and HPP are read from the database under the outlet lock; `sellingPriceIdr` from the
 * client is only compared, so a cashier never charges a price that changed on screen. Sale, lines, stock movements,
 * audit and outbox event commit together or not at all.
 */
export async function createSale(
  db: Database,
  actor: ActorScope,
  input: { cart: unknown; promoRef?: unknown; idempotencyKey: unknown },
  now = new Date()
): Promise<{ replayed: boolean; receipt: SaleReceipt }> {
  const key = requireIdempotencyKey(input.idempotencyKey);
  const cart = parseCart(input.cart);
  if (input.promoRef != null && !isUuid(input.promoRef)) throw notFound("Rencana promo");
  const promoRef = input.promoRef ?? null;
  const requestHash = hashRequest({ cart, promoRef });

  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor.outletId);

    const [existing] = await tx
      .select()
      .from(sales)
      .where(and(eq(sales.outletId, actor.outletId), eq(sales.idempotencyKey, key)));
    if (existing) {
      if (existing.requestHash !== requestHash) throw idempotencyConflict();
      return { replayed: true, receipt: await readReceipt(tx, existing) };
    }

    let promo: { offerId: string | null; priceIdr: number } | null = null;
    if (promoRef) {
      const [plan] = await tx
        .select()
        .from(promoPlans)
        .where(and(eq(promoPlans.id, promoRef), eq(promoPlans.outletId, actor.outletId)));
      if (!plan) throw notFound("Rencana promo");
      if (!SELLABLE_PLAN.includes(plan.status)) {
        throw new ApiError(409, "INVALID_STATE", "Promo ini belum siap atau sudah tidak berlaku.", { details: { status: plan.status } });
      }
      if (!cart.some((l) => l.offerId === plan.offerId)) {
        throw new ApiError(422, "PROMO_NOT_IN_CART", "Keranjang tidak berisi menu dari promo ini.");
      }
      promo = { offerId: plan.offerId, priceIdr: plan.proposedPriceIdr };
    }

    const data = await loadOutletData(tx, actor.outletId);
    const offerRows = await tx.select().from(catalogOffers).where(eq(catalogOffers.outletId, actor.outletId));
    const lines = cart.map((line) => {
      const row = offerRows.find((o) => o.id === line.offerId);
      if (!row || !row.isActive) throw notFound("Menu");
      const hpp = calculateOfferHpp(data.offers.find((o) => o.id === row.id)!, data.items);
      const priceIdr = promo?.offerId === row.id ? promo.priceIdr : row.priceIdr;
      if (!hpp.ok || priceIdr === null) {
        throw new ApiError(422, "MISSING_DATA", `${row.name} belum bisa dijual karena data harga, resep, atau biaya bahan belum lengkap.`);
      }
      return { row, qty: line.qty, asked: line.sellingPriceIdr, priceIdr, hppIdr: hpp.hppIdr, recipe: hpp.lines };
    });

    const repriced = lines.filter((l) => l.asked !== null && l.asked !== l.priceIdr);
    if (repriced.length > 0) {
      throw new ApiError(409, "PRICE_CHANGED", "Harga menu berubah. Periksa kembali keranjang.", {
        details: { items: repriced.map((l) => ({ offerId: l.row.id, name: l.row.name, priceIdr: l.priceIdr })) },
      });
    }

    const totalIdr = lines.reduce((s, l) => s + l.priceIdr * l.qty, 0);
    const totalHppIdr = lines.reduce((s, l) => s + l.hppIdr * l.qty, 0);
    if (Math.max(totalIdr, totalHppIdr) > MAX_TOTAL_IDR) throw new ApiError(400, "INVALID_INPUT", "Total transaksi terlalu besar.");

    const [sale] = await tx
      .insert(sales)
      .values({
        outletId: actor.outletId,
        cashierId: actor.userId,
        promoPlanId: promoRef,
        totalIdr,
        totalHppIdr,
        idempotencyKey: key,
        requestHash,
        isSynthetic: actor.isDemo,
        createdAt: now,
      })
      .returning();
    await tx.insert(saleLines).values(
      lines.map((l, i) => ({
        saleId: sale.id,
        offerId: l.row.id,
        lineNo: i + 1,
        offerName: l.row.name,
        offerVersion: l.row.offerVersion,
        qty: l.qty,
        unitPriceIdr: l.priceIdr,
        lineTotalIdr: l.priceIdr * l.qty,
        unitHppIdr: l.hppIdr,
        recipeJson: l.recipe,
      }))
    );
    const deltas = new Map([...usageOf(lines)].map(([itemId, used]) => [itemId, -used]));
    await applyMovements(tx, { actor, kind: "SALE", deltas, saleId: sale.id, now });
    await writeAudit(tx, {
      actor,
      action: "SALE_COMMITTED",
      entityType: "sale",
      entityId: sale.id,
      payload: { total: formatRupiah(totalIdr), items: lines.map((l) => `${l.qty}x ${l.row.name}`), synthetic: actor.isDemo },
    });
    await emitEvent(tx, actor, { type: "SALE_COMMITTED", entityType: "sale", entityId: sale.id, entityVersion: sale.version, now });
    return { replayed: false, receipt: await readReceipt(tx, sale) };
  });
}

// ---------------------------------------------------------------------------
// Void (AT-18)
// ---------------------------------------------------------------------------

/**
 * Cancels a sale once. Stock returns by reversing the sale's own ledger rows, never by reading today's recipe.
 * The sale and its lines are kept. OWNER only until the team agrees a staff rule.
 */
export async function voidSale(
  db: Database,
  actor: ActorScope,
  saleId: string,
  input: { reason: unknown; version: unknown; idempotencyKey: unknown },
  now = new Date()
): Promise<{ replayed: boolean; receipt: SaleReceipt }> {
  if (!isUuid(saleId)) throw notFound("Transaksi");
  if (actor.role !== "OWNER") {
    await writeAudit(db, { actor, action: "SALE_VOID_DENIED", entityType: "sale", entityId: saleId });
    throw forbidden("Hanya pemilik yang dapat membatalkan transaksi.");
  }
  const key = requireIdempotencyKey(input.idempotencyKey);
  const reason = requireReason(input.reason);
  const { version } = input;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new ApiError(400, "INVALID_INPUT", "Versi transaksi wajib diisi.", { fieldErrors: { version: "Wajib diisi." } });
  }

  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor.outletId);
    const [sale] = await tx.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.outletId, actor.outletId)));
    if (!sale) throw notFound("Transaksi");
    if (sale.status === "VOIDED") {
      if (sale.voidIdempotencyKey === key) {
        if (sale.voidReason !== reason) throw idempotencyConflict();
        return { replayed: true, receipt: await readReceipt(tx, sale) };
      }
      throw new ApiError(409, "INVALID_STATE", "Transaksi ini sudah dibatalkan.", { currentVersion: sale.version });
    }
    if (sale.version !== version) {
      throw new ApiError(409, "VERSION_CONFLICT", "Transaksi sudah berubah. Muat ulang lalu coba lagi.", { currentVersion: sale.version });
    }

    const moved = await tx
      .select({ itemId: stockMovements.inventoryItemId, delta: stockMovements.deltaBaseUnit })
      .from(stockMovements)
      .where(and(eq(stockMovements.saleId, sale.id), eq(stockMovements.kind, "SALE")));
    const deltas = new Map(moved.map((m) => [m.itemId, -Number(m.delta)]));
    await applyMovements(tx, { actor, kind: "VOID", deltas, saleId: sale.id, now });

    const [voided] = await tx
      .update(sales)
      .set({
        status: "VOIDED",
        version: sale.version + 1,
        voidedAt: now,
        voidedBy: actor.userId,
        voidReason: reason,
        voidIdempotencyKey: key,
      })
      .where(eq(sales.id, sale.id))
      .returning();
    await writeAudit(tx, {
      actor,
      action: "SALE_VOIDED",
      entityType: "sale",
      entityId: sale.id,
      payload: { reason, total: formatRupiah(sale.totalIdr) },
    });
    await emitEvent(tx, actor, { type: "SALE_VOIDED", entityType: "sale", entityId: sale.id, entityVersion: voided.version, now });
    return { replayed: false, receipt: await readReceipt(tx, voided) };
  });
}
