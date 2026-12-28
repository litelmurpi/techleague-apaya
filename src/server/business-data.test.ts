import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import type { PresetKey } from "@/db/presets";
import { catalogOffers, inventoryItems, supplierQuotes } from "@/db/schema";
import type { Database } from "@/db/types";
import { approveDraft, createPromoPlan, listAudit, listDrafts, listPurchaseOrders, reviseDraft } from "./approvals";
import { createItem, createOffer, createQuote, getPolicy, listQuotes, updateItem, updateOffer, updatePolicy, updateQuote } from "./business-data";
import { createDemoSession, switchDemoRole } from "./demo";
import { runHqChat } from "./hq-chat";
import { createSale, listCatalog, listSales } from "./pos";
import type { ActorScope } from "./session";
import { adjustStock, listInventory, listMovements, type OwnerStock } from "./stock";

let db: Database;
beforeAll(async () => {
  db = await createPgliteDb();
});

const NOW = new Date("2026-12-24T03:00:00.000Z");
const owner = async (preset: PresetKey = "kedai-kopi-senja") => (await createDemoSession(db, preset, NOW)).actor;
let sent = 0;
const say = (actor: ActorScope, message: string) => runHqChat(db, actor, { clientMessageId: `m-${++sent}`, route: "HQ", message }, NOW);
const item = async (actor: ActorScope, name: string) => (await listInventory(db, actor)).items.find((i) => i.name === name) as OwnerStock;
const offer = async (actor: ActorScope, name: string) => (await listCatalog(db, actor, { includeInactive: true })).items.find((o) => o.name === name)!;
const quote = async (actor: ActorScope, supplier: string, itemName: string) => (await listQuotes(db, actor)).items.find((q) => q.supplierName === supplier && q.itemName === itemName)!;
const actions = async (actor: ActorScope) => (await listAudit(db, actor)).items.map((a) => a.action);
const code = (c: string, status: number) => ({ code: c, status });

describe("Data Usaha: ingredients", () => {
  it("AT-02: Matcha Latte is refused until its cost is filled in, then the same request goes through", async () => {
    const actor = await owner();
    const before = await say(actor, "Siapkan 10 cup Matcha Latte harga Rp25.000.");
    expect(before.plan).toBeNull();
    expect(before.messages.at(-1)!.cards).toContainEqual(expect.objectContaining({ type: "clarify", href: "/dashboard/data" }));

    const matcha = await item(actor, "Bubuk Matcha");
    expect(matcha.unitCostIdr).toBeNull();
    const saved = await updateItem(db, actor, { id: matcha.itemId, version: matcha.itemVersion, unitCostIdr: 400 }, NOW);
    expect(saved).toMatchObject({ unitCostIdr: 400, itemVersion: 2, version: matcha.version });

    const after = await say(actor, "Siapkan 10 cup Matcha Latte harga Rp25.000.");
    expect(after.plan).toMatchObject({ offerName: "Matcha Latte", hppIdr: 15 * 400 + 200 * 24 });
    expect((await listAudit(db, actor)).items.find((a) => a.action === "ITEM_UPDATED")!.payload).toEqual({ name: "Bubuk Matcha", changes: ["biaya kosong → Rp400/g"] });
  });

  it("creates an ingredient with its opening stock in the ledger, and keeps an uncounted one apart from zero", async () => {
    const actor = await owner();
    const flour = await createItem(db, actor, { name: "  Tepung   Terigu ", kind: "RAW_MATERIAL", unit: "g", unitCostIdr: 12.5, stock: 2_500, isPerishable: false }, NOW);
    expect(flour).toMatchObject({ name: "Tepung Terigu", available: 2_500, unitCostIdr: 12.5 });
    expect((await listMovements(db, actor, { itemId: flour.itemId })).items).toMatchObject([{ kind: "ADJUSTMENT", delta: 2_500, balanceAfter: 2_500, reason: "Stok awal" }]);

    const sugar = await createItem(db, actor, { name: "Gula Halus", kind: "RAW_MATERIAL", unit: "g" }, NOW);
    expect(sugar).toMatchObject({ available: null, unitCostIdr: null });
    const count = (counted: number, version: number, key: string) =>
      adjustStock(db, actor, { items: [{ itemId: sugar.itemId, counted, unit: "g", version }], reason: "Hitung stok", idempotencyKey: key }, NOW);
    expect((await count(0, sugar.version, "c1")).stock[0]).toMatchObject({ available: 0, version: 2 });
    expect((await count(750, 2, "c2")).stock[0].available).toBe(750);
    expect((await count(750, 2, "c2")).replayed).toBe(true);
    await expect(count(500, 2, "c3")).rejects.toMatchObject(code("VERSION_CONFLICT", 409)); // stock moved since version 2
    await expect(count(750, 3, "c4")).rejects.toMatchObject(code("INVALID_INPUT", 400));
    await expect(count(-1, 3, "c5")).rejects.toMatchObject(code("INVALID_INPUT", 400));
  });

  it("a count with a stale stock version does not overwrite a sale made meanwhile", async () => {
    const actor = await owner();
    const oat = await item(actor, "Susu Oat");
    const wisuda = await offer(actor, "Paket Wisuda");
    await createSale(db, actor, { cart: [{ offerId: wisuda.id, qty: 1, sellingPriceIdr: 22_000 }], idempotencyKey: "s" }, NOW);
    const counted = adjustStock(db, actor, { items: [{ itemId: oat.itemId, counted: 5, unit: "L", version: oat.version }], reason: "Hitung stok", idempotencyKey: "c" }, NOW);
    await expect(counted).rejects.toMatchObject(code("VERSION_CONFLICT", 409));
    expect((await item(actor, "Susu Oat")).available).toBe(4_700);
  });

  it("refuses bad values, duplicates and stale versions without writing", async () => {
    const actor = await owner();
    const oat = await item(actor, "Susu Oat");
    const base = { name: "Kakao", kind: "RAW_MATERIAL", unit: "g" };
    for (const body of [{ ...base, name: "K" }, { ...base, kind: "X" }, { ...base, unit: "kg" }, { ...base, unitCostIdr: -1 }, { ...base, unitCostIdr: "24" }, { ...base, unitCostIdr: 1e12 }, { ...base, stock: -5 }]) {
      await expect(createItem(db, actor, body, NOW)).rejects.toMatchObject(code("INVALID_INPUT", 400));
    }
    await expect(createItem(db, actor, { ...base, name: "susu oat" }, NOW)).rejects.toMatchObject(code("DUPLICATE_NAME", 409));
    await expect(updateItem(db, actor, { id: oat.itemId, unitCostIdr: 30 }, NOW)).rejects.toMatchObject(code("INVALID_INPUT", 400));
    await updateItem(db, actor, { id: oat.itemId, version: 1, unitCostIdr: 25 }, NOW);
    await expect(updateItem(db, actor, { id: oat.itemId, version: 1, unitCostIdr: 30 }, NOW)).rejects.toMatchObject({ ...code("VERSION_CONFLICT", 409), extra: { currentVersion: 2 } });
    expect(await item(actor, "Susu Oat")).toMatchObject({ unitCostIdr: 25, itemVersion: 2 });
    // Saving the same values is not a change.
    await updateItem(db, actor, { id: oat.itemId, version: 2, unitCostIdr: 25, isPerishable: true }, NOW);
    expect((await item(actor, "Susu Oat")).itemVersion).toBe(2);
    expect((await actions(actor)).filter((a) => a === "ITEM_UPDATED")).toHaveLength(1);
  });
});

describe("Data Usaha: menu", () => {
  it("a new menu item can be sold and planned right away", async () => {
    const actor = await owner();
    const oat = await item(actor, "Susu Oat");
    const cup = await item(actor, "Cup & Kemasan Paket");
    const created = await createOffer(db, actor, { name: "Oat Steamer", priceIdr: 15_000, components: [{ itemId: oat.itemId, qty: 0.2, unit: "L" }, { itemId: cup.itemId, qty: 1 }] }, NOW);
    expect(created).toMatchObject({ version: 1, active: true, maxQty: 25, components: expect.arrayContaining([{ itemId: oat.itemId, name: "Susu Oat", qty: 200, unit: "ml" }]) });
    await createSale(db, actor, { cart: [{ offerId: created.id, qty: 2, sellingPriceIdr: 15_000 }], idempotencyKey: "s" }, NOW);
    expect((await item(actor, "Susu Oat")).available).toBe(4_600);
    expect((await say(actor, "Siapkan 10 cup Oat Steamer harga Rp15.000.")).plan).toMatchObject({ offerName: "Oat Steamer", hppIdr: 200 * 24 + 1_500 });
  });

  it("a price or recipe edit makes a new version and leaves past sales alone", async () => {
    const actor = await owner();
    const wisuda = await offer(actor, "Paket Wisuda");
    await createSale(db, actor, { cart: [{ offerId: wisuda.id, qty: 1, sellingPriceIdr: 22_000 }], idempotencyKey: "s" }, NOW);
    const components = wisuda.components.map((c) => ({ itemId: c.itemId, qty: c.name === "Susu Oat" ? 250 : c.qty, unit: c.unit }));
    const edited = await updateOffer(db, actor, { id: wisuda.id, version: wisuda.version, name: "Paket Wisuda Hemat", priceIdr: 20_000, components }, NOW);
    expect(edited).toMatchObject({ name: "Paket Wisuda Hemat", priceIdr: 20_000, version: wisuda.version + 1 });
    expect(edited.components).toHaveLength(3);
    expect((await listSales(db, actor, 1)).items[0]).toMatchObject({ totalIdr: 22_000, lines: [{ name: "Paket Wisuda", priceIdr: 22_000 }] });
    await expect(createSale(db, actor, { cart: [{ offerId: wisuda.id, qty: 1, sellingPriceIdr: 22_000 }], idempotencyKey: "s2" }, NOW)).rejects.toMatchObject(code("PRICE_CHANGED", 409));
    const log = (await listAudit(db, actor)).items.find((a) => a.action === "OFFER_UPDATED")!;
    expect((log.payload as { changes: string[] }).changes).toEqual(["nama Paket Wisuda → Paket Wisuda Hemat", "harga Rp22.000 → Rp20.000", expect.stringContaining("Susu Oat 250 ml")]);
  });

  it("an inactive item leaves the till and the chat, and cannot start a plan", async () => {
    const actor = await owner();
    const wisuda = await offer(actor, "Paket Wisuda");
    await updateOffer(db, actor, { id: wisuda.id, version: 1, active: false }, NOW);
    expect((await listCatalog(db, actor)).items.some((o) => o.id === wisuda.id)).toBe(false);
    expect((await say(actor, "Siapkan 50 Paket Wisuda harga Rp22.000.")).plan).toBeNull();
    await expect(createPromoPlan(db, actor, { offerId: wisuda.id, targetQty: 50, priceIdr: 22_000, idempotencyKey: "p" }, NOW)).rejects.toMatchObject(code("OFFER_INACTIVE", 409));
  });

  it("deactivating a menu item makes its open draft STALE, and approving it creates no PO", async () => {
    const actor = await owner();
    await say(actor, "Siapkan 50 Paket Wisuda harga Rp22.000.");
    const [draft] = await listDrafts(db, actor, {}, NOW);
    expect(draft.status).toBe("PENDING");
    const wisuda = await offer(actor, "Paket Wisuda");
    const off = await updateOffer(db, actor, { id: wisuda.id, version: wisuda.version, active: false }, NOW);
    expect((await listDrafts(db, actor, {}, NOW))[0]).toMatchObject({ status: "STALE", staleDiff: ["Paket Wisuda sedang nonaktif"] });

    // Active again before anyone tried to approve: nothing the draft was computed from has changed.
    const on = await updateOffer(db, actor, { id: wisuda.id, version: off.version, active: true }, NOW);
    expect((await listDrafts(db, actor, {}, NOW))[0]).toMatchObject({ status: "PENDING", staleDiff: [] });

    await updateOffer(db, actor, { id: wisuda.id, version: on.version, active: false }, NOW);
    await expect(approveDraft(db, actor, draft.id, { idempotencyKey: "k", version: 1 }, NOW)).rejects.toMatchObject(code("STALE", 409));
    await expect(reviseDraft(db, actor, draft.id, {}, NOW)).rejects.toMatchObject(code("OFFER_INACTIVE", 409));
    expect(await listPurchaseOrders(db, actor)).toHaveLength(0);
  });

  it("saves the smallest recipe change the database can hold, and nothing when only the order differs", async () => {
    const actor = await owner();
    const wisuda = await offer(actor, "Paket Wisuda");
    const withOat = (qty: number) => wisuda.components.map((c) => ({ itemId: c.itemId, qty: c.name === "Susu Oat" ? qty : c.qty, unit: c.unit }));
    let version = wisuda.version;
    for (const qty of [300.001, 300.002, 1_250, 1_255]) {
      const saved = await updateOffer(db, actor, { id: wisuda.id, version, components: withOat(qty) }, NOW);
      expect(saved.version).toBe(++version);
      expect(saved.components.find((c) => c.name === "Susu Oat")!.qty).toBe(qty);
    }
    const log = async () => (await listAudit(db, actor)).items.filter((a) => a.action === "OFFER_UPDATED");
    expect(JSON.stringify((await log())[0].payload)).toMatch(/Susu Oat 1\.250 ml.*Susu Oat 1\.255 ml/);
    expect((await updateOffer(db, actor, { id: wisuda.id, version, components: withOat(1_255).reverse() }, NOW)).version).toBe(version);
    expect(await log()).toHaveLength(4);
  });

  it("refuses unusable recipes and another outlet's ingredients", async () => {
    const actor = await owner();
    const other = await owner();
    const oat = await item(actor, "Susu Oat");
    const foreign = await item(other, "Susu Oat");
    const make = (components: unknown) => createOffer(db, actor, { name: "Coba", components }, NOW);
    for (const components of [undefined, [], [{ itemId: oat.itemId, qty: 0 }], [{ itemId: oat.itemId }], [{ itemId: oat.itemId, qty: 0.00001 }], [{ itemId: oat.itemId, qty: 1 }, { itemId: oat.itemId, qty: 2 }], [{ itemId: foreign.itemId, qty: 1 }]]) {
      await expect(make(components)).rejects.toMatchObject(code("INVALID_INPUT", 400));
    }
    await expect(make([{ itemId: oat.itemId, qty: 1, unit: "kg" }])).rejects.toMatchObject(code("INCOMPATIBLE_UNIT", 422));
    await expect(createOffer(db, actor, { name: "paket wisuda", components: [{ itemId: oat.itemId, qty: 1 }] }, NOW)).rejects.toMatchObject(code("DUPLICATE_NAME", 409));
    expect(await db.select().from(catalogOffers).where(eq(catalogOffers.name, "Coba"))).toHaveLength(0);
  });
});

describe("Data Usaha: quotes, policy and drafts", () => {
  it("AT-05: a new quote gives an ingredient without a supplier a PO draft", async () => {
    const actor = await owner();
    const caramel = await item(actor, "Sirup Karamel");
    const menu = await offer(actor, "Caramel Oat Latte");
    const input = { offerId: menu.id, targetQty: 5, priceIdr: 25_000 };
    await createPromoPlan(db, actor, { ...input, idempotencyKey: "p1" }, NOW);
    const [blocked] = await listDrafts(db, actor, {}, NOW);
    expect(blocked.status).toBe("BLOCKED");

    const body = { itemId: caramel.itemId, supplierName: "kopisupply", packQty: 750, packLabel: "Botol 750 ml", packPriceIdr: 45_000, moq: 1, leadTimeDays: 2 };
    const created = await createQuote(db, actor, body, NOW);
    expect(created).toMatchObject({ supplierName: "KopiSupply", unit: "ml", active: true, version: 1 }); // joins the known supplier
    await expect(createQuote(db, actor, body, NOW)).rejects.toMatchObject(code("DUPLICATE_QUOTE", 409));
    for (const bad of [{ packQty: 0 }, { packPriceIdr: 0 }, { packPriceIdr: 10.5 }, { moq: 0 }, { leadTimeDays: -1 }, { packLabel: "" }]) {
      await expect(createQuote(db, actor, { ...body, packQty: 500, ...bad }, NOW)).rejects.toMatchObject(code("INVALID_INPUT", 400));
    }
    const plan = await createPromoPlan(db, actor, { ...input, targetQty: 6, idempotencyKey: "p2" }, NOW);
    expect((await listDrafts(db, actor, {}, NOW)).find((d) => plan.draftIds.includes(d.id))).toMatchObject({ status: "PENDING", supplierName: "KopiSupply", totalIdr: 45_000 });
  });

  it("saves a small change in pack size", async () => {
    const actor = await owner();
    const q = await quote(actor, "FreshDairy", "Susu Oat");
    let version = q.version;
    for (const packQty of [1_250, 1_255, 1_255.0001]) {
      expect(await updateQuote(db, actor, { id: q.id, version, packQty }, NOW)).toMatchObject({ packQty, version: ++version });
    }
    expect((await updateQuote(db, actor, { id: q.id, version, packQty: 1_255.0001 }, NOW)).version).toBe(version);
    expect((await listAudit(db, actor)).items.find((a) => a.action === "QUOTE_UPDATED")!.payload).toMatchObject({ changes: ["isi 1.255 ml → 1.255,0001 ml"] });
  });

  it("AT-08: every kind of edit makes an open draft STALE and blocks its approval", async () => {
    const edits: [string, (a: ActorScope) => Promise<unknown>][] = [
      ["Biaya Susu Oat", async (a) => { const i = await item(a, "Susu Oat"); return updateItem(db, a, { id: i.itemId, version: i.itemVersion, unitCostIdr: 26 }, NOW); }],
      ["Stok Susu Oat", async (a) => { const i = await item(a, "Susu Oat"); return adjustStock(db, a, { items: [{ itemId: i.itemId, counted: 4_000, unit: "ml", version: i.version }], reason: "Hitung stok", idempotencyKey: "c" }, NOW); }],
      ["Penawaran FreshDairy", async (a) => { const q = await quote(a, "FreshDairy", "Susu Oat"); return updateQuote(db, a, { id: q.id, version: q.version, packPriceIdr: 25_000 }, NOW); }],
      ["Batas margin", async (a) => updatePolicy(db, a, { version: 1, marginMinPct: 40 }, NOW)],
      ["Komposisi paket berubah", async (a) => { const o = await offer(a, "Paket Wisuda"); return updateOffer(db, a, { id: o.id, version: o.version, components: o.components.slice(0, 2) }, NOW); }],
    ];
    for (const [diff, edit] of edits) {
      const actor = await owner();
      await say(actor, "Siapkan 50 Paket Wisuda harga Rp22.000.");
      const [draft] = await listDrafts(db, actor, {}, NOW);
      expect(draft.status, diff).toBe("PENDING");
      await edit(actor);
      const [viewed] = await listDrafts(db, actor, {}, NOW);
      expect(viewed.status, diff).toBe("STALE");
      expect(viewed.staleDiff!.join(" "), diff).toContain(diff);
      await expect(approveDraft(db, actor, draft.id, { idempotencyKey: "k", version: 1 }, NOW), diff).rejects.toMatchObject(code("STALE", 409));
    }
  }, 20_000); // five demos: over the default five seconds on a slow machine

  it("the policy guards the next plan, may have no spending limit, and never reaches 100% margin", async () => {
    const actor = await owner();
    expect(await getPolicy(db, actor)).toEqual({ version: 1, marginMinPct: 35, spendingLimitIdr: 300_000 });
    expect(await updatePolicy(db, actor, { version: 1, marginMinPct: 45.5, spendingLimitIdr: null }, NOW)).toEqual({ version: 2, marginMinPct: 45.5, spendingLimitIdr: null });
    expect((await say(actor, "Siapkan 50 Paket Wisuda harga Rp22.000.")).plan).toBeNull(); // 43,18% margin
    for (const bad of [{ marginMinPct: 100 }, { marginMinPct: -1 }, { marginMinPct: null }, { spendingLimitIdr: 0 }, { spendingLimitIdr: 1.5 }]) {
      await expect(updatePolicy(db, actor, { version: 2, ...bad }, NOW)).rejects.toMatchObject(code("INVALID_INPUT", 400));
    }
    await expect(updatePolicy(db, actor, { version: 1, marginMinPct: 10 }, NOW)).rejects.toMatchObject(code("VERSION_CONFLICT", 409));
  });

  it("AT-09: STAFF is refused and audited on every write, and cannot read quotes, policy or cost", async () => {
    const actor = await owner();
    const staff = (await switchDemoRole(db, actor, "STAFF")).actor;
    for (const write of [createItem, updateItem, createOffer, updateOffer, createQuote, updateQuote, updatePolicy]) {
      await expect(write(db, staff, {}, NOW)).rejects.toMatchObject({ status: 403 });
    }
    await expect(listQuotes(db, staff)).rejects.toMatchObject({ status: 403 });
    await expect(getPolicy(db, staff)).rejects.toMatchObject({ status: 403 });
    expect(Object.keys((await listInventory(db, staff)).items[0]).sort()).toEqual(["asOf", "available", "itemId", "name", "unit", "version"]);
    expect((await actions(actor)).filter((a) => a.endsWith("_DENIED")).sort()).toEqual(
      ["ITEM_CREATE", "ITEM_UPDATE", "OFFER_CREATE", "OFFER_UPDATE", "POLICY_UPDATE", "QUOTE_CREATE", "QUOTE_UPDATE"].map((a) => `${a}_DENIED`)
    );
  });

  it("another outlet's rows are not found and stay unchanged", async () => {
    const actor = await owner();
    const other = await owner();
    const oat = await item(other, "Susu Oat");
    const menu = await offer(other, "Paket Wisuda");
    const q = await quote(other, "FreshDairy", "Susu Oat");
    await expect(updateItem(db, actor, { id: oat.itemId, version: 1, unitCostIdr: 1 }, NOW)).rejects.toMatchObject({ status: 404 });
    await expect(updateOffer(db, actor, { id: menu.id, version: 1, priceIdr: 1 }, NOW)).rejects.toMatchObject({ status: 404 });
    await expect(updateQuote(db, actor, { id: q.id, version: 1, packPriceIdr: 1 }, NOW)).rejects.toMatchObject({ status: 404 });
    await expect(createQuote(db, actor, { itemId: oat.itemId, supplierName: "Lain", packQty: 1, packLabel: "x", packPriceIdr: 1, moq: 1, leadTimeDays: 1 }, NOW)).rejects.toMatchObject({ status: 404 });
    expect(Number((await db.select().from(inventoryItems).where(eq(inventoryItems.id, oat.itemId)))[0].unitCostIdr)).toBe(24);
    expect((await db.select().from(supplierQuotes).where(eq(supplierQuotes.id, q.id)))[0].pricePerPackIdr).toBe(24_000);
  });
});
