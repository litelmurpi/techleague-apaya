import { and, eq, gt, isNull, or } from "drizzle-orm";
import { outlets, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { createJobRunner } from "@/lib/ai/jobs";
import type { ModelResolver } from "@/lib/ai/read-only";
import { createJobStore, policyVersionRef } from "./job-store";
import { loadOutletData } from "./outlet-data";

export function createStockWorker(db: Database, resolve: ModelResolver, clock = Date.now) {
  return createJobRunner({
    store: createJobStore(db, clock, undefined, ["STOCK_CRITICAL"]),
    resolve,
    clock,
    timeoutMs: 15_000,
    async loadScope(workspaceId, outletId) {
      return db.transaction(async tx => {
        const [workspace] = await tx.select({
          name: workspaces.name, isDemo: workspaces.isDemo, policyVersion: outlets.policyVersion,
        }).from(outlets)
          .innerJoin(workspaces, eq(workspaces.id, outlets.workspaceId))
          .where(and(
            eq(workspaces.id, workspaceId), eq(outlets.id, outletId),
            or(isNull(workspaces.expiresAt), gt(workspaces.expiresAt, new Date(clock()))),
          ));
        if (!workspace) return null;
        const data = await loadOutletData(tx, outletId);
        return {
          policyVersion: policyVersionRef(workspace.policyVersion),
          sourceKind: workspace.isDemo ? "synthetic" as const : "actual" as const,
          fixture: {
            synthetic: true,
            workspace: { ...data, id: workspaceId, name: workspace.name, offers: data.offers.filter(o => o.isActive) },
          },
        };
      }, { isolationLevel: "repeatable read" });
    },
  });
}
