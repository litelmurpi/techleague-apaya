// Deterministic calculation engine for AI Headquarters (PRD v1.1 §6).
// Pure functions only: no I/O, no Date.now(), no randomness. Rupiah values are integers.

export type BaseUnit = "g" | "ml" | "pcs";
export type InputUnit = "g" | "kg" | "ml" | "L" | "pcs" | "cup" | "pack" | "box";
export type ItemKind = "RAW_MATERIAL" | "SKU_PRODUCT" | "PACKAGING";

export type InventoryItem = {
  id: string;
  name: string;
  kind: ItemKind;
  baseUnit: BaseUnit;
  /** Master cost per base unit. null = not filled in yet (AT-02). */
  unitCostIdr: number | null;
  /** Stock in base units. 0 is valid, null asks for a correction. */
  stock: number | null;
  isPerishable: boolean;
};

export type OfferComponent = { itemId: string; qty: number; unit?: InputUnit };

export type CatalogOffer = {
  id: string;
  name: string;
  isBundle: boolean;
  components: OfferComponent[];
  /** Price at the till; empty = not for sale yet. */
  priceIdr?: number | null;
  /** false = kept out of the till and the chat; absent = active. */
  active?: boolean;
};

export type SupplierQuote = {
  id: string;
  supplierId: string;
  supplierName: string;
  itemId: string;
  /** Pack size in the item's base unit. */
  packSize: number;
  packLabel: string;
  pricePerPackIdr: number;
  moqPacks: number;
  leadTimeDays: number;
  isActive: boolean;
};

export type Policy = {
  marginThresholdPct: number;
  /** null = no spending limit for this outlet. */
  spendingLimitIdr: number | null;
};

// ---------------------------------------------------------------------------
// Unit normalization
// ---------------------------------------------------------------------------

const UNIT_TABLE: Record<InputUnit, { base: BaseUnit; factor: number }> = {
  g: { base: "g", factor: 1 },
  kg: { base: "g", factor: 1000 },
  ml: { base: "ml", factor: 1 },
  L: { base: "ml", factor: 1000 },
  pcs: { base: "pcs", factor: 1 },
  cup: { base: "pcs", factor: 1 },
  pack: { base: "pcs", factor: 1 },
  box: { base: "pcs", factor: 1 },
};

export type UnitConversion = { from: InputUnit; to: BaseUnit; factor: number };

export type NormalizeResult =
  | { ok: true; qty: number; baseUnit: BaseUnit }
  | { ok: false; reason: "INCOMPATIBLE_UNIT" | "UNKNOWN_UNIT" };

/**
 * Converts a quantity to the target base unit. Cross-family conversion (g -> ml)
 * is rejected unless an explicit conversion is supplied.
 */
export function normalizeQty(
  qty: number,
  unit: InputUnit,
  target: BaseUnit,
  explicit: UnitConversion[] = []
): NormalizeResult {
  const entry = UNIT_TABLE[unit];
  if (!entry) return { ok: false, reason: "UNKNOWN_UNIT" };
  if (entry.base === target) return { ok: true, qty: qty * entry.factor, baseUnit: target };
  const conv = explicit.find((c) => c.from === unit && c.to === target);
  if (conv) return { ok: true, qty: qty * conv.factor, baseUnit: target };
  return { ok: false, reason: "INCOMPATIBLE_UNIT" };
}

// ---------------------------------------------------------------------------
// HPP
// ---------------------------------------------------------------------------

export type HppLine = {
  itemId: string;
  name: string;
  qty: number;
  baseUnit: BaseUnit;
  unitCostIdr: number;
  costIdr: number;
};

export type HppIssue = {
  itemId: string;
  name: string;
  reason: "MISSING_COST" | "UNKNOWN_ITEM" | "INCOMPATIBLE_UNIT" | "INVALID_QTY";
};

export type HppResult =
  | { ok: true; hppIdr: number; lines: HppLine[] }
  | { ok: false; issues: HppIssue[]; lines: HppLine[] };

export function calculateOfferHpp(offer: CatalogOffer, items: InventoryItem[]): HppResult {
  const lines: HppLine[] = [];
  const issues: HppIssue[] = [];
  if (offer.components.length === 0) {
    issues.push({ itemId: "", name: offer.name, reason: "INVALID_QTY" });
  }
  for (const comp of offer.components) {
    const item = items.find((i) => i.id === comp.itemId);
    if (!item) {
      issues.push({ itemId: comp.itemId, name: comp.itemId, reason: "UNKNOWN_ITEM" });
      continue;
    }
    const norm = normalizeQty(comp.qty, comp.unit ?? item.baseUnit, item.baseUnit);
    if (!norm.ok) {
      issues.push({ itemId: item.id, name: item.name, reason: "INCOMPATIBLE_UNIT" });
      continue;
    }
    if (!(norm.qty > 0)) {
      issues.push({ itemId: item.id, name: item.name, reason: "INVALID_QTY" });
      continue;
    }
    if (item.unitCostIdr === null || !(item.unitCostIdr >= 0)) {
      issues.push({ itemId: item.id, name: item.name, reason: "MISSING_COST" });
      continue;
    }
    lines.push({
      itemId: item.id,
      name: item.name,
      qty: norm.qty,
      baseUnit: item.baseUnit,
      unitCostIdr: item.unitCostIdr,
      costIdr: Math.round(norm.qty * item.unitCostIdr),
    });
  }
  if (issues.length > 0) return { ok: false, issues, lines };
  return { ok: true, hppIdr: lines.reduce((s, l) => s + l.costIdr, 0), lines };
}

// ---------------------------------------------------------------------------
// Margin & pricing options
// ---------------------------------------------------------------------------

export type MarginResult = {
  priceIdr: number;
  hppIdr: number;
  /** Full precision, used for the guardrail check. */
  marginPct: number;
  /** Rounded to 2 decimals for display only. */
  marginPctDisplay: number;
  thresholdPct: number;
  passes: boolean;
  minPriceIdr: number;
  options: { priceIdr: number; marginPct: number }[];
};

function toBps(pct: number): number {
  return Math.round(pct * 100);
}

export function validateMarginInput(priceIdr: number, thresholdPct: number): string | null {
  if (!Number.isFinite(priceIdr) || priceIdr <= 0) return "Harga jual harus lebih dari Rp0.";
  if (!Number.isFinite(thresholdPct) || thresholdPct < 0 || thresholdPct >= 100)
    return "Batas margin harus 0% sampai di bawah 100%.";
  return null;
}

export function grossMarginPct(priceIdr: number, hppIdr: number): number {
  return ((priceIdr - hppIdr) / priceIdr) * 100;
}

export function minPriceIdr(hppIdr: number, thresholdPct: number): number {
  const bps = toBps(thresholdPct);
  // Integer arithmetic avoids 1 - 0.35 float drift: ceil(hpp / (1 - t)).
  return Math.ceil((hppIdr * 10000) / (10000 - bps));
}

const ceilTo = (value: number, step: number) => Math.ceil(value / step) * step;

/**
 * Practical price options above the mathematical floor: next Rp500 multiple,
 * next Rp1.000 multiple, and a buffered option (floor + 10%, next Rp1.000).
 * ponytail: fixed 10% buffer heuristic reproduces PRD §8 (19.231 -> 19.500/20.000/22.000);
 * make it a policy field if owners want a different buffer.
 */
export function practicalPriceOptions(floorIdr: number): number[] {
  const out: number[] = [];
  const push = (v: number) => {
    while (out.includes(v)) v += 1000;
    out.push(v);
  };
  push(ceilTo(floorIdr, 500));
  push(ceilTo(floorIdr, 1000));
  push(ceilTo(floorIdr * 1.1, 1000));
  return out.sort((a, b) => a - b);
}

export function evaluateMargin(priceIdr: number, hppIdr: number, thresholdPct: number): MarginResult {
  const err = validateMarginInput(priceIdr, thresholdPct);
  if (err) throw new RangeError(err);
  const marginPct = grossMarginPct(priceIdr, hppIdr);
  // Exact integer comparison: (price - hpp) / price >= bps / 10000
  const passes = (priceIdr - hppIdr) * 10000 >= toBps(thresholdPct) * priceIdr;
  const floor = minPriceIdr(hppIdr, thresholdPct);
  return {
    priceIdr,
    hppIdr,
    marginPct,
    marginPctDisplay: Math.round(marginPct * 100) / 100,
    thresholdPct,
    passes,
    minPriceIdr: floor,
    options: practicalPriceOptions(floor).map((p) => ({ priceIdr: p, marginPct: grossMarginPct(p, hppIdr) })),
  };
}

// ---------------------------------------------------------------------------
// Stock, supplier ranking & PO drafts
// ---------------------------------------------------------------------------

export type StockLine = {
  itemId: string;
  name: string;
  baseUnit: BaseUnit;
  perUnit: number;
  need: number;
  stock: number | null;
  shortage: number;
  sufficient: boolean;
  isPerishable: boolean;
};

export type RankedQuote = {
  quoteId: string;
  supplierId: string;
  supplierName: string;
  packLabel: string;
  packSize: number;
  pricePerPackIdr: number;
  moqPacks: number;
  leadTimeDays: number;
  packs: number;
  buyQty: number;
  excess: number;
  totalIdr: number;
  /** pricePerPack / packSize minus master unit cost, per base unit (rounded). 0 = no variance. */
  costVariancePerUnitIdr: number;
};

export type DraftItem = RankedQuote & {
  itemId: string;
  itemName: string;
  baseUnit: BaseUnit;
  shortage: number;
  isPerishable: boolean;
  alternatives: RankedQuote[];
};

export type DraftStatus = "PENDING" | "BLOCKED" | "STALE" | "REJECTED" | "SUPERSEDED" | "EXECUTED";

export type DraftProposal = {
  supplierId: string | null;
  supplierName: string;
  items: DraftItem[];
  /** Short items that have no valid supplier quote. */
  unsourced: { itemId: string; itemName: string; shortage: number; baseUnit: BaseUnit }[];
  totalIdr: number;
  status: "PENDING" | "BLOCKED";
  blockReasons: string[];
};

export type StockPlan = {
  lines: StockLine[];
  missingStock: { itemId: string; name: string }[];
  allSufficient: boolean;
  drafts: DraftProposal[];
  totalIdr: number;
  spendingLimitIdr: number | null;
  overLimit: boolean;
};

export function isValidQuote(q: SupplierQuote, item: InventoryItem | undefined): boolean {
  return !!item && q.isActive && q.itemId === item.id && q.pricePerPackIdr > 0 && q.packSize > 0 && q.moqPacks >= 0;
}

export function rankQuotes(item: InventoryItem, shortage: number, quotes: SupplierQuote[]): RankedQuote[] {
  return quotes
    .filter((q) => isValidQuote(q, item))
    .map((q) => {
      const packs = Math.max(q.moqPacks, Math.ceil(shortage / q.packSize));
      const buyQty = packs * q.packSize;
      const variance =
        item.unitCostIdr === null ? 0 : Math.round(q.pricePerPackIdr / q.packSize - item.unitCostIdr);
      return {
        quoteId: q.id,
        supplierId: q.supplierId,
        supplierName: q.supplierName,
        packLabel: q.packLabel,
        packSize: q.packSize,
        pricePerPackIdr: q.pricePerPackIdr,
        moqPacks: q.moqPacks,
        leadTimeDays: q.leadTimeDays,
        packs,
        buyQty,
        excess: buyQty - shortage,
        totalIdr: packs * q.pricePerPackIdr,
        costVariancePerUnitIdr: variance,
      };
    })
    .sort((a, b) => a.totalIdr - b.totalIdr || a.moqPacks - b.moqPacks || a.leadTimeDays - b.leadTimeDays);
}

export type StockInput = {
  offer: CatalogOffer;
  items: InventoryItem[];
  quotes: SupplierQuote[];
  targetQty: number;
  policy: Policy;
  /** itemId -> quoteId chosen by the owner during a revision. */
  supplierOverrides?: Record<string, string>;
};

export function calculateStockAndPoDrafts(input: StockInput): StockPlan {
  const { offer, items, quotes, targetQty, policy, supplierOverrides = {} } = input;
  if (!Number.isInteger(targetQty) || targetQty < 1) throw new RangeError("Target harus bilangan bulat minimal 1.");

  const lines: StockLine[] = [];
  const missingStock: { itemId: string; name: string }[] = [];
  for (const comp of offer.components) {
    const item = items.find((i) => i.id === comp.itemId);
    if (!item) continue;
    const norm = normalizeQty(comp.qty, comp.unit ?? item.baseUnit, item.baseUnit);
    if (!norm.ok) continue;
    const need = norm.qty * targetQty;
    if (item.stock === null) missingStock.push({ itemId: item.id, name: item.name });
    const shortage = item.stock === null ? need : Math.max(0, need - item.stock);
    lines.push({
      itemId: item.id,
      name: item.name,
      baseUnit: item.baseUnit,
      perUnit: norm.qty,
      need,
      stock: item.stock,
      shortage,
      sufficient: shortage === 0,
      isPerishable: item.isPerishable,
    });
  }

  const bySupplier = new Map<string, DraftProposal>();
  const unsourced: DraftProposal["unsourced"] = [];
  for (const line of lines.filter((l) => l.shortage > 0 && l.stock !== null)) {
    const item = items.find((i) => i.id === line.itemId)!;
    const ranked = rankQuotes(item, line.shortage, quotes);
    if (ranked.length === 0) {
      unsourced.push({ itemId: line.itemId, itemName: line.name, shortage: line.shortage, baseUnit: line.baseUnit });
      continue;
    }
    const override = supplierOverrides[line.itemId];
    const chosen = ranked.find((r) => r.quoteId === override) ?? ranked[0];
    const draftItem: DraftItem = {
      ...chosen,
      itemId: line.itemId,
      itemName: line.name,
      baseUnit: line.baseUnit,
      shortage: line.shortage,
      isPerishable: line.isPerishable,
      alternatives: ranked.filter((r) => r.quoteId !== chosen.quoteId),
    };
    const existing = bySupplier.get(chosen.supplierId);
    if (existing) {
      existing.items.push(draftItem);
      existing.totalIdr += draftItem.totalIdr;
    } else {
      bySupplier.set(chosen.supplierId, {
        supplierId: chosen.supplierId,
        supplierName: chosen.supplierName,
        items: [draftItem],
        unsourced: [],
        totalIdr: draftItem.totalIdr,
        status: "PENDING",
        blockReasons: [],
      });
    }
  }

  const drafts = [...bySupplier.values()];
  if (unsourced.length > 0) {
    drafts.push({
      supplierId: null,
      supplierName: "Tanpa supplier valid",
      items: [],
      unsourced,
      totalIdr: 0,
      status: "BLOCKED",
      blockReasons: unsourced.map((u) => `${u.itemName} kurang tetapi tidak ada penawaran supplier aktif.`),
    });
  }

  // Spending limit applies to the accumulated total of every draft in this plan version.
  const totalIdr = drafts.reduce((s, d) => s + d.totalIdr, 0);
  const limit = policy.spendingLimitIdr;
  const overLimit = limit !== null && totalIdr > limit;
  if (overLimit) {
    for (const d of drafts) {
      d.status = "BLOCKED";
      d.blockReasons.push(`Total belanja ${formatRupiah(totalIdr)} melebihi batas ${formatRupiah(limit)}.`);
    }
  }

  return {
    lines,
    missingStock,
    allSufficient: lines.length > 0 && lines.every((l) => l.sufficient) && missingStock.length === 0,
    drafts,
    totalIdr,
    spendingLimitIdr: limit,
    overLimit,
  };
}

// ---------------------------------------------------------------------------
// Source data hash (staleness, AT-08)
// ---------------------------------------------------------------------------

export type SourceSnapshot = {
  offerId: string;
  composition: { itemId: string; qty: number }[];
  items: { id: string; name: string; unitCostIdr: number | null; stock: number | null; baseUnit: BaseUnit }[];
  quotes: { id: string; supplierName: string; itemId: string; packSize: number; pricePerPackIdr: number; moqPacks: number; leadTimeDays: number }[];
  marginThresholdPct: number;
  spendingLimitIdr: number | null;
};

/** Snapshot of everything a draft depends on: composition, costs, stock, active quotes and policy. */
export function buildSourceSnapshot(
  offer: CatalogOffer,
  items: InventoryItem[],
  quotes: SupplierQuote[],
  policy: Policy
): SourceSnapshot {
  const ids = new Set(offer.components.map((c) => c.itemId));
  return {
    offerId: offer.id,
    composition: offer.components
      .map((c) => {
        const item = items.find((i) => i.id === c.itemId);
        const norm = item ? normalizeQty(c.qty, c.unit ?? item.baseUnit, item.baseUnit) : null;
        return { itemId: c.itemId, qty: norm && norm.ok ? norm.qty : c.qty };
      })
      .sort((a, b) => a.itemId.localeCompare(b.itemId)),
    items: items
      .filter((i) => ids.has(i.id))
      .map((i) => ({ id: i.id, name: i.name, unitCostIdr: i.unitCostIdr, stock: i.stock, baseUnit: i.baseUnit }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    quotes: quotes
      .filter((q) => q.isActive && ids.has(q.itemId))
      .map((q) => ({
        id: q.id,
        supplierName: q.supplierName,
        itemId: q.itemId,
        packSize: q.packSize,
        pricePerPackIdr: q.pricePerPackIdr,
        moqPacks: q.moqPacks,
        leadTimeDays: q.leadTimeDays,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    marginThresholdPct: policy.marginThresholdPct,
    spendingLimitIdr: policy.spendingLimitIdr,
  };
}

/** cyrb53: small, deterministic 53-bit string hash. Not cryptographic; detects data drift only. */
function cyrb53(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

export function hashSnapshot(snapshot: SourceSnapshot): string {
  return cyrb53(JSON.stringify(snapshot));
}

export function computeSourceDataHash(
  offer: CatalogOffer,
  items: InventoryItem[],
  quotes: SupplierQuote[],
  policy: Policy
): string {
  return hashSnapshot(buildSourceSnapshot(offer, items, quotes, policy));
}

/** Flat-object equality that ignores key order: a snapshot read back from jsonb has its keys reordered. */
function sameFields<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

/** Human-readable differences between two snapshots, for the STALE notice. */
export function diffSnapshots(before: SourceSnapshot, after: SourceSnapshot): string[] {
  const out: string[] = [];
  if (before.marginThresholdPct !== after.marginThresholdPct)
    out.push(`Batas margin: ${formatPct(before.marginThresholdPct)} → ${formatPct(after.marginThresholdPct)}`);
  if (before.spendingLimitIdr !== after.spendingLimitIdr)
    out.push(
      `Batas belanja: ${before.spendingLimitIdr === null ? "tanpa batas" : formatRupiah(before.spendingLimitIdr)} → ${
        after.spendingLimitIdr === null ? "tanpa batas" : formatRupiah(after.spendingLimitIdr)
      }`
    );
  for (const b of before.items) {
    const a = after.items.find((i) => i.id === b.id);
    if (!a) {
      out.push(`${b.name}: dihapus dari data`);
      continue;
    }
    if (a.stock !== b.stock)
      out.push(`Stok ${b.name}: ${formatQtyOrEmpty(b.stock, b.baseUnit)} → ${formatQtyOrEmpty(a.stock, a.baseUnit)}`);
    if (a.unitCostIdr !== b.unitCostIdr)
      out.push(`Biaya ${b.name}: ${formatCostOrEmpty(b.unitCostIdr, b.baseUnit)} → ${formatCostOrEmpty(a.unitCostIdr, a.baseUnit)}`);
  }
  if (before.composition.length !== after.composition.length || !before.composition.every((c, i) => sameFields(c, after.composition[i])))
    out.push("Komposisi paket berubah");
  const quoteKey = (q: SourceSnapshot["quotes"][number]) => `${q.supplierName} ${formatRupiah(q.pricePerPackIdr)}/kemasan, MOQ ${q.moqPacks}`;
  for (const b of before.quotes) {
    const a = after.quotes.find((q) => q.id === b.id);
    if (!a) out.push(`Penawaran ${b.supplierName} tidak aktif lagi`);
    else if (!sameFields(a, b)) out.push(`Penawaran ${quoteKey(b)} → ${quoteKey(a)}`);
  }
  for (const a of after.quotes) if (!before.quotes.some((b) => b.id === a.id)) out.push(`Penawaran baru: ${quoteKey(a)}`);
  return out;
}

// ---------------------------------------------------------------------------
// Post-promo evaluation (AT-16)
// ---------------------------------------------------------------------------

export type CampaignEvaluation = {
  targetQty: number;
  actualUnitsSold: number;
  priceIdr: number;
  hppIdr: number;
  targetRevenueIdr: number;
  actualRevenueIdr: number;
  revenueVarianceIdr: number;
  actualCogsIdr: number;
  actualGrossProfitIdr: number;
  targetGrossProfitIdr: number;
  unitVariance: number;
  achievementPct: number;
};

/** Units of a promo sold through the till, with the HPP stored on those sales. */
export type RecordedSales = { units: number; cogsIdr: number };

/**
 * `actualUnitsSold` is the total. The part the till recorded keeps the HPP of its own sales; the rest, and every
 * unit when nothing was recorded, costs the HPP of the plan.
 */
export function evaluateCampaign(
  targetQty: number,
  actualUnitsSold: number,
  priceIdr: number,
  hppIdr: number,
  recorded?: RecordedSales
): CampaignEvaluation {
  if (!Number.isInteger(targetQty) || targetQty < 1) throw new RangeError("Target harus bilangan bulat minimal 1.");
  if (!Number.isInteger(actualUnitsSold) || actualUnitsSold < 0)
    throw new RangeError("Unit terjual harus bilangan bulat 0 atau lebih.");
  const targetRevenueIdr = targetQty * priceIdr;
  const actualRevenueIdr = actualUnitsSold * priceIdr;
  const known = recorded && recorded.units <= actualUnitsSold ? recorded : { units: 0, cogsIdr: 0 };
  const actualCogsIdr = known.cogsIdr + (actualUnitsSold - known.units) * hppIdr;
  return {
    targetQty,
    actualUnitsSold,
    priceIdr,
    hppIdr,
    targetRevenueIdr,
    actualRevenueIdr,
    revenueVarianceIdr: actualRevenueIdr - targetRevenueIdr,
    actualCogsIdr,
    actualGrossProfitIdr: actualRevenueIdr - actualCogsIdr,
    targetGrossProfitIdr: targetRevenueIdr - targetQty * hppIdr,
    unitVariance: actualUnitsSold - targetQty,
    achievementPct: (actualUnitsSold / targetQty) * 100,
  };
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const groupId = (n: number) => Math.abs(Math.round(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");

/** Rp22.000, −Rp220.000 (U+2212 minus). */
export function formatRupiah(amount: number): string {
  return `${amount < 0 && Math.round(amount) !== 0 ? "−" : ""}Rp${groupId(amount)}`;
}

/** 30,56% (2 decimals, comma). */
export function formatPct(value: number, decimals = 2): string {
  return `${value.toFixed(decimals).replace(".", ",")}%`;
}

export function formatNumber(n: number): string {
  const [int, dec] = Math.abs(n).toString().split(".");
  return `${n < 0 ? "−" : ""}${groupId(Number(int))}${dec ? `,${dec.slice(0, 2)}` : ""}`;
}

/** 15000 ml -> "15 L", 300 ml -> "300 ml", 12 pcs -> "12 pcs". */
export function formatQty(qty: number, unit: BaseUnit): string {
  if (unit === "ml" && Math.abs(qty) >= 1000) return `${formatNumber(qty / 1000)} L`;
  if (unit === "g" && Math.abs(qty) >= 1000) return `${formatNumber(qty / 1000)} kg`;
  return `${formatNumber(qty)} ${unit}`;
}

function formatQtyOrEmpty(qty: number | null, unit: BaseUnit) {
  return qty === null ? "kosong" : formatQty(qty, unit);
}

function formatCostOrEmpty(cost: number | null, unit: BaseUnit) {
  return cost === null ? "kosong" : `${formatRupiah(cost)}/${unit}`;
}

const WIB_FMT = new Intl.DateTimeFormat("id-ID", {
  timeZone: "Asia/Jakarta",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

/** "16 Des 2026, 14.05.09 WIB" */
export function formatWib(ms: number): string {
  return `${WIB_FMT.format(new Date(ms))} WIB`;
}

/** YYYYMMDD in Asia/Jakarta, for PO numbers. */
export function wibDateKey(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
  return parts.replace(/-/g, "");
}
