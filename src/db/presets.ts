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

export const PRESET_KEYS = ["kedai-kopi-senja", "toko-ritel-karya-lokal"] as const;
export type PresetKey = (typeof PRESET_KEYS)[number];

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

type PresetOffer = { name: string; isBundle: boolean; components: { item: string; qty: string }[] };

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
const PRESETS: Record<PresetKey, Preset> = {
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
    ],
    quotes: [
      { item: "Susu Oat", supplier: "FreshDairy", pack: "1000", label: "Botol 1L", price: 24_000, moq: 5, lead: 1 },
      { item: "Susu Oat", supplier: "KopiSupply", pack: "2000", label: "Jerigen 2L", price: 52_000, moq: 3, lead: 1 },
    ],
    offers: [
      {
        name: "Paket Wisuda",
        isBundle: true,
        components: [
          { item: "Susu Oat", qty: "300" },
          { item: "Espresso & Gula Aren", qty: "1" },
          { item: "Cup & Kemasan Paket", qty: "1" },
        ],
      },
      {
        name: "Matcha Latte",
        isBundle: false,
        components: [
          { item: "Bubuk Matcha", qty: "15" },
          { item: "Susu Oat", qty: "200" },
        ],
      },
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
    .values(preset.offers.map((o) => ({ outletId: outlet.id, name: o.name, isBundle: o.isBundle })))
    .returning();
  const offerIds = Object.fromEntries(offers.map((row) => [row.name, row.id]));

  await ex.insert(offerComponents).values(
    preset.offers.flatMap((o) =>
      o.components.map((c) => ({ offerId: offerIds[o.name], inventoryItemId: itemIds[c.item], qtyBaseUnit: c.qty }))
    )
  );

  return { workspaceId: ws.id, outletId: outlet.id, presetKey: key, itemIds, offerIds };
}
