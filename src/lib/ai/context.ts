import { createHash } from "node:crypto";
import { z } from "zod";
import { calculateOfferHpp, calculateStockAndPoDrafts, evaluateMargin } from "../umkm-engine";
import type { Role } from "../workspace-model";
import type { AgentRole } from "./models";

const baseUnit = z.enum(["g", "ml", "pcs"]);
const inputUnit = z.enum(["g", "kg", "ml", "L", "pcs", "cup", "pack", "box"]);
const fixtureSchema = z.object({
  synthetic: z.literal(true),
  workspace: z.object({
    id: z.string().min(1),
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
      id: z.string().min(1), name: z.string(), isBundle: z.boolean(),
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
  actorRole: Role;
  agent: AgentRole;
};

export const marginInputSchema = z.strictObject({
  offerId: z.string().min(1),
  priceIdr: z.number().int().positive().safe(),
  targetQty: z.number().int().positive().safe(),
});
export type MarginInput = z.infer<typeof marginInputSchema>;

export function createFixtureContext(fixture: unknown, scope: FixtureScope) {
  const { workspace } = fixtureSchema.parse(fixture);
  const { workspaceId, actorRole, agent } = scope;
  if (workspaceId !== workspace.id) throw new Error("Fixture workspace access denied.");
  if ((actorRole !== "OWNER" && actorRole !== "STAFF") ||
      (actorRole === "STAFF" ? agent !== "STAFF" : !["HQ", "FINANCE", "OPS", "CREATIVE"].includes(agent))) {
    throw new Error("Agent access denied.");
  }

  const sourceHash = createHash("sha256").update(JSON.stringify(workspace)).digest("hex");
  const sourceRef = (entityType: "workspace" | "offer", id: string) => ({
    entityType, id, sourceKind: "synthetic" as const, sourceHash,
  });

  return {
    agent,
    sourceHash,
    getOutletContext() {
      return {
        name: workspace.name,
        outletName: workspace.outletName,
        offers: workspace.offers.map(({ id, name }) => ({ id, name })),
        ...(["HQ", "FINANCE", "OPS"].includes(agent) ? { policy: { ...workspace.policy } } : {}),
        sourceRefs: [sourceRef("workspace", workspace.id)],
      };
    },
    getRelatedContext(offerId: string) {
      const offer = workspace.offers.find(item => item.id === offerId);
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
    evaluateMargin(input: z.infer<typeof marginInputSchema>) {
      if (agent !== "FINANCE") return { status: "forbidden" as const };
      const validated = marginInputSchema.safeParse(input);
      if (!validated.success) return { status: "invalid_input" as const };

      const { offerId, priceIdr, targetQty } = validated.data;
      const offer = workspace.offers.find(item => item.id === offerId);
      if (!offer) return { status: "not_found" as const };
      const sourceRefs = [sourceRef("offer", offerId)];
      const hpp = calculateOfferHpp(offer, workspace.items);
      if (!hpp.ok) return { status: "missing_data" as const, issues: hpp.issues, sourceRefs };

      const margin = evaluateMargin(priceIdr, hpp.hppIdr, workspace.policy.marginThresholdPct);
      return { status: "ok" as const, data: { offerId, targetQty, ...margin }, sourceRefs };
    },
    checkStock(input: MarginInput) {
      if (agent !== "OPS") return { status: "forbidden" as const };
      const validated = marginInputSchema.safeParse(input);
      if (!validated.success) return { status: "invalid_input" as const };
      const { offerId, targetQty, priceIdr } = validated.data;
      const offer = workspace.offers.find(item => item.id === offerId);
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
