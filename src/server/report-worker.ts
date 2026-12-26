import { and, eq, gt, isNull, or } from "drizzle-orm";
import { outlets, reports, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { createJobRunner } from "@/lib/ai/jobs";
import type { ModelResolver } from "@/lib/ai/read-only";
import { createJobStore, policyVersionRef } from "./job-store";

export function createReportWorker(db: Database, resolve: ModelResolver) {
  return createJobRunner({
    store: createJobStore(db, Date.now, undefined, ["DAILY_REPORT", "MONTHLY_REPORT"]),
    resolve,
    timeoutMs: 15_000,
    async loadReport(claim, period) {
      const [row] = await db.select({
        reportId: reports.id, metrics: reports.metricsJson, policyVersion: outlets.policyVersion,
      }).from(reports)
        .innerJoin(outlets, eq(outlets.id, reports.outletId))
        .innerJoin(workspaces, eq(workspaces.id, outlets.workspaceId))
        .where(and(
          eq(workspaces.id, claim.workspaceId), eq(outlets.id, claim.outletId),
          or(isNull(workspaces.expiresAt), gt(workspaces.expiresAt, new Date())),
          eq(reports.jobId, claim.jobId), eq(reports.jobType, claim.jobType),
          eq(reports.revision, period.revision),
          eq(reports.periodStart, period.periodStart),
          eq(reports.periodEndExclusive, period.periodEndExclusive),
        ));
      return row ? { ...row, metrics: row.metrics as import("@/lib/reports-view").ReportMetrics, policyVersion: policyVersionRef(row.policyVersion) } : null;
    },
  });
}
