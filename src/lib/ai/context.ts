import { createHash } from "node:crypto";
import { z } from "zod";
import { calculateOfferHpp, calculateStockAndPoDrafts, evaluateMargin, formatPct, formatRupiah, minPriceIdr, rankQuotes } from "../umkm-engine";
import type { Role } from "../workspace-model";
import type { AgentRole } from "./models";

export function promptDate(now: number) {
  const today = new Date(now + 7 * 3_600_000).toISOString().slice(0, 10);
  return `Hari ini ${today} WIB. Untuk penjualan kemarin, gunakan tanggal kemarin sebagai start dan hari ini sebagai endExclusive.`;
}

const baseUnit = z.enum(["g", "ml", "pcs"]);
const inputUnit = z.enum(["g", "kg", "ml", "L", "pcs", "cup", "pack", "box"]);
export const fixtureSchema = z.object({
  synthetic: z.literal(true),
  referencePricesIdr: z.record(z.string(), z.number().int().positive()).optional(),
  history: z.object({
    workspaceId: z.string(),
    rows: z.array(z.object({ date: z.iso.date(), offerId: z.string(), qtySold: z.number().int().nonnegative(),
      revenueIdr: z.number().int().nonnegative(), cogsIdr: z.number().int().nonnegative(), source: z.literal("synthetic") })),
  }).optional(),
  workspace: z.object({
    id: z.string().min(1),
    outletId: z.string().min(1).optional(),
    name: z.string().min(1),
    outletName: z.string().min(1),
    policy: z.object({
      marginThresholdPct: z.number().min(0).lt(100),
      spendingLimitIdr: z.number().int().nonnegative().nullable(),
    }),
    items: z.array(z.object({
      id: z.string().min(1), name: z.string(),
      kind: z.enum(["RAW_MATERIAL", "SKU_PRODUCT", "PACKAGING"]),
      baseUnit, unitCostIdr: z.number().nonnegative().nullable(),
      stock: z.number().nonnegative().nullable(), isPerishable: z.boolean(),
    })),
    offers: z.array(z.object({
      id: z.string().min(1), name: z.string(), isBundle: z.boolean(), isActive: z.boolean().optional(),
      components: z.array(z.object({
        itemId: z.string().min(1), qty: z.number().positive(), unit: inputUnit.optional(),
      })),
    })),
    quotes: z.array(z.object({
      id: z.string(), supplierId: z.string(), supplierName: z.string(), itemId: z.string(),
      packSize: z.number().positive(), packLabel: z.string(), pricePerPackIdr: z.number().int().nonnegative(),
      moqPacks: z.number().int().nonnegative(), leadTimeDays: z.number().nonnegative(), isActive: z.boolean(),
    })),
  }),
});

type FixtureScope = {
  workspaceId: string;
  outletId?: string;
  actorRole: Role;
  agent: AgentRole;
};

export type ScopedFixture = z.infer<typeof fixtureSchema> & { outletId: string; sourceHash: string };

/** Single tenant/outlet gate for every fixture reader. Legacy fixtures without outletId use workspace.id as their one canonical outlet. */
export function parseScopedFixture(fixture: unknown, scope: { workspaceId: string; outletId?: string }): ScopedFixture {
  const parsed = fixtureSchema.parse(fixture);
  const { workspace, referencePricesIdr, history } = parsed;
  if (scope.workspaceId !== workspace.id || (history && history.workspaceId !== workspace.id)) throw new Error("Fixture workspace access denied.");
  const outletId = workspace.outletId ?? workspace.id;
  if (scope.outletId !== undefined && scope.outletId !== outletId) throw new Error("Fixture outlet access denied.");
  const sourceHash = createHash("sha256").update(JSON.stringify({ workspace, referencePricesIdr, history })).digest("hex");
  return { ...parsed, outletId, sourceHash };
}

export const marginInputSchema = z.strictObject({
  offerId: z.string().min(1),
  priceIdr: z.number().int().positive().safe(),
  targetQty: z.number().int().positive().safe(),
});
export type MarginInput = z.infer<typeof marginInputSchema>;

export const proposePricingInputSchema = z.strictObject({
  offerId: z.string().min(1),
  currentPriceIdr: z.number().int().positive().safe().optional(),
  targetQty: z.number().int().positive().safe().optional(),
});
export type ProposePricingInput = z.infer<typeof proposePricingInputSchema>;

export function createFixtureContext(fixture: unknown, scope: FixtureScope) {
  const { workspace, referencePricesIdr, history, sourceHash } = parseScopedFixture(fixture, scope);
  const { workspaceId, actorRole, agent } = scope;
  if ((actorRole !== "OWNER" && actorRole !== "STAFF") ||
      (actorRole === "STAFF" ? agent !== "STAFF" : !["HQ", "FINANCE", "OPS", "CREATIVE"].includes(agent))) {
    throw new Error("Agent access denied.");
  }

  const sourceRef = (entityType: "workspace" | "offer" | "item" | "sales_history", id: string) => ({
    entityType, id, sourceKind: "synthetic" as const, sourceHash,
  });

  return {
    agent,
    sourceHash,
    getOutletContext() {
      return {
        name: workspace.name,
        outletName: workspace.outletName,
        offers: workspace.offers.map(({ id, name }) => ({ id, name, referencePriceIdr: referencePricesIdr?.[id] ?? null })),
        ...(["HQ", "FINANCE", "OPS"].includes(agent) ? { policy: { ...workspace.policy } } : {}),
        sourceRefs: [sourceRef("workspace", workspace.id)],
      };
    },
    getRelatedContext(offerId: string) {
      const offer = workspace.offers.find(item => item.id === offerId && item.isActive !== false);
      if (!offer) return { status: "not_found" as const };
      if (agent === "CREATIVE") return { status: "forbidden" as const };
      const components = offer.components.map(component => {
        const item = workspace.items.find(entry => entry.id === component.itemId);
        return {
          itemId: component.itemId,
          name: item?.name ?? null,
          qty: component.qty,
          unit: component.unit ?? item?.baseUnit ?? null,
          ...(["HQ", "OPS", "STAFF"].includes(agent) ? { stock: item?.stock ?? null, stockUnit: item?.baseUnit ?? null } : {}),
        };
      });
      return {
        status: "ok" as const,
        data: { offerId, name: offer.name, components },
        sourceRefs: [sourceRef("offer", offerId)],
      };
    },
    getOfferCost(offerId: string) {
      if (agent !== "FINANCE") return { status: "forbidden" as const };
      const offer = workspace.offers.find(item => item.id === offerId && item.isActive !== false);
      if (!offer) return { status: "not_found" as const };
      const cost = calculateOfferHpp(offer, workspace.items);
      const sourceRefs = [sourceRef("offer", offerId)];
      return cost.ok ? { status: "ok" as const, data: { ...cost, offerName: offer.name }, sourceRefs }
        : { status: "missing_data" as const, offerName: offer.name, issues: cost.issues, sourceRefs };
    },
    getSalesSummary(start: string, endExclusive: string) {
      if (agent !== "FINANCE") return { status: "forbidden" as const };
      const timeRange = z.tuple([z.iso.date(), z.iso.date()]).safeParse([start, endExclusive]);
      if (!timeRange.success || start >= endExclusive) return { status: "invalid_input" as const };
      const days = (Date.parse(endExclusive) - Date.parse(start)) / 86_400_000;
      if (days > 366) return { status: "invalid_input" as const };
      if (!history) return { status: "missing_data" as const };
      const rows = history.rows.filter(row => row.date >= start && row.date < endExclusive);
      const keys = new Set(rows.map(row => `${row.date}:${row.offerId}`));
      const offers = new Set(workspace.offers.map(offer => offer.id));
      if (keys.size !== rows.length || rows.some(row => !offers.has(row.offerId))) return { status: "invalid_input" as const };
      const observedDays = new Set(rows.map(row => row.date)).size;
      const coverage = offers.size ? rows.length / (days * offers.size) : 0;
      const sum = rows.reduce((totals, row) => ({ units: totals.units + row.qtySold,
        revenueIdr: totals.revenueIdr + row.revenueIdr, cogsIdr: totals.cogsIdr + row.cogsIdr }), { units: 0, revenueIdr: 0, cogsIdr: 0 });
      const sourceRefs = [sourceRef("sales_history", workspaceId)];
      return { status: coverage === 1 ? "ok" as const : "missing_data" as const,
        data: { ...sum, grossProfitIdr: sum.revenueIdr - sum.cogsIdr, start, endExclusive, observedDays, coverage, sourceKind: "synthetic" as const }, sourceRefs };
    },
    getInventoryStatus(itemId: string) {
      if (!["OPS", "STAFF"].includes(agent)) return { status: "forbidden" as const };
      const item = workspace.items.find(entry => entry.id === itemId);
      if (!item) return { status: "not_found" as const };
      const sourceRefs = [sourceRef("item", itemId)];
      return { status: item.stock === null ? "missing_data" as const : "ok" as const,
        data: { itemId, name: item.name, unit: item.baseUnit, available: item.stock }, sourceRefs };
    },
    compareSupplierQuotes(itemId: string, shortage: number) {
      if (agent !== "OPS") return { status: "forbidden" as const };
      if (!Number.isFinite(shortage) || shortage <= 0) return { status: "invalid_input" as const };
      const item = workspace.items.find(entry => entry.id === itemId);
      if (!item) return { status: "not_found" as const };
      const sourceRefs = [sourceRef("item", itemId)];
      const quotes = rankQuotes(item, shortage, workspace.quotes);
      return { status: quotes.length ? "ok" as const : "missing_data" as const, itemName: item.name, data: quotes, sourceRefs };
    },
    previewPromo(offerId: string, priceIdr: number) {
      if (agent !== "CREATIVE") return { status: "forbidden" as const };
      if (!Number.isSafeInteger(priceIdr) || priceIdr <= 0) return { status: "invalid_input" as const };
      const offer = workspace.offers.find(entry => entry.id === offerId);
      if (!offer) return { status: "not_found" as const };
      return { status: "ok" as const, data: { offerId, name: offer.name, priceIdr, previewOnly: true,
        copy: `${offer.name} • ${formatRupiah(priceIdr)} — ${workspace.name}` }, sourceRefs: [sourceRef("offer", offerId)] };
    },
    evaluateMargin(input: z.infer<typeof marginInputSchema>) {
      if (agent !== "FINANCE") return { status: "forbidden" as const };
      const validated = marginInputSchema.safeParse(input);
      if (!validated.success) return { status: "invalid_input" as const };

      const { offerId, priceIdr, targetQty } = validated.data;
      const offer = workspace.offers.find(item => item.id === offerId && item.isActive !== false);
      if (!offer) return { status: "not_found" as const };
      const sourceRefs = [sourceRef("offer", offerId)];
      const hpp = calculateOfferHpp(offer, workspace.items);
      if (!hpp.ok) return { status: "missing_data" as const, offerName: offer.name, issues: hpp.issues, sourceRefs };

      const margin = evaluateMargin(priceIdr, hpp.hppIdr, workspace.policy.marginThresholdPct);
      return { status: "ok" as const, data: { offerId, offerName: offer.name, targetQty, ...margin,
        guardrailReason: margin.passes ? null : `Margin kotor ${formatPct(margin.marginPct)} di bawah batas kebijakan ${formatPct(margin.thresholdPct)} (harga minimum ${formatRupiah(margin.minPriceIdr)}).`,
      }, sourceRefs };
    },
    proposePricingOptions(input: ProposePricingInput) {
      if (agent !== "FINANCE") return { status: "forbidden" as const };
      const validated = proposePricingInputSchema.safeParse(input);
      if (!validated.success) return { status: "invalid_input" as const };
      const { offerId, currentPriceIdr, targetQty } = validated.data;
      const offer = workspace.offers.find(item => item.id === offerId && item.isActive !== false);
      if (!offer) return { status: "not_found" as const };
      const sourceRefs = [sourceRef("offer", offerId)];
      const hpp = calculateOfferHpp(offer, workspace.items);
      if (!hpp.ok) return { status: "missing_data" as const, issues: hpp.issues, sourceRefs };
      const refPrice = currentPriceIdr ?? referencePricesIdr?.[offerId] ?? minPriceIdr(hpp.hppIdr, workspace.policy.marginThresholdPct);
      const margin = evaluateMargin(refPrice, hpp.hppIdr, workspace.policy.marginThresholdPct);
      return {
        status: "ok" as const,
        data: {
          offerId, offerName: offer.name, targetQty: targetQty ?? null, currentPriceIdr: currentPriceIdr ?? null,
          hppIdr: hpp.hppIdr, thresholdPct: workspace.policy.marginThresholdPct, minPriceIdr: margin.minPriceIdr,
          currentMarginPct: currentPriceIdr !== undefined ? margin.marginPct : null,
          currentMarginPctDisplay: currentPriceIdr !== undefined ? margin.marginPctDisplay : null,
          passes: currentPriceIdr !== undefined ? margin.passes : null,
          guardrailReason: currentPriceIdr !== undefined && !margin.passes
            ? `Margin kotor ${formatPct(margin.marginPct)} di bawah batas kebijakan ${formatPct(workspace.policy.marginThresholdPct)} (harga minimum ${formatRupiah(margin.minPriceIdr)}).`
            : null,
          options: margin.options.map(o => ({ priceIdr: o.priceIdr, marginPct: o.marginPct, marginPctDisplay: Math.round(o.marginPct * 100) / 100 })),
        },
        sourceRefs,
      };
    },
    checkStock(input: MarginInput) {
      if (agent !== "OPS") return { status: "forbidden" as const };
      const validated = marginInputSchema.safeParse(input);
      if (!validated.success) return { status: "invalid_input" as const };
      const { offerId, targetQty, priceIdr } = validated.data;
      const offer = workspace.offers.find(item => item.id === offerId && item.isActive !== false);
      if (!offer) return { status: "not_found" as const };
      const sourceRefs = [sourceRef("offer", offerId)];
      const hpp = calculateOfferHpp(offer, workspace.items);
      if (!hpp.ok) return { status: "missing_data" as const, issues: hpp.issues, sourceRefs };
      if (!evaluateMargin(priceIdr, hpp.hppIdr, workspace.policy.marginThresholdPct).passes) {
        return { status: "blocked" as const, sourceRefs };
      }
      const data = calculateStockAndPoDrafts({ offer, items: workspace.items, quotes: workspace.quotes, targetQty, policy: workspace.policy });
      return {
        status: data.missingStock.length ? "missing_data" as const : data.drafts.some(draft => draft.status === "BLOCKED") ? "blocked" as const : "ok" as const,
        data, sourceRefs,
      };
    },
  };
}

export type FixtureContext = ReturnType<typeof createFixtureContext>;
