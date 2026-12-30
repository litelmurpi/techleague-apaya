import {
  workspaces,
  outlets,
  inventoryItems,
  inventorySnapshots,
  catalogOffers,
  offerComponents,
  supplierQuotes,
} from "./schema";
import type { Executor } from "./types";

/** The example businesses a visitor can open. Both are coffee shops. */
export const PRESET_KEYS = ["kedai-kopi-senja", "kedai-kopi-pagi"] as const;
/** The retail shop stays as a fixture for the regression tests (AT-15R); no page or endpoint offers it. */
export type PresetKey = (typeof PRESET_KEYS)[number] | "toko-ritel-karya-lokal";

/** `workspaces.preset_key` of a business the visitor made. Not a preset: it starts empty. */
export const OWN_BUSINESS = "custom";

export function isPresetKey(value: unknown): value is PresetKey {
  return typeof value === "string" && (PRESET_KEYS as readonly string[]).includes(value);
}

type PresetItem = {
  name: string;
  kind: "RAW_MATERIAL" | "SKU_PRODUCT" | "PACKAGING";
  unit: "g" | "ml" | "pcs";
  cost: string | null;
  stock: string;
  perishable?: boolean;
};

type PresetQuote = {
  item: string;
  supplier: string;
  pack: string;
  label: string;
  price: number;
  moq: number;
  lead: number;
};

type PresetOffer = { name: string; isBundle: boolean; price: number; components: { item: string; qty: string }[] };

type Preset = {
  workspaceName: string;
  outletName: string;
  businessType: "FNB" | "RETAIL";
  spendingLimitIdr: number;
  items: PresetItem[];
  quotes: PresetQuote[];
  offers: PresetOffer[];
};

// Synthetic fixtures from PRD §8. Paket Wisuda HPP = 300 ml x 24 + 3.800 + 1.500 = Rp12.500.
export const PRESETS: Record<PresetKey, Preset> = {
  "kedai-kopi-senja": {
    workspaceName: "Kedai Kopi Senja (Demo)",
    outletName: "Kedai Kopi Senja",
    businessType: "FNB",
    spendingLimitIdr: 300_000,
    items: [
      { name: "Susu Oat", kind: "RAW_MATERIAL", unit: "ml", cost: "24.0000", stock: "5000", perishable: true },
      { name: "Espresso & Gula Aren", kind: "RAW_MATERIAL", unit: "pcs", cost: "3800.0000", stock: "100" },
      { name: "Cup & Kemasan Paket", kind: "PACKAGING", unit: "pcs", cost: "1500.0000", stock: "100" },
      { name: "Bubuk Matcha", kind: "RAW_MATERIAL", unit: "g", cost: null, stock: "500" }, // AT-02: cost missing
      { name: "Sirup Karamel", kind: "RAW_MATERIAL", unit: "ml", cost: "40.0000", stock: "0" }, // AT-05: no supplier
      // Everyday stock for the POS menu; PRD §8 figures above stay untouched.
      { name: "Biji Kopi House Blend", kind: "RAW_MATERIAL", unit: "g", cost: "160.0000", stock: "3500" },
      { name: "Susu Segar", kind: "RAW_MATERIAL", unit: "ml", cost: "19.0000", stock: "8000", perishable: true },
      { name: "Gula Cair", kind: "RAW_MATERIAL", unit: "ml", cost: "18.0000", stock: "4000" },
      { name: "Sirup Vanila", kind: "RAW_MATERIAL", unit: "ml", cost: "90.0000", stock: "1100" },
      { name: "Teh Melati", kind: "RAW_MATERIAL", unit: "g", cost: "120.0000", stock: "600" },
      { name: "Cup Dingin & Tutup", kind: "PACKAGING", unit: "pcs", cost: "800.0000", stock: "180" },
    ],
    quotes: [
      { item: "Susu Oat", supplier: "FreshDairy", pack: "1000", label: "Botol 1L", price: 24_000, moq: 5, lead: 1 },
      { item: "Susu Oat", supplier: "KopiSupply", pack: "2000", label: "Jerigen 2L", price: 52_000, moq: 3, lead: 1 },
      { item: "Susu Segar", supplier: "FreshDairy", pack: "1000", label: "Botol 1L", price: 19_000, moq: 6, lead: 1 },
      { item: "Biji Kopi House Blend", supplier: "KopiSupply", pack: "1000", label: "Kantong 1kg", price: 160_000, moq: 1, lead: 2 },
      { item: "Cup Dingin & Tutup", supplier: "KemasJaya", pack: "50", label: "Slop 50 pcs", price: 40_000, moq: 2, lead: 2 },
    ],
    offers: [
      {
        name: "Paket Wisuda",
        isBundle: true,
        price: 22_000,
        components: [
          { item: "Susu Oat", qty: "300" },
          { item: "Espresso & Gula Aren", qty: "1" },
          { item: "Cup & Kemasan Paket", qty: "1" },
        ],
      },
      {
        name: "Matcha Latte",
        isBundle: false,
        price: 25_000,
        components: [
          { item: "Bubuk Matcha", qty: "15" },
          { item: "Susu Oat", qty: "200" },
        ],
      },
      // Everyday POS menu.
      {
        name: "Kopi Susu Senja",
        isBundle: false,
        price: 18_000,
        components: [
          { item: "Biji Kopi House Blend", qty: "18" },
          { item: "Susu Segar", qty: "120" },
          { item: "Gula Cair", qty: "20" },
          { item: "Cup Dingin & Tutup", qty: "1" },
        ],
      },
      {
        name: "Es Americano",
        isBundle: false,
        price: 15_000,
        components: [
          { item: "Biji Kopi House Blend", qty: "18" },
          { item: "Cup Dingin & Tutup", qty: "1" },
        ],
      },
      {
        name: "Vanilla Latte",
        isBundle: false,
        price: 22_000,
        components: [
          { item: "Biji Kopi House Blend", qty: "18" },
          { item: "Susu Segar", qty: "150" },
          { item: "Sirup Vanila", qty: "15" },
          { item: "Cup Dingin & Tutup", qty: "1" },
        ],
      },
      {
        name: "Es Teh Melati",
        isBundle: false,
        price: 8_000,
        components: [
          { item: "Teh Melati", qty: "5" },
          { item: "Gula Cair", qty: "25" },
          { item: "Cup Dingin & Tutup", qty: "1" },
        ],
      },
      {
        name: "Oat Latte Gula Aren",
        isBundle: false,
        price: 20_000,
        components: [
          { item: "Susu Oat", qty: "200" },
          { item: "Espresso & Gula Aren", qty: "1" },
          { item: "Cup & Kemasan Paket", qty: "1" },
        ],
      },
      {
        name: "Es Kopi Gula Aren",
        isBundle: false,
        price: 15_000,
        components: [
          { item: "Espresso & Gula Aren", qty: "1" },
          { item: "Cup & Kemasan Paket", qty: "1" },
        ],
      },
      {
        name: "Caramel Oat Latte", // syrup stock is 0, so the POS shows it as sold out
        isBundle: false,
        price: 24_000,
        components: [
          { item: "Susu Oat", qty: "200" },
          { item: "Espresso & Gula Aren", qty: "1" },
          { item: "Sirup Karamel", qty: "20" },
          { item: "Cup & Kemasan Paket", qty: "1" },
        ],
      },
    ],
  },
  // PRD §8 preset B (AT-15): Americano Regular HPP = 18 g x 160 + 150 ml x 1 + 100 g x 1 + 1.500 = Rp4.630, beans short on purpose.
  "kedai-kopi-pagi": {
    workspaceName: "Kedai Kopi Pagi (Demo)",
    outletName: "Kedai Kopi Pagi",
    businessType: "FNB",
    spendingLimitIdr: 300_000,
    items: [
      { name: "Biji Kopi", kind: "RAW_MATERIAL", unit: "g", cost: "160.0000", stock: "300" },
      { name: "Air Mineral", kind: "RAW_MATERIAL", unit: "ml", cost: "1.0000", stock: "30000" },
      { name: "Es Batu", kind: "RAW_MATERIAL", unit: "g", cost: "1.0000", stock: "12000", perishable: true },
      { name: "Cup & Kemasan", kind: "PACKAGING", unit: "pcs", cost: "1500.0000", stock: "150" },
      { name: "Susu UHT", kind: "RAW_MATERIAL", unit: "ml", cost: "18.0000", stock: "9000", perishable: true },
      { name: "Gula Aren Cair", kind: "RAW_MATERIAL", unit: "ml", cost: "30.0000", stock: "2500" },
      { name: "Bubuk Cokelat", kind: "RAW_MATERIAL", unit: "g", cost: "140.0000", stock: "900" },
      { name: "Croissant", kind: "SKU_PRODUCT", unit: "pcs", cost: "7000.0000", stock: "24", perishable: true },
      { name: "Kantong Roti", kind: "PACKAGING", unit: "pcs", cost: "400.0000", stock: "120" },
    ],
    quotes: [
      { item: "Biji Kopi", supplier: "Grosir Biji Nusa", pack: "1000", label: "Kantong 1kg", price: 160_000, moq: 1, lead: 1 },
      { item: "Croissant", supplier: "Dapur Roti Fajar", pack: "12", label: "Boks 12 pcs", price: 84_000, moq: 1, lead: 1 },
      { item: "Susu UHT", supplier: "Grosir Biji Nusa", pack: "12000", label: "Karton 12L", price: 210_000, moq: 1, lead: 2 },
      { item: "Susu UHT", supplier: "Susu Lembah", pack: "1000", label: "Kotak 1L", price: 18_000, moq: 6, lead: 1 },
      { item: "Cup & Kemasan", supplier: "Kemas Pagi", pack: "50", label: "Slop 50 pcs", price: 75_000, moq: 2, lead: 2 },
    ],
    offers: [
      { name: "Americano Regular", isBundle: false, price: 20_000, components: [{ item: "Biji Kopi", qty: "18" }, { item: "Air Mineral", qty: "150" }, { item: "Es Batu", qty: "100" }, { item: "Cup & Kemasan", qty: "1" }] },
      { name: "Americano Large", isBundle: false, price: 24_000, components: [{ item: "Biji Kopi", qty: "24" }, { item: "Air Mineral", qty: "200" }, { item: "Es Batu", qty: "130" }, { item: "Cup & Kemasan", qty: "1" }] },
      { name: "Kopi Susu Aren", isBundle: false, price: 22_000, components: [{ item: "Biji Kopi", qty: "18" }, { item: "Susu UHT", qty: "120" }, { item: "Gula Aren Cair", qty: "20" }, { item: "Es Batu", qty: "100" }, { item: "Cup & Kemasan", qty: "1" }] },
      { name: "Cappuccino", isBundle: false, price: 24_000, components: [{ item: "Biji Kopi", qty: "18" }, { item: "Susu UHT", qty: "150" }, { item: "Cup & Kemasan", qty: "1" }] },
      { name: "Cokelat Susu", isBundle: false, price: 22_000, components: [{ item: "Bubuk Cokelat", qty: "25" }, { item: "Susu UHT", qty: "180" }, { item: "Es Batu", qty: "100" }, { item: "Cup & Kemasan", qty: "1" }] },
      { name: "Croissant Mentega", isBundle: false, price: 18_000, components: [{ item: "Croissant", qty: "1" }, { item: "Kantong Roti", qty: "1" }] },
      { name: "Paket Sarapan", isBundle: true, price: 32_000, components: [{ item: "Biji Kopi", qty: "18" }, { item: "Air Mineral", qty: "150" }, { item: "Es Batu", qty: "100" }, { item: "Cup & Kemasan", qty: "1" }, { item: "Croissant", qty: "1" }, { item: "Kantong Roti", qty: "1" }] },
    ],
  },
  "toko-ritel-karya-lokal": {
    workspaceName: "Toko Ritel Karya Lokal (Demo)",
    outletName: "Toko Ritel Karya Lokal",
    businessType: "RETAIL",
    spendingLimitIdr: 500_000,
    items: [
      { name: "Kaos Polos", kind: "SKU_PRODUCT", unit: "pcs", cost: "45000.0000", stock: "12" },
      { name: "Tote Bag Kanvas", kind: "SKU_PRODUCT", unit: "pcs", cost: "15000.0000", stock: "20" },
      { name: "Polymailer", kind: "PACKAGING", unit: "pcs", cost: "1500.0000", stock: "100" },
    ],
    quotes: [
      { item: "Kaos Polos", supplier: "Konveksi Nusantara", pack: "5", label: "Pack 5 pcs", price: 220_000, moq: 2, lead: 2 },
    ],
    offers: [
      {
        name: "Paket Bundling Kampus",
        isBundle: true,
        price: 100_000,
        components: [
          { item: "Kaos Polos", qty: "1" },
          { item: "Tote Bag Kanvas", qty: "1" },
          { item: "Polymailer", qty: "1" },
        ],
      },
    ],
  },
};

export type InsertedPreset = {
  workspaceId: string;
  outletId: string;
  presetKey: PresetKey;
  itemIds: Record<string, string>;
  offerIds: Record<string, string>;
};

/** Inserts one preset (workspace, outlet, catalog, stock, supplier quotes) and returns the generated ids. */
export async function insertPreset(
  ex: Executor,
  key: PresetKey,
  opts: { isDemo: boolean; expiresAt?: Date | null }
): Promise<InsertedPreset> {
  const preset = PRESETS[key];

  const [ws] = await ex
    .insert(workspaces)
    .values({
      name: preset.workspaceName,
      isDemo: opts.isDemo,
      presetKey: key,
      expiresAt: opts.expiresAt ?? null,
    })
    .returning();

  const [outlet] = await ex
    .insert(outlets)
    .values({
      workspaceId: ws.id,
      name: preset.outletName,
      businessType: preset.businessType,
      marginThresholdPct: "35.00",
      spendingLimitIdr: preset.spendingLimitIdr,
    })
    .returning();

  const items = await ex
    .insert(inventoryItems)
    .values(
      preset.items.map((i) => ({
        outletId: outlet.id,
        name: i.name,
        itemKind: i.kind,
        baseUnit: i.unit,
        unitCostIdr: i.cost,
        isPerishable: i.perishable ?? false,
      }))
    )
    .returning();
  const itemIds = Object.fromEntries(items.map((row) => [row.name, row.id]));

  await ex
    .insert(inventorySnapshots)
    .values(preset.items.map((i) => ({ inventoryItemId: itemIds[i.name], stockBaseUnit: i.stock })));

  await ex.insert(supplierQuotes).values(
    preset.quotes.map((q) => ({
      outletId: outlet.id,
      inventoryItemId: itemIds[q.item],
      supplierName: q.supplier,
      packSizeBaseUnit: q.pack,
      packUnitLabel: q.label,
      pricePerPackIdr: q.price,
      moqPacks: q.moq,
      leadTimeDays: q.lead,
      isActive: true,
    }))
  );

  const offers = await ex
    .insert(catalogOffers)
    .values(preset.offers.map((o) => ({ outletId: outlet.id, name: o.name, isBundle: o.isBundle, priceIdr: o.price })))
    .returning();
  const offerIds = Object.fromEntries(offers.map((row) => [row.name, row.id]));

  await ex.insert(offerComponents).values(
    preset.offers.flatMap((o) =>
      o.components.map((c) => ({ offerId: offerIds[o.name], inventoryItemId: itemIds[c.item], qtyBaseUnit: c.qty }))
    )
  );

  return { workspaceId: ws.id, outletId: outlet.id, presetKey: key, itemIds, offerIds };
}
