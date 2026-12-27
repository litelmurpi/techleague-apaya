import { api } from "./api";
import type { BaseUnit, CatalogOffer, InventoryItem, ItemKind, Policy, SupplierQuote } from "./umkm-engine";
import { refreshStaleness, type Workspace } from "./workspace-model";

// Menu, ingredients, quotes and policy as the engine reads them, from the server or from the browser simulation.
// The versions exist only for server rows: an edit is refused when the row changed since it was read.

export type ItemRow = InventoryItem & { version?: number; stockVersion?: number };
export type OfferRow = CatalogOffer & { priceIdr?: number | null; active?: boolean; version?: number };
export type QuoteRow = SupplierQuote & { version?: number };
export type BusinessData = { items: ItemRow[]; offers: OfferRow[]; quotes: QuoteRow[]; policy: Policy & { version?: number } };

type StockDto = { itemId: string; name: string; unit: BaseUnit; available: number | null; version: number; unitCostIdr: number | null; kind: ItemKind; isPerishable: boolean; itemVersion: number };
type OfferDto = { id: string; name: string; isBundle: boolean; priceIdr: number | null; active: boolean; version: number; components: { itemId: string; qty: number; unit: BaseUnit }[] };
type QuoteDto = { id: string; itemId: string; supplierName: string; packQty: number; packLabel: string; packPriceIdr: number; moq: number; leadTimeDays: number; active: boolean; version: number };
type PolicyDto = { version: number; marginMinPct: number; spendingLimitIdr: number | null };

/** OWNER only: the server refuses quotes and policy to STAFF. */
export async function fetchBusinessData(): Promise<BusinessData> {
  const [stock, menu, quotes, policy] = await Promise.all([
    api<{ items: StockDto[] }>("/api/inventory"),
    api<{ items: OfferDto[] }>("/api/catalog?include=inactive"),
    api<{ items: QuoteDto[] }>("/api/suppliers"),
    api<PolicyDto>("/api/policy"),
  ]);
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

/**
 * Puts the server's data behind the pages that still run in the browser (Evaluasi, Otomasi, the policy in the header),
 * so they no longer compute with preset figures. Plans keep pointing at their menu item, by name.
 */
export function mergeBusinessData(input: Workspace, data: BusinessData, now: number): Workspace {
  const ws = structuredClone(input);
  ws.items = data.items.map(({ id, name, kind, baseUnit, unitCostIdr, stock, isPerishable }) => ({ id, name, kind, baseUnit, unitCostIdr, stock, isPerishable }));
  ws.offers = data.offers.filter((o) => o.active !== false).map(({ id, name, isBundle, components }) => ({ id, name, isBundle, components }));
  ws.quotes = structuredClone(data.quotes);
  ws.policy = { marginThresholdPct: data.policy.marginThresholdPct, spendingLimitIdr: data.policy.spendingLimitIdr };
  for (const plan of ws.plans) plan.offerId = data.offers.find((o) => o.name === plan.offerName)?.id ?? plan.offerId;
  return refreshStaleness(ws, now);
}
