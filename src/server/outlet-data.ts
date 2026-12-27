import { eq, inArray } from "drizzle-orm";
import {
  catalogOffers,
  inventoryItems,
  inventorySnapshots,
  offerComponents,
  outlets,
  supplierQuotes,
} from "@/db/schema";
import type { Executor } from "@/db/types";
import type { CatalogOffer, InventoryItem, Policy, SupplierQuote } from "@/lib/umkm-engine";
import { notFound } from "./errors";

export type OutletData = {
  outletId: string;
  outletName: string;
  policy: Policy;
  items: InventoryItem[];
  quotes: SupplierQuote[];
  /** Inactive offers are included: open drafts and history still refer to them. */
  offers: (CatalogOffer & { isActive: boolean })[];
};

const toNumber = (value: string | null): number | null => (value === null ? null : Number(value));

/**
 * Reads one outlet's catalog, stock, supplier quotes and policy in the shapes the deterministic engine expects.
 * Everything is scoped by `outletId`; callers pass the id from the trusted ActorScope, never from user input.
 */
export async function loadOutletData(ex: Executor, outletId: string): Promise<OutletData> {
  const [outlet] = await ex.select().from(outlets).where(eq(outlets.id, outletId));
  if (!outlet) throw notFound("Outlet");

  const itemRows = await ex
    .select({ item: inventoryItems, stock: inventorySnapshots.stockBaseUnit })
    .from(inventoryItems)
    .leftJoin(inventorySnapshots, eq(inventorySnapshots.inventoryItemId, inventoryItems.id))
    .where(eq(inventoryItems.outletId, outletId));

  const items: InventoryItem[] = itemRows.map(({ item, stock }) => ({
    id: item.id,
    name: item.name,
    kind: item.itemKind as InventoryItem["kind"],
    baseUnit: item.baseUnit as InventoryItem["baseUnit"],
    unitCostIdr: toNumber(item.unitCostIdr),
    stock: toNumber(stock),
    isPerishable: item.isPerishable,
  }));

  const quoteRows = await ex.select().from(supplierQuotes).where(eq(supplierQuotes.outletId, outletId));
  const quotes: SupplierQuote[] = quoteRows.map((q) => ({
    id: q.id,
    // Suppliers have no table of their own yet; a supplier is identified by its name within the outlet.
    supplierId: q.supplierName,
    supplierName: q.supplierName,
    itemId: q.inventoryItemId,
    packSize: Number(q.packSizeBaseUnit),
    packLabel: q.packUnitLabel,
    pricePerPackIdr: q.pricePerPackIdr,
    moqPacks: q.moqPacks,
    leadTimeDays: q.leadTimeDays,
    isActive: q.isActive,
  }));

  const offerRows = await ex.select().from(catalogOffers).where(eq(catalogOffers.outletId, outletId));
  const componentRows =
    offerRows.length === 0
      ? []
      : await ex
          .select()
          .from(offerComponents)
          .where(
            inArray(
              offerComponents.offerId,
              offerRows.map((o) => o.id)
            )
          );
  const offers: OutletData["offers"] = offerRows.map((o) => ({
    id: o.id,
    name: o.name,
    isBundle: o.isBundle,
    isActive: o.isActive,
    components: componentRows
      .filter((c) => c.offerId === o.id)
      .map((c) => ({ itemId: c.inventoryItemId, qty: Number(c.qtyBaseUnit) })),
  }));

  return {
    outletId,
    outletName: outlet.name,
    policy: { marginThresholdPct: Number(outlet.marginThresholdPct), spendingLimitIdr: outlet.spendingLimitIdr },
    items,
    quotes,
    offers,
  };
}
