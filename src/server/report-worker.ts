import { and, eq, gt, isNull, or } from "drizzle-orm";
import { outlets, reports, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { createJobRunner, type QuotaLimiter } from "@/lib/ai/jobs";
import type { ModelResolver } from "@/lib/ai/read-only";
import { createJobStore } from "./job-store";

export function createReportWorker(db: Database, resolve: ModelResolver, limiter: QuotaLimiter) {
  let finance: ReturnType<ModelResolver>;
  try {
    finance = resolve("FINANCE", "primary");
  } catch {
    return null;
  }
  if (finance.role !== "FINANCE") return null;

  let fallback: ReturnType<ModelResolver> | undefined;
  try {
    fallback = resolve("FINANCE", "fallback");
  } catch {
    // Fallback is optional.
  }
  const domains = fallback?.role === "FINANCE" ? [finance.quotaDomain, fallback.quotaDomain] : [finance.quotaDomain];
  const worker = createJobRunner({
    store: createJobStore(db, Date.now, undefined, ["DAILY_REPORT", "MONTHLY_REPORT"]),
    resolve: (_, selection) => {
      if (selection !== "fallback") return finance;
      if (!fallback) throw new Error("Finance fallback is not configured.");
      return fallback;
    },
    limiter,
    timeoutMs: 15_000,
    async loadReport(claim, period) {
      const [row] = await db.select({
        reportId: reports.id, metrics: reports.metricsJson,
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
      return row ? { ...row, metrics: row.metrics as import("@/lib/reports-view").ReportMetrics } : null;
    },
  });
  return {
    ...worker,
    cooldownUntil() {
      const until = domains.map(domain => limiter.cooldownUntil(domain) ?? 0);
      // A fallback on another domain can still take work.
      return Math.min(...until);
    },
  };
}
