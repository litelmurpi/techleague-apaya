import type { BaseUnit, CatalogOffer, InventoryItem, ItemKind, Policy, SupplierQuote } from "./umkm-engine";

// Menu, ingredients, quotes and policy as the engine reads them. An edit sends the version it was read with, and is
// refused when the row changed since.

export type ItemRow = InventoryItem & { version?: number; stockVersion?: number };
export type OfferRow = CatalogOffer & { priceIdr?: number | null; active?: boolean; version?: number };
export type QuoteRow = SupplierQuote & { version?: number };
export type BusinessData = { items: ItemRow[]; offers: OfferRow[]; quotes: QuoteRow[]; policy: Policy & { version?: number } };

export type StockDto = { itemId: string; name: string; unit: BaseUnit; available: number | null; version: number; unitCostIdr: number | null; kind: ItemKind; isPerishable: boolean; itemVersion: number };
export type OfferDto = { id: string; name: string; isBundle: boolean; priceIdr: number | null; active: boolean; version: number; components: { itemId: string; qty: number; unit: BaseUnit }[] };
export type QuoteDto = { id: string; itemId: string; supplierName: string; packQty: number; packLabel: string; packPriceIdr: number; moq: number; leadTimeDays: number; active: boolean; version: number };
export type PolicyDto = { version: number; marginMinPct: number; spendingLimitIdr: number | null };

/** The answers of /api/inventory, /api/catalog?include=inactive, /api/suppliers and /api/policy (OWNER) as the engine reads them. */
export function toBusinessData(stock: { items: StockDto[] }, menu: { items: OfferDto[] }, quotes: { items: QuoteDto[] }, policy: PolicyDto): BusinessData {
  return {
    items: stock.items.map((i) => ({
      id: i.itemId,
      name: i.name,
      kind: i.kind,
      baseUnit: i.unit,
      unitCostIdr: i.unitCostIdr,
      stock: i.available,
      isPerishable: i.isPerishable,
      version: i.itemVersion,
      stockVersion: i.version,
    })),
    offers: menu.items.map(({ id, name, isBundle, priceIdr, active, version, components }) => ({
      id,
      name,
      isBundle,
      priceIdr,
      active,
      version,
      components: components.map(({ itemId, qty, unit }) => ({ itemId, qty, unit })),
    })),
    quotes: quotes.items.map((q) => ({
      id: q.id,
      supplierId: q.supplierName,
      supplierName: q.supplierName,
      itemId: q.itemId,
      packSize: q.packQty,
      packLabel: q.packLabel,
      pricePerPackIdr: q.packPriceIdr,
      moqPacks: q.moq,
      leadTimeDays: q.leadTimeDays,
      isActive: q.active,
      version: q.version,
    })),
    policy: { marginThresholdPct: policy.marginMinPct, spendingLimitIdr: policy.spendingLimitIdr, version: policy.version },
  };
}
