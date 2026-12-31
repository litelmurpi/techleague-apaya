import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import {
  auditEvents,
  businessEvents,
  catalogOffers,
  inventoryItems,
  inventorySnapshots,
  offerComponents,
  saleLines,
  sales,
  stockMovements,
} from "@/db/schema";
import type { Database } from "@/db/types";
import { approveDraft } from "./approvals";
import { createDemoSession, resetDemo, switchDemoRole } from "./demo";
import { ApiError } from "./errors";
import { createHandlers } from "./handlers";
import { createPlan } from "./plans";
import { createSale, listCatalog, listPromos, listSales, usageOf, voidSale } from "./pos";
import { signSession } from "./session";
import { adjustStock, listInventory, listMovements, listOpenOrders, receiveStock } from "./stock";

let db: Database;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW }); // code that reads the clock itself is on the same day as the data
  db = await createPgliteDb();
});

const NOW = new Date("2026-12-24T03:00:00.000Z");

async function scenario() {
  const session = await createDemoSession(db, "kedai-kopi-senja");
  const owner = session.actor;
  const staff = (await switchDemoRole(db, owner, "STAFF")).actor;
  const offers = await db.select().from(catalogOffers).where(eq(catalogOffers.outletId, owner.outletId));
  const items = await db.select().from(inventoryItems).where(eq(inventoryItems.outletId, owner.outletId));
  const offerId = (name: string) => offers.find((o) => o.name === name)!.id;
  const itemId = (name: string) => items.find((i) => i.name === name)!.id;
  const stockOf = async (name: string) => (await listInventory(db, owner)).items.find((i) => i.name === name)!.available;
  const sell = (key: string, qty = 1, name = "Paket Wisuda") =>
    createSale(db, staff, { cart: [{ offerId: offerId(name), qty }], idempotencyKey: key }, NOW);
  // Demo outlets start with synthetic history, so tests count what they add on top of it.
  const base = await rowsOf(owner.outletId);
  const added = async () => {
    const n = await rowsOf(owner.outletId);
    return { sales: n.sales - base.sales, movements: n.movements - base.movements, events: n.events - base.events };
  };
  return { owner, staff, offerId, itemId, stockOf, sell, added };
}

async function expectApiError(promise: Promise<unknown>, status: number, code: string) {
  const err = await promise.then(
    () => null,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(ApiError);
  expect([(err as ApiError).status, (err as ApiError).code]).toEqual([status, code]);
  return err as ApiError;
}

const rowsOf = async (outletId: string) => ({
  sales: (await db.select().from(sales).where(eq(sales.outletId, outletId))).length,
  movements: (await db.select().from(stockMovements).where(eq(stockMovements.outletId, outletId))).length,
  events: (await db.select().from(businessEvents).where(eq(businessEvents.outletId, outletId))).length,
});

/** Every ledger row must follow from the one before it and end at the current balance. */
async function expectLedgerReconciles(outletId: string) {
  const items = await db
    .select({ id: inventoryItems.id, stock: inventorySnapshots.stockBaseUnit })
    .from(inventoryItems)
    .innerJoin(inventorySnapshots, eq(inventorySnapshots.inventoryItemId, inventoryItems.id))
    .where(eq(inventoryItems.outletId, outletId));
  for (const item of items) {
    const moves = await db.select().from(stockMovements).where(eq(stockMovements.inventoryItemId, item.id)).orderBy(asc(stockMovements.seq));
    moves.forEach((m, i) => {
      if (i > 0) expect(Number(moves[i - 1].balanceAfter) + Number(m.deltaBaseUnit)).toBeCloseTo(Number(m.balanceAfter), 4);
    });
    if (moves.length > 0) expect(moves.at(-1)!.balanceAfter).toBe(item.stock);
  }
}

describe("sell (AT-17)", () => {
  it("contract fixture: 5.000 ml -> sale 4.700 -> retry 4.700 -> void 5.000", async () => {
    const s = await scenario();
    const sale = await s.sell("k1");
    expect(sale.receipt).toMatchObject({ status: "COMMITTED", totalIdr: 22_000, version: 1 });
    expect(await s.stockOf("Susu Oat")).toBe(4_700);
    expect(await s.stockOf("Cup & Kemasan Paket")).toBe(99);

    const retry = await s.sell("k1");
    expect(retry.replayed).toBe(true);
    expect(retry.receipt.saleId).toBe(sale.receipt.saleId);
    expect(await s.stockOf("Susu Oat")).toBe(4_700);
    expect(await s.added()).toEqual({ sales: 1, movements: 3, events: 1 });

    await voidSale(db, s.owner, sale.receipt.saleId, { reason: "Salah input", version: 1, idempotencyKey: "v1" }, NOW);
    expect(await s.stockOf("Susu Oat")).toBe(5_000);
    await expectLedgerReconciles(s.owner.outletId);
  });

  it("stores price, HPP and recipe as sold", async () => {
    const s = await scenario();
    const { receipt } = await s.sell("k1", 2);
    const [line] = await db.select().from(saleLines).where(eq(saleLines.saleId, receipt.saleId));
    expect(line).toMatchObject({ qty: 2, unitPriceIdr: 22_000, lineTotalIdr: 44_000, unitHppIdr: 12_500, offerVersion: 1 });
    expect((line.recipeJson as { name: string; qty: number }[]).find((r) => r.name === "Susu Oat")!.qty).toBe(300);
    const [row] = await db.select().from(sales).where(eq(sales.id, receipt.saleId));
    expect(row).toMatchObject({ totalHppIdr: 25_000, isSynthetic: true, cashierId: s.staff.userId });
  });

  it("adds up an ingredient shared by several cart lines", async () => {
    const s = await scenario();
    await createSale(
      db,
      s.staff,
      { cart: [{ offerId: s.offerId("Paket Wisuda"), qty: 2 }, { offerId: s.offerId("Oat Latte Gula Aren"), qty: 3 }], idempotencyKey: "k" },
      NOW
    );
    expect(await s.stockOf("Susu Oat")).toBe(5_000 - 600 - 600);
    expect(await s.stockOf("Espresso & Gula Aren")).toBe(95);
    expect(usageOf([{ qty: 3, recipe: [{ itemId: "x", qty: 0.1 }] }, { qty: 1, recipe: [{ itemId: "x", qty: 0.2 }] }]).get("x")).toBe(0.5);
  });

  it("refuses to oversell across lines and leaves nothing behind", async () => {
    const s = await scenario();
    // Each line fits on its own (3.000 and 2.400 ml); together they need 5.400 of 5.000 ml.
    const cart = [{ offerId: s.offerId("Paket Wisuda"), qty: 10 }, { offerId: s.offerId("Oat Latte Gula Aren"), qty: 12 }];
    const err = await expectApiError(createSale(db, s.staff, { cart, idempotencyKey: "k" }, NOW), 409, "INSUFFICIENT_STOCK");
    expect(err.extra.details).toEqual({
      items: [{ itemId: s.itemId("Susu Oat"), name: "Susu Oat", unit: "ml", needed: 5_400, available: 5_000 }],
    });
    expect(await s.added()).toEqual({ sales: 0, movements: 0, events: 0 });
    expect(await s.stockOf("Cup & Kemasan Paket")).toBe(100);
  });

  it("simultaneous sales never go below zero (PGlite runs them one by one)", async () => {
    const s = await scenario();
    const results = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => s.sell(`c${i}`, 5))); // 1.500 ml each
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(await s.stockOf("Susu Oat")).toBe(500);
    await expectLedgerReconciles(s.owner.outletId);
  });

  it("a reused key with a different cart is a conflict", async () => {
    const s = await scenario();
    await s.sell("k1");
    await expectApiError(s.sell("k1", 2), 409, "IDEMPOTENCY_CONFLICT");
    expect(await s.stockOf("Susu Oat")).toBe(4_700);
  });

  it("keeps the price on the server", async () => {
    const s = await scenario();
    const cart = [{ offerId: s.offerId("Paket Wisuda"), qty: 1, sellingPriceIdr: 1_000 }];
    await expectApiError(createSale(db, s.staff, { cart, idempotencyKey: "k" }, NOW), 409, "PRICE_CHANGED");
    const discounted = [{ offerId: s.offerId("Paket Wisuda"), qty: 1, discountIdr: 5_000 }];
    await expectApiError(createSale(db, s.staff, { cart: discounted, idempotencyKey: "k" }, NOW), 422, "DISCOUNT_NOT_ALLOWED");
    expect((await s.added()).sales).toBe(0);
  });

  it("rejects menus with incomplete data and malformed carts", async () => {
    const s = await scenario();
    await expectApiError(s.sell("k", 1, "Matcha Latte"), 422, "MISSING_DATA");
    const wisuda = s.offerId("Paket Wisuda");
    for (const cart of [undefined, [], [{ offerId: wisuda, qty: 0 }], [{ offerId: wisuda, qty: 1.5 }], [{ offerId: wisuda, qty: -1 }], [{ offerId: "x", qty: 1 }], [null]]) {
      await expectApiError(createSale(db, s.staff, { cart, idempotencyKey: "k" }, NOW), 400, "INVALID_INPUT");
    }
    await expectApiError(createSale(db, s.staff, { cart: [{ offerId: wisuda, qty: 1 }], idempotencyKey: "" }, NOW), 400, "INVALID_INPUT");
  });

  it("charges the approved promo price only for a plan that is ready", async () => {
    const s = await scenario();
    const make = async (targetQty: number) => {
      const plan = await createPlan(db, s.owner, { offerId: s.offerId("Paket Wisuda"), targetQty, priceIdr: 20_000 }, NOW);
      if (plan.status !== "CREATED") throw new Error(plan.status);
      return plan;
    };
    const cart = [{ offerId: s.offerId("Paket Wisuda"), qty: 1 }, { offerId: s.offerId("Es Kopi Gula Aren"), qty: 1 }];
    const waiting = await make(50);
    await expectApiError(createSale(db, s.staff, { cart, promoRef: waiting.planId, idempotencyKey: "a" }, NOW), 409, "INVALID_STATE");
    const ready = await make(5);
    const { receipt } = await createSale(db, s.staff, { cart, promoRef: ready.planId, idempotencyKey: "b" }, NOW);
    expect(receipt.lines.map((l) => l.priceIdr)).toEqual([20_000, 15_000]);
    await expectApiError(createSale(db, s.staff, { cart: [cart[1]], promoRef: ready.planId, idempotencyKey: "c" }, NOW), 422, "PROMO_NOT_IN_CART");

    // The till offers exactly the plans it may charge, and shows STAFF no cost.
    const promos = (await listPromos(db, s.staff)).items;
    expect(promos).toEqual([{ planId: ready.planId, version: ready.version, offerId: cart[0].offerId, offerName: "Paket Wisuda", priceIdr: 20_000, targetQty: 5, maxQty: expect.any(Number) }]);
    expect(receipt.promoRef).toBe(ready.planId);
    expect((await listPromos(db, (await scenario()).staff)).items).toEqual([]);
  });

  it("another outlet's menu, sale and ingredients are invisible", async () => {
    const a = await scenario();
    const b = await scenario();
    const { receipt } = await a.sell("k");
    await expectApiError(createSale(db, b.staff, { cart: [{ offerId: a.offerId("Paket Wisuda"), qty: 1 }], idempotencyKey: "k" }, NOW), 404, "NOT_FOUND");
    await expectApiError(voidSale(db, b.owner, receipt.saleId, { reason: "coba", version: 1, idempotencyKey: "v" }, NOW), 404, "NOT_FOUND");
    const items = [{ itemId: a.itemId("Susu Oat"), qty: 1, unit: "ml" }];
    await expectApiError(receiveStock(db, b.owner, { items, reason: "coba", idempotencyKey: "r" }, NOW), 404, "NOT_FOUND");
    expect((await listSales(db, b.owner, 200)).items.map((r) => r.saleId)).not.toContain(receipt.saleId);
    expect(await a.stockOf("Susu Oat")).toBe(4_700);
  });

  it("a sale after the draft was made turns the PO draft STALE", async () => {
    const s = await scenario();
    const plan = await createPlan(db, s.owner, { offerId: s.offerId("Paket Wisuda"), targetQty: 50, priceIdr: 22_000 }, NOW);
    if (plan.status !== "CREATED") throw new Error(plan.status);
    await s.sell("k");
    await expectApiError(approveDraft(db, s.owner, plan.draftIds[0], { idempotencyKey: "p", version: 1 }, NOW), 409, "STALE");
  });
});

describe("void (AT-18)", () => {
  it("returns what was used, even after the recipe changed", async () => {
    const s = await scenario();
    const { receipt } = await s.sell("k", 2);
    await db
      .update(offerComponents)
      .set({ qtyBaseUnit: "999" })
      .where(and(eq(offerComponents.offerId, s.offerId("Paket Wisuda")), eq(offerComponents.inventoryItemId, s.itemId("Susu Oat"))));
    const done = await voidSale(db, s.owner, receipt.saleId, { reason: "Pesanan batal", version: 1, idempotencyKey: "v" }, NOW);
    expect(done.receipt).toMatchObject({ status: "VOIDED", version: 2, voidReason: "Pesanan batal", totalIdr: 44_000 });
    expect(await s.stockOf("Susu Oat")).toBe(5_000);
  });

  it("happens once: replay is safe, a second void and a stale version are refused", async () => {
    const s = await scenario();
    const { receipt } = await s.sell("k");
    const input = { reason: "Pesanan batal", version: 1, idempotencyKey: "v" };
    const wrong = await expectApiError(voidSale(db, s.owner, receipt.saleId, { ...input, version: 7 }, NOW), 409, "VERSION_CONFLICT");
    expect(wrong.extra.currentVersion).toBe(1);
    await voidSale(db, s.owner, receipt.saleId, input, NOW);
    expect((await voidSale(db, s.owner, receipt.saleId, input, NOW)).replayed).toBe(true);
    await expectApiError(voidSale(db, s.owner, receipt.saleId, { ...input, idempotencyKey: "v2" }, NOW), 409, "INVALID_STATE");
    expect(await s.stockOf("Susu Oat")).toBe(5_000);
    expect(await s.added()).toEqual({ sales: 1, movements: 6, events: 2 });
  });

  it("STAFF is refused and the attempt is audited", async () => {
    const s = await scenario();
    const { receipt } = await s.sell("k");
    await expectApiError(voidSale(db, s.staff, receipt.saleId, { reason: "coba", version: 1, idempotencyKey: "v" }, NOW), 403, "FORBIDDEN");
    const audit = await db.select().from(auditEvents).where(eq(auditEvents.outletId, s.owner.outletId));
    expect(audit.map((a) => a.action)).toContain("SALE_VOID_DENIED");
    expect(await s.stockOf("Susu Oat")).toBe(4_700);
  });
});

describe("receipts and adjustments (AT-18)", () => {
  it("receives goods with unit conversion, once per key", async () => {
    const s = await scenario();
    const input = { items: [{ itemId: s.itemId("Susu Oat"), qty: 2, unit: "L" }], reason: "Belanja pasar", idempotencyKey: "r" };
    const before = (await listInventory(db, s.owner)).items.find((i) => i.name === "Susu Oat")!.version;
    const first = await receiveStock(db, s.staff, input, NOW);
    expect(first.stock[0]).toMatchObject({ name: "Susu Oat", available: 7_000, version: before + 1 });
    expect((await receiveStock(db, s.staff, input, NOW)).replayed).toBe(true);
    expect(await s.stockOf("Susu Oat")).toBe(7_000);
    await expectApiError(receiveStock(db, s.staff, { ...input, reason: "Lain lagi" }, NOW), 409, "IDEMPOTENCY_CONFLICT");
  });

  it("rejects wrong units and bad quantities", async () => {
    const s = await scenario();
    const receive = (line: object) => receiveStock(db, s.owner, { items: [{ itemId: s.itemId("Susu Oat"), ...line }], reason: "Belanja", idempotencyKey: "r" }, NOW);
    await expectApiError(receive({ qty: 1, unit: "kg" }), 422, "INCOMPATIBLE_UNIT");
    for (const line of [{ qty: 1, unit: "pack" }, { qty: 0, unit: "ml" }, { qty: -5, unit: "ml" }, { qty: "5", unit: "ml" }]) {
      await expectApiError(receive(line), 400, "INVALID_INPUT");
    }
    expect(await s.stockOf("Susu Oat")).toBe(5_000);
  });

  it("a PO adds stock only when received, in parts, and never beyond the order", async () => {
    const s = await scenario();
    const plan = await createPlan(db, s.owner, { offerId: s.offerId("Paket Wisuda"), targetQty: 50, priceIdr: 22_000 }, NOW);
    if (plan.status !== "CREATED") throw new Error(plan.status);
    const { po } = await approveDraft(db, s.owner, plan.draftIds[0], { idempotencyKey: "p", version: 1 }, NOW);
    expect(await s.stockOf("Susu Oat")).toBe(5_000);
    const receive = (key: string, qty: number, name = "Susu Oat", unit = "L") =>
      receiveStock(db, s.staff, { items: [{ itemId: s.itemId(name), qty, unit }], reason: "Terima PO", poRef: po.id, idempotencyKey: key }, NOW);
    await receive("r1", 6);
    const over = await expectApiError(receive("r2", 5), 409, "OVER_RECEIPT");
    expect(over.extra.details).toMatchObject({ ordered: 10_000, remaining: 4_000 });
    await expectApiError(receive("r3", 1, "Cup & Kemasan Paket", "pcs"), 422, "NOT_IN_ORDER");
    await receive("r4", 4);
    expect(await s.stockOf("Susu Oat")).toBe(15_000);
  });

  it("lists the orders that still wait for goods, with what is left of each line", async () => {
    const s = await scenario();
    const other = await scenario();
    const order = async (targetQty: number, key: string, at: Date) => {
      const plan = await createPlan(db, s.owner, { offerId: s.offerId("Paket Wisuda"), targetQty, priceIdr: 22_000 }, at);
      if (plan.status !== "CREATED") throw new Error(plan.status);
      return (await approveDraft(db, s.owner, plan.draftIds[0], { idempotencyKey: key, version: plan.version }, at)).po;
    };
    const receive = (poRef: string | undefined, key: string, qty: number) =>
      receiveStock(db, s.staff, { items: [{ itemId: s.itemId("Susu Oat"), qty, unit: "ml" }], reason: "Terima", poRef, idempotencyKey: key }, NOW);
    expect(await listOpenOrders(db, s.owner)).toEqual({ items: [], nextCursor: null });
    const first = await order(50, "p1", NOW);
    const second = await order(40, "p2", new Date(NOW.getTime() + 60_000));

    await receive(undefined, "loose", 500); // bought without a PO
    await receive(first.id, "r1", 2_500.5);
    const { items } = await listOpenOrders(db, s.owner);
    expect(items.map((o) => o.poNumber)).toEqual([first.poNumber, second.poNumber]);
    expect(items[0]).toEqual({
      poRef: first.id,
      poNumber: first.poNumber,
      orderedAt: first.createdAt,
      supplierName: first.supplierName,
      lines: [{ itemId: s.itemId("Susu Oat"), name: "Susu Oat", unit: "ml", ordered: 10_000, received: 2_500.5, remaining: 7_499.5 }],
    });
    expect(items[1].lines[0].received).toBe(0);
    expect((await listOpenOrders(db, other.owner)).items).toEqual([]);
    await expectApiError(receiveStock(db, other.owner, { items: [{ itemId: other.itemId("Susu Oat"), qty: 1, unit: "L" }], reason: "Terima", poRef: first.id, idempotencyKey: "x" }, NOW), 404, "NOT_FOUND");

    await receive(first.id, "r2", 7_499.5);
    expect((await listOpenOrders(db, s.staff)).items.map((o) => o.poNumber)).toEqual([second.poNumber]);
  });

  it("only the OWNER corrects stock, never below zero", async () => {
    const s = await scenario();
    const adjust = (actor: typeof s.owner, delta: number, key: string) =>
      adjustStock(db, actor, { items: [{ itemId: s.itemId("Susu Oat"), delta, unit: "ml" }], reason: "Tumpah", idempotencyKey: key }, NOW);
    await expectApiError(adjust(s.staff, -100, "a"), 403, "FORBIDDEN");
    await expectApiError(adjust(s.owner, -5_001, "b"), 409, "INSUFFICIENT_STOCK");
    await adjust(s.owner, -250.5, "c");
    expect(await s.stockOf("Susu Oat")).toBe(4_749.5);
    const [move] = (await listMovements(db, s.staff)).items;
    expect(move).toMatchObject({ kind: "ADJUSTMENT", delta: -250.5, balanceAfter: 4_749.5, reason: "Tumpah" });
  });

  it("unknown stock is not treated as zero", async () => {
    const s = await scenario();
    await db.update(inventorySnapshots).set({ stockBaseUnit: null }).where(eq(inventorySnapshots.inventoryItemId, s.itemId("Susu Oat")));
    await expectApiError(s.sell("k"), 422, "STOCK_UNKNOWN");
    expect(await s.stockOf("Susu Oat")).toBeNull();
  });
});

describe("menu, demo reset and HTTP", () => {
  it("menu shows how many can be sold and why not", async () => {
    const s = await scenario();
    const menu = Object.fromEntries((await listCatalog(db, s.staff)).items.map((m) => [m.name, [m.maxQty, m.unavailableReason]]));
    expect(menu).toEqual({
      "Paket Wisuda": [16, null],
      "Kopi Susu Senja": [66, null],
      "Es Americano": [180, null],
      "Vanilla Latte": [53, null],
      "Es Teh Melati": [120, null],
      "Oat Latte Gula Aren": [25, null],
      "Es Kopi Gula Aren": [100, null],
      "Caramel Oat Latte": [0, "OUT_OF_STOCK"],
      "Matcha Latte": [0, "DATA_INCOMPLETE"],
    });
  });

  it("demo history: five weeks of stock that never goes negative and ends at the preset stock", async () => {
    const s = await scenario();
    await expectLedgerReconciles(s.owner.outletId);
    const moves = await db.select().from(stockMovements).where(eq(stockMovements.outletId, s.owner.outletId)).orderBy(asc(stockMovements.seq));
    expect(Math.min(...moves.map((m) => Number(m.balanceAfter)))).toBeGreaterThanOrEqual(0);
    expect(new Set(moves.map((m) => m.kind))).toEqual(new Set(["SALE", "VOID", "RECEIPT", "ADJUSTMENT"]));
    expect(moves.every((m, i) => i === 0 || m.createdAt >= moves[i - 1].createdAt)).toBe(true);
    expect(moves.at(-1)!.createdAt.getTime()).toBeLessThan(Date.now());
    const stock = Object.fromEntries((await listInventory(db, s.owner)).items.map((i) => [i.name, i.available]));
    expect(stock).toMatchObject({ "Susu Oat": 5_000, "Sirup Karamel": 0, "Espresso & Gula Aren": 100, "Cup & Kemasan Paket": 100 });
    const history = await db.select().from(sales).where(eq(sales.outletId, s.owner.outletId));
    expect(history.every((r) => r.isSynthetic)).toBe(true);
    expect(new Set(history.map((r) => new Date(r.createdAt.getTime() + 7 * 3_600_000).toISOString().slice(0, 10))).size).toBe(35);
    expect((await rowsOf(s.owner.outletId)).events).toBe(0);
  });

  it("demo history of Kedai Kopi Pagi holds whatever weekday the demo starts on", async () => {
    for (let day = 0; day < 7; day++) {
      const { actor } = await createDemoSession(db, "kedai-kopi-pagi", new Date(NOW.getTime() - day * 86_400_000));
      await expectLedgerReconciles(actor.outletId);
      const moves = await db.select().from(stockMovements).where(eq(stockMovements.outletId, actor.outletId));
      expect(Math.min(...moves.map((m) => Number(m.balanceAfter)))).toBeGreaterThanOrEqual(0);
      const stock = Object.fromEntries((await listInventory(db, actor)).items.map((i) => [i.name, i.available]));
      expect(stock).toMatchObject({ "Biji Kopi": 300, "Air Mineral": 30_000, "Es Batu": 12_000, "Cup & Kemasan": 150, Croissant: 24 });
    }
  }, 30_000);

  it("resetting a demo that has a received PO and a promo sale works", async () => {
    const s = await scenario();
    const plan = await createPlan(db, s.owner, { offerId: s.offerId("Paket Wisuda"), targetQty: 50, priceIdr: 22_000 }, NOW);
    if (plan.status !== "CREATED") throw new Error(plan.status);
    const { po } = await approveDraft(db, s.owner, plan.draftIds[0], { idempotencyKey: "p", version: 1 }, NOW);
    await receiveStock(db, s.owner, { items: [{ itemId: s.itemId("Susu Oat"), qty: 1, unit: "L" }], reason: "Terima PO", poRef: po.id, idempotencyKey: "r" }, NOW);
    await createSale(db, s.staff, { cart: [{ offerId: s.offerId("Paket Wisuda"), qty: 1 }], promoRef: plan.planId, idempotencyKey: "k" }, NOW);
    const fresh = await resetDemo(db, s.owner);
    expect(await rowsOf(s.owner.outletId)).toEqual({ sales: 0, movements: 0, events: 0 });
    expect((await listInventory(db, fresh.actor)).items.find((i) => i.name === "Susu Oat")!.available).toBe(5_000);
  });

  it("over HTTP: 201 with a receipt, and nothing financial for STAFF", async () => {
    const h = createHandlers(async () => db);
    const s = await scenario();
    const token = await signSession({ uid: s.staff.userId, wid: s.staff.workspaceId, oid: s.staff.outletId });
    const call = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
      new Request(`http://localhost${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { cookie: `aihq_session=${token}`, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const cart = [{ offerId: s.offerId("Paket Wisuda"), qty: 1 }];
    const res = await h.saleCreate(call("/api/pos/sales", { cart }, { "idempotency-key": "h1" }));
    expect(res.status).toBe(201);
    const bodies = [await res.text()];
    const plan = await createPlan(db, s.owner, { offerId: s.offerId("Paket Wisuda"), targetQty: 50, priceIdr: 22_000 }, new Date());
    if (plan.status !== "CREATED") throw new Error(plan.status);
    await approveDraft(db, s.owner, plan.draftIds[0], { idempotencyKey: "p", version: 1 });
    for (const r of [h.openOrders(call("/api/inventory/receipts")), h.salesList(call("/api/pos/sales")), h.catalogList(call("/api/catalog")), h.inventoryList(call("/api/inventory")), h.movementsList(call("/api/inventory/movements"))]) {
      const got = await r;
      expect(got.status).toBe(200);
      bodies.push(await got.text());
    }
    expect(bodies[1]).toContain("PO-");
    expect(bodies.join("\n")).not.toMatch(/hpp|unitCost|margin|supplier/i);
    expect(bodies[1]).not.toMatch(/idr|price|total/i);
    expect((await h.saleCreate(call("/api/pos/sales", { cart }, { "idempotency-key": "h2", origin: "https://evil.example" }))).status).toBe(403);
    expect((await h.saleCreate(new Request("http://localhost/api/pos/sales", { method: "POST", body: "{}" }))).status).toBe(401);
    expect((await h.stockAdjust(call("/api/inventory/adjustments", { items: [] }))).status).toBe(403);
    expect(await s.stockOf("Susu Oat")).toBe(4_700);
  });
});
