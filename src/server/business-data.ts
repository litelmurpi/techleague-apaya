import { and, asc, eq } from "drizzle-orm";
import { OWN_BUSINESS } from "@/db/presets";
import { catalogOffers, inventoryItems, inventorySnapshots, offerComponents, outlets, supplierQuotes, workspaces } from "@/db/schema";
import type { Database, Tx } from "@/db/types";
import { exactQty } from "@/lib/number-input";
import { formatPct, formatRupiah, normalizeQty, type BaseUnit, type InputUnit, type ItemKind } from "@/lib/umkm-engine";
import { BUSINESS_TYPE_LABEL, type BusinessType } from "@/lib/workspace-model";
import { writeAudit } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import { listCatalog } from "./pos";
import type { ActorScope } from "./session";
import { INPUT_UNITS, listInventory, lockOutlet, recordCount, round4, type OwnerStock } from "./stock";
import { isUuid } from "./validate";

// Data Usaha: the owner's edits to menu, ingredients, supplier quotes and policy.
// Every write locks the outlet row, so PO approval never compares a draft with half-changed data. Nothing here
// touches drafts: a draft whose source data changed is reported STALE by its hash (AT-08).

type Body = Record<string, unknown>;
type Entity = "ITEM" | "OFFER" | "QUOTE" | "POLICY";
const ENTITY_TYPE: Record<Entity, string> = { ITEM: "inventory_item", OFFER: "catalog_offer", QUOTE: "supplier_quote", POLICY: "outlet" };

const KINDS: readonly ItemKind[] = ["RAW_MATERIAL", "SKU_PRODUCT", "PACKAGING"];
const UNITS: readonly BaseUnit[] = ["g", "ml", "pcs"];
/** numeric(12,4) columns, and integer Rupiah columns, both hold this. */
const MAX_AMOUNT = 99_999_999;
const MAX_COMPONENTS = 30;

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export const invalid = (field: string, message: string) => new ApiError(400, "INVALID_INPUT", message, { fieldErrors: { [field]: message } });

export function textField(body: Body, field: string, label: string, min: number, max: number): string {
  const value = typeof body[field] === "string" ? (body[field] as string).trim().replace(/\s+/g, " ") : "";
  if (value.length < min || value.length > max) throw invalid(field, `${label} harus ${min} sampai ${max} karakter.`);
  return value;
}

function numberField(body: Body, field: string, label: string, rule: { min: number; max?: number; integer?: boolean }): number {
  const { min, max = MAX_AMOUNT, integer = false } = rule;
  const raw = body[field];
  const value = typeof raw === "number" && Number.isFinite(raw) ? (integer ? raw : round4(raw)) : NaN;
  if (!(value >= min && value <= max) || (integer && !Number.isInteger(value))) {
    const smallest = min === 0.0001 ? "lebih dari 0" : `minimal ${min}`;
    throw invalid(field, `${label} harus ${integer ? "bilangan bulat" : "angka"} ${smallest}${max < MAX_AMOUNT ? ` dan paling banyak ${max}` : ""}.`);
  }
  return value;
}

function flagField(body: Body, field: string): boolean {
  if (typeof body[field] !== "boolean") throw invalid(field, "Pilihan harus ya atau tidak.");
  return body[field] as boolean;
}

function oneOf<T extends string>(body: Body, field: string, label: string, options: readonly T[]): T {
  if (!options.includes(body[field] as T)) throw invalid(field, `${label} tidak dikenal.`);
  return body[field] as T;
}

/** `null` clears the value (AT-02: a cost that is not known yet), which is not the same as 0. */
const orNull = <T,>(body: Body, field: string, read: () => T): T | null => (body[field] === null ? null : read());

/** Only fields present in the request; `create` fields are always read, so a missing one is reported. */
const has = (body: Body, field: string) => body[field] !== undefined;

const costOf = (b: Body) => orNull(b, "unitCostIdr", () => numberField(b, "unitCostIdr", "Biaya satuan", { min: 0 }));
const priceOf = (b: Body) => orNull(b, "priceIdr", () => numberField(b, "priceIdr", "Harga jual", { min: 1, integer: true }));
// numeric(5,2): two decimals. 100% would make every price fail.
const marginOf = (b: Body) => Math.round(numberField(b, "marginMinPct", "Batas margin", { min: 0, max: 99.99 }) * 100) / 100;
const limitOf = (b: Body) => orNull(b, "spendingLimitIdr", () => numberField(b, "spendingLimitIdr", "Batas belanja", { min: 1, integer: true }));
const itemNameOf = (b: Body) => textField(b, "name", "Nama komponen", 2, 80);
const offerNameOf = (b: Body) => textField(b, "name", "Nama produk", 3, 80);

// ---------------------------------------------------------------------------
// Shared write path
// ---------------------------------------------------------------------------

async function requireOwner(db: Database, actor: ActorScope, action: string, entity: Entity): Promise<void> {
  if (actor.role === "OWNER") return;
  await writeAudit(db, {
    actor,
    action: `${action}_DENIED`,
    entityType: ENTITY_TYPE[entity],
    entityId: actor.outletId,
    payload: { reason: "Hanya OWNER yang dapat mengubah data usaha." },
  });
  throw forbidden();
}

function assertVersion(sent: unknown, current: number): void {
  if (!Number.isInteger(sent)) throw invalid("version", "Versi data wajib disertakan.");
  if (sent !== current) {
    throw new ApiError(409, "VERSION_CONFLICT", "Data ini sudah diubah dari tempat lain. Muat ulang lalu ulangi perubahanmu.", { currentVersion: current });
  }
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function assertUnique(rows: { id: string; name: string }[], name: string, selfId?: string): void {
  if (rows.some((r) => r.id !== selfId && sameName(r.name, name))) {
    throw new ApiError(409, "DUPLICATE_NAME", `${name} sudah ada.`, { fieldErrors: { name: "Pakai nama lain." } });
  }
}

/** Lists what really changed as "label lama → baru", so an unchanged save writes nothing. The texts must show every stored digit. */
function changesOf(pairs: [label: string, before: string, after: string, changed?: boolean][]): string[] {
  return pairs.filter(([, before, after, changed = before !== after]) => changed).map(([label, before, after]) => `${label} ${before} → ${after}`);
}

const yesNo = (v: boolean) => (v ? "ya" : "tidak");
const costText = (v: number | null, unit: string) => (v === null ? "kosong" : `Rp${v.toLocaleString("id-ID", { maximumFractionDigits: 4 })}/${unit}`);
const rupiahText = (v: number | null, empty: string) => (v === null ? empty : formatRupiah(v));

// ---------------------------------------------------------------------------
// Ingredients and SKUs
// ---------------------------------------------------------------------------

/** The row as GET /api/inventory gives it to the owner. */
const readItem = async (tx: Tx, actor: ActorScope, itemId: string) => (await listInventory(tx, actor)).items.find((i) => i.itemId === itemId) as OwnerStock;

const itemsOf = (tx: Tx, actor: ActorScope) => tx.select().from(inventoryItems).where(eq(inventoryItems.outletId, actor.outletId));

export async function createItem(db: Database, actor: ActorScope, body: Body, now = new Date()) {
  await requireOwner(db, actor, "ITEM_CREATE", "ITEM");
  const name = itemNameOf(body);
  const kind = oneOf(body, "kind", "Jenis komponen", KINDS);
  const unit = oneOf(body, "unit", "Satuan dasar", UNITS);
  const cost = has(body, "unitCostIdr") ? costOf(body) : null;
  const perishable = has(body, "isPerishable") ? flagField(body, "isPerishable") : false;
  const stock = has(body, "stock") ? orNull(body, "stock", () => numberField(body, "stock", "Stok awal", { min: 0 })) : null;

  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor.outletId);
    assertUnique(await itemsOf(tx, actor), name);
    const [item] = await tx
      .insert(inventoryItems)
      .values({ outletId: actor.outletId, name, itemKind: kind, baseUnit: unit, unitCostIdr: cost?.toFixed(4) ?? null, isPerishable: perishable, updatedAt: now })
      .returning();
    await tx.insert(inventorySnapshots).values({ inventoryItemId: item.id, stockBaseUnit: null, updatedAt: now });
    await writeAudit(tx, { actor, action: "ITEM_CREATED", entityType: ENTITY_TYPE.ITEM, entityId: item.id, payload: { name, changes: [`biaya ${costText(cost, unit)}`] } });
    if (stock !== null) {
      await recordCount(tx, actor, { itemId: item.id, counted: stock, unit, version: 1, reason: "Stok awal", key: `opening-${item.id}` }, now);
    }
    return readItem(tx, actor, item.id);
  });
}

/** The base unit is fixed: recipes, the stock ledger and quotes are all recorded in it. */
export async function updateItem(db: Database, actor: ActorScope, body: Body, now = new Date()) {
  await requireOwner(db, actor, "ITEM_UPDATE", "ITEM");
  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor.outletId);
    const rows = await itemsOf(tx, actor);
    const row = isUuid(body.id) ? rows.find((r) => r.id === (body.id as string).toLowerCase()) : undefined;
    if (!row) throw notFound("Komponen");
    assertVersion(body.version, row.version);
    const before = { name: row.name, cost: row.unitCostIdr === null ? null : Number(row.unitCostIdr), kind: row.itemKind, perishable: row.isPerishable };
    const after = {
      name: has(body, "name") ? itemNameOf(body) : before.name,
      cost: has(body, "unitCostIdr") ? costOf(body) : before.cost,
      kind: has(body, "kind") ? oneOf(body, "kind", "Jenis komponen", KINDS) : before.kind,
      perishable: has(body, "isPerishable") ? flagField(body, "isPerishable") : before.perishable,
    };
    assertUnique(rows, after.name, row.id);
    const changes = changesOf([
      ["nama", before.name, after.name],
      ["biaya", costText(before.cost, row.baseUnit), costText(after.cost, row.baseUnit)],
      ["jenis", before.kind, after.kind],
      ["mudah basi", yesNo(before.perishable), yesNo(after.perishable)],
    ]);
    if (changes.length) {
      await tx
        .update(inventoryItems)
        .set({ name: after.name, unitCostIdr: after.cost?.toFixed(4) ?? null, itemKind: after.kind, isPerishable: after.perishable, version: row.version + 1, updatedAt: now })
        .where(eq(inventoryItems.id, row.id));
      await writeAudit(tx, { actor, action: "ITEM_UPDATED", entityType: ENTITY_TYPE.ITEM, entityId: row.id, payload: { name: before.name, changes } });
    }
    return readItem(tx, actor, row.id);
  });
}

// ---------------------------------------------------------------------------
// Menu and bundles
// ---------------------------------------------------------------------------

type Recipe = { itemId: string; name: string; qty: number; unit: BaseUnit }[];

function parseRecipe(raw: unknown, items: (typeof inventoryItems.$inferSelect)[]): Recipe {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_COMPONENTS) throw invalid("components", `Isi 1 sampai ${MAX_COMPONENTS} komponen.`);
  const recipe = raw.map((entry: unknown) => {
    const line = (typeof entry === "object" && entry !== null ? entry : {}) as Body;
    // Another outlet's item is simply not in this list.
    const item = isUuid(line.itemId) ? items.find((i) => i.id === (line.itemId as string).toLowerCase()) : undefined;
    if (!item) throw invalid("components", "Komponen tidak ditemukan.");
    const unit = line.unit ?? item.baseUnit;
    if (typeof unit !== "string" || !INPUT_UNITS.includes(unit)) throw invalid("components", "Satuan harus g, kg, ml, L, atau pcs.");
    if (typeof line.qty !== "number" || !Number.isFinite(line.qty)) throw invalid("components", `Isi takaran ${item.name}.`);
    const normalized = normalizeQty(line.qty, unit as InputUnit, item.baseUnit as BaseUnit);
    if (!normalized.ok) throw new ApiError(422, "INCOMPATIBLE_UNIT", `${item.name} dicatat dalam ${item.baseUnit}, bukan ${unit}.`);
    const qty = round4(normalized.qty);
    if (!(qty > 0 && qty <= MAX_AMOUNT)) throw invalid("components", `Takaran ${item.name} harus lebih dari 0.`);
    return { itemId: item.id, name: item.name, qty, unit: item.baseUnit as BaseUnit };
  });
  if (new Set(recipe.map((r) => r.itemId)).size !== recipe.length) throw invalid("components", "Komponen yang sama hanya boleh ditulis sekali.");
  return recipe;
}

const recipeText = (recipe: Recipe) =>
  [...recipe]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((r) => `${r.name} ${exactQty(r.qty, r.unit)}`)
    .join(" + ");

/** Same ingredients in the same stored quantities; the order does not matter. */
const sameRecipe = (a: Recipe, b: Recipe) =>
  a.length === b.length && a.every((x) => b.some((y) => y.itemId === x.itemId && y.unit === x.unit && y.qty === x.qty));

const readOffer = async (tx: Tx, actor: ActorScope, offerId: string) => (await listCatalog(tx, actor, { includeInactive: true })).items.find((o) => o.id === offerId)!;

const offersOf = (tx: Tx, actor: ActorScope) => tx.select().from(catalogOffers).where(eq(catalogOffers.outletId, actor.outletId));

const insertRecipe = (tx: Tx, offerId: string, recipe: Recipe) =>
  tx.insert(offerComponents).values(recipe.map((r) => ({ offerId, inventoryItemId: r.itemId, qtyBaseUnit: r.qty.toFixed(4) })));

export async function createOffer(db: Database, actor: ActorScope, body: Body, now = new Date()) {
  await requireOwner(db, actor, "OFFER_CREATE", "OFFER");
  const name = offerNameOf(body);
  const price = has(body, "priceIdr") ? priceOf(body) : null;
  const isBundle = has(body, "isBundle") ? flagField(body, "isBundle") : false;
  const active = has(body, "active") ? flagField(body, "active") : true;

  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor.outletId);
    assertUnique(await offersOf(tx, actor), name);
    const recipe = parseRecipe(body.components, await itemsOf(tx, actor));
    const [offer] = await tx.insert(catalogOffers).values({ outletId: actor.outletId, name, priceIdr: price, isBundle, isActive: active, updatedAt: now }).returning();
    await insertRecipe(tx, offer.id, recipe);
    await writeAudit(tx, {
      actor,
      action: "OFFER_CREATED",
      entityType: ENTITY_TYPE.OFFER,
      entityId: offer.id,
      payload: { name, changes: [`harga ${rupiahText(price, "belum diisi")}`, `resep ${recipeText(recipe)}`] },
    });
    return readOffer(tx, actor, offer.id);
  });
}

/** Past sales keep the name, price, HPP and recipe they were sold with; only new sales use the new version. */
export async function updateOffer(db: Database, actor: ActorScope, body: Body, now = new Date()) {
  await requireOwner(db, actor, "OFFER_UPDATE", "OFFER");
  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor.outletId);
    const rows = await offersOf(tx, actor);
    const row = isUuid(body.id) ? rows.find((r) => r.id === (body.id as string).toLowerCase()) : undefined;
    if (!row) throw notFound("Produk");
    assertVersion(body.version, row.offerVersion);
    const current: Recipe = (await readOffer(tx, actor, row.id)).components;
    const after = {
      name: has(body, "name") ? offerNameOf(body) : row.name,
      price: has(body, "priceIdr") ? priceOf(body) : row.priceIdr,
      isBundle: has(body, "isBundle") ? flagField(body, "isBundle") : row.isBundle,
      active: has(body, "active") ? flagField(body, "active") : row.isActive,
      recipe: has(body, "components") ? parseRecipe(body.components, await itemsOf(tx, actor)) : current,
    };
    assertUnique(rows, after.name, row.id);
    const recipeChanged = !sameRecipe(current, after.recipe);
    const changes = changesOf([
      ["nama", row.name, after.name],
      ["harga", rupiahText(row.priceIdr, "belum diisi"), rupiahText(after.price, "belum diisi")],
      ["paket", yesNo(row.isBundle), yesNo(after.isBundle)],
      ["aktif", yesNo(row.isActive), yesNo(after.active)],
      ["resep", recipeText(current), recipeText(after.recipe), recipeChanged],
    ]);
    if (changes.length) {
      await tx
        .update(catalogOffers)
        .set({ name: after.name, priceIdr: after.price, isBundle: after.isBundle, isActive: after.active, offerVersion: row.offerVersion + 1, updatedAt: now })
        .where(eq(catalogOffers.id, row.id));
      if (recipeChanged) {
        await tx.delete(offerComponents).where(eq(offerComponents.offerId, row.id));
        await insertRecipe(tx, row.id, after.recipe);
      }
      await writeAudit(tx, { actor, action: "OFFER_UPDATED", entityType: ENTITY_TYPE.OFFER, entityId: row.id, payload: { name: row.name, changes } });
    }
    return readOffer(tx, actor, row.id);
  });
}

// ---------------------------------------------------------------------------
// Supplier quotes
// ---------------------------------------------------------------------------

type QuoteRow = { quote: typeof supplierQuotes.$inferSelect; itemName: string; unit: string };

const quotesOf = (ex: Database | Tx, actor: ActorScope): Promise<QuoteRow[]> =>
  ex
    .select({ quote: supplierQuotes, itemName: inventoryItems.name, unit: inventoryItems.baseUnit })
    .from(supplierQuotes)
    .innerJoin(inventoryItems, eq(inventoryItems.id, supplierQuotes.inventoryItemId))
    .where(eq(supplierQuotes.outletId, actor.outletId))
    .orderBy(asc(inventoryItems.name), asc(supplierQuotes.supplierName), asc(supplierQuotes.id));

const toQuoteView = ({ quote: q, itemName, unit }: QuoteRow) => ({
  id: q.id,
  itemId: q.inventoryItemId,
  itemName,
  supplierName: q.supplierName,
  packQty: Number(q.packSizeBaseUnit),
  unit: unit as BaseUnit,
  packLabel: q.packUnitLabel,
  packPriceIdr: q.pricePerPackIdr,
  moq: q.moqPacks,
  leadTimeDays: q.leadTimeDays,
  active: q.isActive,
  version: q.version,
});

export async function listQuotes(db: Database, actor: ActorScope, opts: { itemId?: string } = {}) {
  if (actor.role !== "OWNER") throw forbidden();
  const rows = await quotesOf(db, actor);
  return { items: rows.filter((r) => !opts.itemId || r.quote.inventoryItemId === opts.itemId).map(toQuoteView), nextCursor: null };
}

const quoteFields = {
  supplier: (b: Body) => textField(b, "supplierName", "Nama supplier", 2, 80),
  pack: (b: Body) => numberField(b, "packQty", "Isi kemasan", { min: 0.0001 }),
  label: (b: Body) => textField(b, "packLabel", "Label kemasan", 1, 40),
  price: (b: Body) => numberField(b, "packPriceIdr", "Harga per kemasan", { min: 1, integer: true }),
  moq: (b: Body) => numberField(b, "moq", "MOQ", { min: 1, max: 10_000, integer: true }),
  lead: (b: Body) => numberField(b, "leadTimeDays", "Lead time", { min: 0, max: 365, integer: true }),
};

/** A supplier is its name within the outlet, so "freshdairy" joins the existing "FreshDairy" instead of a second one. */
const supplierSpelling = (rows: QuoteRow[], name: string, selfId?: string) =>
  rows.find((r) => r.quote.id !== selfId && sameName(r.quote.supplierName, name))?.quote.supplierName ?? name;

function assertNewQuote(rows: QuoteRow[], next: { itemId: string; supplier: string; pack: number }, selfId?: string): void {
  const twin = rows.find(
    ({ quote: q }) => q.id !== selfId && q.inventoryItemId === next.itemId && sameName(q.supplierName, next.supplier) && Number(q.packSizeBaseUnit) === next.pack
  );
  if (twin) throw new ApiError(409, "DUPLICATE_QUOTE", `${next.supplier} sudah punya penawaran ${twin.itemName} dengan isi kemasan yang sama. Ubah penawaran itu.`);
}

export async function createQuote(db: Database, actor: ActorScope, body: Body, now = new Date()) {
  await requireOwner(db, actor, "QUOTE_CREATE", "QUOTE");
  const supplierName = quoteFields.supplier(body);
  const pack = quoteFields.pack(body);
  const label = quoteFields.label(body);
  const price = quoteFields.price(body);
  const moq = quoteFields.moq(body);
  const lead = quoteFields.lead(body);
  const active = has(body, "active") ? flagField(body, "active") : true;

  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor.outletId);
    const item = isUuid(body.itemId) ? (await itemsOf(tx, actor)).find((i) => i.id === (body.itemId as string).toLowerCase()) : undefined;
    if (!item) throw notFound("Komponen");
    const rows = await quotesOf(tx, actor);
    const supplier = supplierSpelling(rows, supplierName);
    assertNewQuote(rows, { itemId: item.id, supplier, pack });
    const [quote] = await tx
      .insert(supplierQuotes)
      .values({
        outletId: actor.outletId,
        inventoryItemId: item.id,
        supplierName: supplier,
        packSizeBaseUnit: pack.toFixed(4),
        packUnitLabel: label,
        pricePerPackIdr: price,
        moqPacks: moq,
        leadTimeDays: lead,
        isActive: active,
        updatedAt: now,
      })
      .returning();
    await writeAudit(tx, {
      actor,
      action: "QUOTE_CREATED",
      entityType: ENTITY_TYPE.QUOTE,
      entityId: quote.id,
      payload: { supplier, name: item.name, changes: [`${formatRupiah(price)}/${label}`, `MOQ ${moq}`] },
    });
    return toQuoteView({ quote, itemName: item.name, unit: item.baseUnit });
  });
}

/** The ingredient of a quote is fixed: a different ingredient is a different quote. */
export async function updateQuote(db: Database, actor: ActorScope, body: Body, now = new Date()) {
  await requireOwner(db, actor, "QUOTE_UPDATE", "QUOTE");
  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor.outletId);
    const rows = await quotesOf(tx, actor);
    const row = isUuid(body.id) ? rows.find((r) => r.quote.id === (body.id as string).toLowerCase()) : undefined;
    if (!row) throw notFound("Penawaran");
    const q = row.quote;
    assertVersion(body.version, q.version);
    const next = {
      supplier: has(body, "supplierName") ? supplierSpelling(rows, quoteFields.supplier(body), q.id) : q.supplierName,
      pack: has(body, "packQty") ? quoteFields.pack(body) : Number(q.packSizeBaseUnit),
      label: has(body, "packLabel") ? quoteFields.label(body) : q.packUnitLabel,
      price: has(body, "packPriceIdr") ? quoteFields.price(body) : q.pricePerPackIdr,
      moq: has(body, "moq") ? quoteFields.moq(body) : q.moqPacks,
      lead: has(body, "leadTimeDays") ? quoteFields.lead(body) : q.leadTimeDays,
      active: has(body, "active") ? flagField(body, "active") : q.isActive,
    };
    assertNewQuote(rows, { itemId: q.inventoryItemId, supplier: next.supplier, pack: next.pack }, q.id);
    const unit = row.unit as BaseUnit;
    const changes = changesOf([
      ["supplier", q.supplierName, next.supplier],
      ["isi", exactQty(Number(q.packSizeBaseUnit), unit), exactQty(next.pack, unit), next.pack !== Number(q.packSizeBaseUnit)],
      ["label", q.packUnitLabel, next.label],
      ["harga", formatRupiah(q.pricePerPackIdr), formatRupiah(next.price)],
      ["MOQ", String(q.moqPacks), String(next.moq)],
      ["kirim (hari)", String(q.leadTimeDays), String(next.lead)],
      ["aktif", yesNo(q.isActive), yesNo(next.active)],
    ]);
    if (changes.length === 0) return toQuoteView(row);
    const [quote] = await tx
      .update(supplierQuotes)
      .set({
        supplierName: next.supplier,
        packSizeBaseUnit: next.pack.toFixed(4),
        packUnitLabel: next.label,
        pricePerPackIdr: next.price,
        moqPacks: next.moq,
        leadTimeDays: next.lead,
        isActive: next.active,
        version: q.version + 1,
        updatedAt: now,
      })
      .where(and(eq(supplierQuotes.id, q.id), eq(supplierQuotes.outletId, actor.outletId)))
      .returning();
    await writeAudit(tx, { actor, action: "QUOTE_UPDATED", entityType: ENTITY_TYPE.QUOTE, entityId: q.id, payload: { supplier: q.supplierName, name: row.itemName, changes } });
    return toQuoteView({ ...row, quote });
  });
}

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

const toPolicyView = (o: typeof outlets.$inferSelect) => ({ version: o.policyVersion, marginMinPct: Number(o.marginThresholdPct), spendingLimitIdr: o.spendingLimitIdr });

export async function getPolicy(db: Database, actor: ActorScope) {
  if (actor.role !== "OWNER") throw forbidden();
  const [outlet] = await db.select().from(outlets).where(eq(outlets.id, actor.outletId));
  return toPolicyView(outlet);
}

export type NewBusiness = { name: string; businessType: BusinessType; marginMinPct: number; spendingLimitIdr: number | null };

/** The form "Buat usaha sendiri". All fields are required; only the spending limit may be null, for no limit. */
export const readNewBusiness = (body: Body): NewBusiness => ({
  name: textField(body, "name", "Nama usaha", 3, 60),
  businessType: oneOf(body, "businessType", "Jenis usaha", Object.keys(BUSINESS_TYPE_LABEL) as BusinessType[]),
  marginMinPct: marginOf(body),
  spendingLimitIdr: limitOf(body),
});

/** A new name for the caller's business. The example businesses keep theirs: the list of businesses knows them by it. */
export async function renameBusiness(db: Database, actor: ActorScope, body: Body, now = new Date()): Promise<{ name: string }> {
  await requireOwner(db, actor, "BUSINESS_RENAME", "POLICY");
  const name = textField(body, "name", "Nama usaha", 3, 60);
  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor.outletId);
    const [before] = await tx.select().from(workspaces).where(eq(workspaces.id, actor.workspaceId)).for("update");
    if (before.isDemo && before.presetKey !== OWN_BUSINESS) throw forbidden("Nama usaha contoh tidak bisa diganti. Buat usaha sendiri untuk memakai namamu.");
    if (before.name === name) return { name };
    await tx.update(workspaces).set({ name }).where(eq(workspaces.id, before.id));
    // A business with one outlet has the same name twice; an outlet with a name of its own keeps it.
    await tx.update(outlets).set({ name, updatedAt: now }).where(and(eq(outlets.workspaceId, before.id), eq(outlets.name, before.name)));
    await writeAudit(tx, { actor, action: "BUSINESS_RENAMED", entityType: "outlet", entityId: actor.outletId, payload: { changes: changesOf([["nama", before.name, name]]) } });
    return { name };
  });
}

/** Margin and spending limits change here only, by the owner. No AI tool or chat message reaches this. */
export async function updatePolicy(db: Database, actor: ActorScope, body: Body, now = new Date()) {
  await requireOwner(db, actor, "POLICY_UPDATE", "POLICY");
  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor.outletId);
    const [outlet] = await tx.select().from(outlets).where(eq(outlets.id, actor.outletId));
    assertVersion(body.version, outlet.policyVersion);
    const before = toPolicyView(outlet);
    const margin = has(body, "marginMinPct") ? marginOf(body) : before.marginMinPct;
    const limit = has(body, "spendingLimitIdr") ? limitOf(body) : before.spendingLimitIdr;
    const changes = changesOf([
      ["batas margin", formatPct(before.marginMinPct), formatPct(margin)],
      ["batas belanja", rupiahText(before.spendingLimitIdr, "tanpa batas"), rupiahText(limit, "tanpa batas")],
    ]);
    if (changes.length === 0) return before;
    const [saved] = await tx
      .update(outlets)
      .set({ marginThresholdPct: margin.toFixed(2), spendingLimitIdr: limit, policyVersion: outlet.policyVersion + 1, updatedAt: now })
      .where(eq(outlets.id, actor.outletId))
      .returning();
    await writeAudit(tx, { actor, action: "POLICY_UPDATED", entityType: ENTITY_TYPE.POLICY, entityId: actor.outletId, payload: { changes } });
    return toPolicyView(saved);
  });
}
