import { createHash, randomUUID } from "node:crypto";
import { generateText } from "ai";
import { z } from "zod";
import { createFixtureContext, parseScopedFixture } from "./context";
import { forecastArtifactSchema, type ForecastArtifact } from "./forecast";
import type { MemoryStore, ServiceEnvelope, TypedRef } from "./memory";
import type { ModelResolver } from "./read-only";

const dayMs = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
const nextMonth = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
};
const hashJson = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = <T>(status: ServiceEnvelope["status"], code: string): ServiceEnvelope<T> => ({ status, issues: [{ code }] });

export const reportRequestSchema = z.strictObject({
  workspaceId: z.string().min(1),
  outletId: z.string().min(1),
  actorRole: z.literal("OWNER"),
  agentRole: z.enum(["FINANCE", "HQ"]),
  periodType: z.enum(["DAILY", "MONTHLY"]),
  periodStart: z.iso.date(),
  periodEndExclusive: z.iso.date(),
}).refine(({ periodType, periodStart, periodEndExclusive }) => periodType === "DAILY"
  ? periodEndExclusive === addDays(periodStart, 1)
  : periodStart.endsWith("-01") && periodEndExclusive === nextMonth(periodStart), "Period must be one calendar day or month.");
export type ReportRequest = z.input<typeof reportRequestSchema>;

export type PeriodReport = {
  reportId: string; workspaceId: string; outletId: string;
  periodType: "DAILY" | "MONTHLY"; periodStart: string; periodEndExclusive: string; sourceHash: string; generatedAt: string;
  actuals: {
    unitsSold: number; revenueIdr: number; cogsIdr: number; grossProfitIdr: number; grossMarginPct: number | null;
    coverage: number; observedDays: number; sourceKind: "actual" | "synthetic"; sourceRefs: TypedRef[];
  };
  insights: { id: string; kind: string; revision: number; value: unknown; periodStart: string; periodEndExclusive: string; sourceKind: string }[];
  forecast: (Pick<ForecastArtifact, "forecastId" | "entityType" | "entityId" | "unit" | "modelUsed" | "actualCutoff" | "horizon" | "predictions">
    & { sourceKind: "forecast" }) | null;
  aiSummaryStatus: "READY" | "AI_SUMMARY_PENDING";
  aiSummary: string | null;
};
type ReportKey = Pick<PeriodReport, "workspaceId" | "outletId" | "periodType" | "periodStart" | "periodEndExclusive" | "sourceHash">;
const keyOf = (k: ReportKey) => [k.workspaceId, k.outletId, k.periodType, k.periodStart, k.periodEndExclusive, k.sourceHash].join("|");

/** In-memory adapter of Revaldy's report persistence: create-or-return on the period + source key. */
export function createReportStore(snapshot?: string) {
  const reports = new Map<string, PeriodReport>(snapshot ? JSON.parse(snapshot) : []);
  return {
    snapshot: () => JSON.stringify([...reports]),
    find: (key: ReportKey) => structuredClone(reports.get(keyOf(key)) ?? null),
    getById: (reportId: string) => structuredClone([...reports.values()].find(r => r.reportId === reportId) ?? null),
    saveIfAbsent(report: PeriodReport) {
      const key = keyOf(report);
      const existing = reports.get(key);
      if (!existing) reports.set(key, structuredClone(report));
      else if (existing.aiSummaryStatus === "AI_SUMMARY_PENDING" && report.aiSummaryStatus === "READY") {
        reports.set(key, { ...existing, aiSummary: report.aiSummary, aiSummaryStatus: "READY" });
      }
      return structuredClone(reports.get(key)!);
    },
  };
}
export type ReportStore = ReturnType<typeof createReportStore>;

export type ReportDeps = {
  readFixture: () => unknown;
  reportStore: ReportStore;
  memoryStore?: MemoryStore;
  modelResolver?: ModelResolver;
  summarize?: (facts: unknown) => Promise<string | null>;
  forecast?: ForecastArtifact;
  clock?: () => Date;
  timeZone?: string;
};

const summaryInstructions = "Tulis ringkasan laporan keuangan 2-3 kalimat untuk pemilik kedai. Gunakan hanya angka yang diberikan, jangan menambah angka atau klaim baru. Bedakan aktual dan prediksi.";

/** Deterministic Finance period report. AI narrative is optional; its failure never blocks persisting actuals. */
export async function generatePeriodReport(input: ReportRequest, deps: ReportDeps): Promise<ServiceEnvelope<{ report: PeriodReport; idempotentReplay: boolean }>> {
  if (input?.actorRole !== "OWNER" || !["FINANCE", "HQ"].includes(input.agentRole)) return fail("forbidden", "REPORT_ROLE_DENIED");
  const parsed = reportRequestSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid_input", issues: parsed.error.issues.map(i => ({ code: "INVALID_INPUT", field: i.path.join("."), message: i.message })) };
  const request = parsed.data;
  const clock = deps.clock ?? (() => new Date());
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: deps.timeZone ?? "Asia/Jakarta" }).format(clock());
  if (request.periodEndExclusive > today) return fail("invalid_input", "PERIOD_NOT_CLOSED");

  let fixture: unknown;
  let fixtureHash: string;
  try {
    fixture = deps.readFixture();
    fixtureHash = parseScopedFixture(fixture, request).sourceHash;
  } catch {
    return fail("forbidden", "OUTLET_SCOPE_DENIED");
  }

  let forecast: PeriodReport["forecast"] = null;
  if (deps.forecast) {
    const artifact = forecastArtifactSchema.safeParse(deps.forecast);
    if (!artifact.success) return fail("invalid_input", "INVALID_FORECAST");
    const f = artifact.data;
    if (f.workspaceId !== request.workspaceId || f.outletId !== request.outletId) return fail("forbidden", "FORECAST_SCOPE_DENIED");
    forecast = { sourceKind: "forecast", forecastId: f.forecastId, entityType: f.entityType, entityId: f.entityId, unit: f.unit,
      modelUsed: f.modelUsed, actualCutoff: f.actualCutoff, horizon: f.horizon, predictions: f.predictions };
  }
  const listed = deps.memoryStore?.listRelevantInsights({ workspaceId: request.workspaceId, outletId: request.outletId, actorRole: "OWNER", agentRole: request.agentRole });
  const insights = listed?.status === "ok" ? (listed.data ?? []).map(i => ({ id: i.id, kind: i.kind, revision: i.revision, value: i.value,
    periodStart: i.periodStart, periodEndExclusive: i.periodEndExclusive, sourceKind: i.sourceKind })) : [];

  const key: ReportKey = { workspaceId: request.workspaceId, outletId: request.outletId, periodType: request.periodType,
    periodStart: request.periodStart, periodEndExclusive: request.periodEndExclusive,
    sourceHash: hashJson({ fixtureHash, forecast, insights: insights.map(i => [i.id, i.revision]) }) };
  const existing = deps.reportStore.find(key);
  if (existing && (existing.aiSummaryStatus === "READY" || (!deps.modelResolver && !deps.summarize))) return { status: existing.actuals.coverage === 1 ? "ok" : "missing_data", data: { report: existing, idempotentReplay: true }, sourceRefs: existing.actuals.sourceRefs };

  // Actuals always come from the Finance projection, also when HQ asks for the report.
  const summary = createFixtureContext(fixture, { workspaceId: request.workspaceId, outletId: request.outletId, actorRole: "OWNER", agent: "FINANCE" })
    .getSalesSummary(request.periodStart, request.periodEndExclusive);
  if (summary.status === "forbidden" || summary.status === "invalid_input") return fail(summary.status, "SALES_SUMMARY_REJECTED");
  if (!("data" in summary) || !summary.data || !summary.sourceRefs) return fail("missing_data", "SALES_HISTORY_MISSING");
  const { units, revenueIdr, cogsIdr, grossProfitIdr, coverage, observedDays, sourceKind } = summary.data;
  const actuals: PeriodReport["actuals"] = {
    unitsSold: units, revenueIdr, cogsIdr, grossProfitIdr, coverage, observedDays, sourceKind, sourceRefs: summary.sourceRefs,
    grossMarginPct: revenueIdr ? Math.round((grossProfitIdr / revenueIdr) * 10_000) / 100 : null,
  };

  let aiSummary: string | null = null;
  const facts = { period: { type: request.periodType, start: request.periodStart, endExclusive: request.periodEndExclusive }, actuals, forecast, insights };
  if (deps.summarize) {
    aiSummary = (await deps.summarize(facts))?.trim().slice(0, 1_000) || null;
  } else if (deps.modelResolver) {
    try {
      const model = deps.modelResolver("FINANCE");
      if (model.role !== "FINANCE") throw new Error("Model role mismatch");
      const { text } = await generateText({ model: model.model, instructions: summaryInstructions, abortSignal: AbortSignal.timeout(45_000), maxRetries: 0,
        prompt: JSON.stringify(facts) });
      aiSummary = text.trim().slice(0, 1_000) || null;
    } catch {
      aiSummary = null; // 429/5xx/timeout/unavailable: numbers persist, narrative stays pending for a later job.
    }
  }
  // ponytail: summary text is not number-checked against actuals; the typed actuals stay the authoritative figures.

  const report = deps.reportStore.saveIfAbsent({ ...key, reportId: randomUUID(), generatedAt: clock().toISOString(), actuals, insights, forecast,
    aiSummaryStatus: aiSummary ? "READY" : "AI_SUMMARY_PENDING", aiSummary });
  return { status: coverage === 1 ? "ok" : "missing_data", data: { report, idempotentReplay: !!existing }, sourceRefs: report.actuals.sourceRefs };
}

// ---------------------------------------------------------------------------
// Opt-in email delivery (separate from generation)
// ---------------------------------------------------------------------------

/** Transport signals a definite provider rejection with this; any other throw is treated as an ambiguous outcome. */
export class DeliveryRejectedError extends Error {}
export type ReportTransport = {
  send(message: { to: string; subject: string; text: string; idempotencyKey: string }): Promise<{ providerMessageId: string }>;
};
export type DeliveryPrincipal = { kind: "OWNER" | "SERVICE"; workspaceId: string; outletId: string };
export type DeliveryStatus = "SENDING" | "SENT" | "FAILED" | "UNCERTAIN";
export type DeliveryRecord = {
  deliveryKey: string; reportId: string; recipientRef: string; status: DeliveryStatus; attempts: number;
  providerMessageId: string | null; updatedAt: string;
};

const deliverySchema = z.strictObject({
  reportId: z.string().min(1),
  recipient: z.strictObject({ recipientRef: z.string().min(1).max(128), email: z.email(), optIn: z.boolean(), recipientVerified: z.boolean() }),
});
const reconcileSchema = z.strictObject({
  reportId: z.string().min(1), recipientRef: z.string().min(1), outcome: z.enum(["SENT", "NOT_SENT"]), providerMessageId: z.string().min(1).optional(),
});

const formatIdr = (value: number) => `Rp${value.toLocaleString("id-ID")}`;
function renderEmail(report: PeriodReport) {
  const a = report.actuals;
  const lines = [
    `Periode ${report.periodStart} s.d. sebelum ${report.periodEndExclusive} (${report.periodType}), data ${a.sourceKind}, cakupan ${Math.round(a.coverage * 100)}%.`,
    `Unit terjual: ${a.unitsSold}`, `Pendapatan: ${formatIdr(a.revenueIdr)}`, `HPP: ${formatIdr(a.cogsIdr)}`,
    `Laba kotor: ${formatIdr(a.grossProfitIdr)}${a.grossMarginPct === null ? "" : ` (${a.grossMarginPct}%)`}`,
    report.aiSummary ? `Ringkasan AI: ${report.aiSummary}` : "Ringkasan AI: belum tersedia.",
  ];
  if (report.forecast) lines.push(`Prediksi (bukan aktual) ${report.forecast.entityId}: ${report.forecast.predictions.map(p => `${p.date} ${p.point.toFixed(1)}`).join(", ")}`);
  return { subject: `Laporan ${report.periodType === "DAILY" ? "harian" : "bulanan"} ${report.periodStart}`, text: lines.join("\n") };
}

export function createReportDeliveryService(deps: { reportStore: ReportStore; transport: ReportTransport; clock?: () => Date; snapshot?: string }) {
  const deliveries = new Map<string, DeliveryRecord>(deps.snapshot ? JSON.parse(deps.snapshot) : []);
  for (const record of deliveries.values()) {
    if (record.status === "SENDING") record.status = "UNCERTAIN";
  }
  const now = () => (deps.clock ?? (() => new Date()))().toISOString();
  const keyFor = (reportId: string, recipientRef: string) => hashJson([reportId, recipientRef]);

  function scopedReport(principal: DeliveryPrincipal, reportId: string): ServiceEnvelope<PeriodReport> {
    if (!principal || !["OWNER", "SERVICE"].includes(principal.kind)) return fail("forbidden", "DELIVERY_PRINCIPAL_DENIED");
    const report = deps.reportStore.getById(reportId);
    if (!report) return fail("not_found", "REPORT_NOT_FOUND");
    if (report.workspaceId !== principal.workspaceId || report.outletId !== principal.outletId) return fail("forbidden", "REPORT_SCOPE_DENIED");
    return { status: "ok", data: report };
  }

  return {
    snapshot: () => JSON.stringify([...deliveries]),
    getDelivery: (reportId: string, recipientRef: string) => structuredClone(deliveries.get(keyFor(reportId, recipientRef)) ?? null),

    async deliver(principal: DeliveryPrincipal, input: z.input<typeof deliverySchema>): Promise<ServiceEnvelope<{ delivery: DeliveryRecord; idempotentReplay: boolean }>> {
      const parsed = deliverySchema.safeParse(input);
      if (!parsed.success) return fail("invalid_input", "INVALID_DELIVERY");
      const { reportId, recipient } = parsed.data;
      const scoped = scopedReport(principal, reportId);
      if (scoped.status !== "ok") return { status: scoped.status, issues: scoped.issues };
      if (!recipient.optIn) return fail("blocked", "RECIPIENT_NOT_OPTED_IN");
      if (!recipient.recipientVerified) return fail("blocked", "RECIPIENT_NOT_VERIFIED");

      const deliveryKey = keyFor(reportId, recipient.recipientRef);
      const existing = deliveries.get(deliveryKey);
      if (existing?.status === "SENT") return { status: "ok", data: { delivery: structuredClone(existing), idempotentReplay: true } };
      if (existing?.status === "SENDING" || existing?.status === "UNCERTAIN") {
        return { status: "conflict", data: { delivery: structuredClone(existing), idempotentReplay: true }, issues: [{ code: existing.status === "SENDING" ? "DELIVERY_IN_PROGRESS" : "DELIVERY_UNCERTAIN_RECONCILE_FIRST" }] };
      }

      const record: DeliveryRecord = { deliveryKey, reportId, recipientRef: recipient.recipientRef, status: "SENDING",
        attempts: (existing?.attempts ?? 0) + 1, providerMessageId: null, updatedAt: now() };
      deliveries.set(deliveryKey, record);
      try {
        const sent = await deps.transport.send({ to: recipient.email, idempotencyKey: deliveryKey, ...renderEmail(scoped.data!) });
        Object.assign(record, { status: "SENT", providerMessageId: sent.providerMessageId, updatedAt: now() });
        return { status: "ok", data: { delivery: structuredClone(record), idempotentReplay: false } };
      } catch (error) {
        const rejected = error instanceof DeliveryRejectedError;
        Object.assign(record, { status: rejected ? "FAILED" : "UNCERTAIN", updatedAt: now() });
        return { status: "upstream_error", data: { delivery: structuredClone(record), idempotentReplay: false },
          issues: [{ code: rejected ? "DELIVERY_REJECTED" : "DELIVERY_UNCERTAIN" }] };
      }
    },

    /** Resolves an UNCERTAIN delivery from the provider's status: SENT is final, NOT_SENT allows a new attempt. */
    reconcileDelivery(principal: DeliveryPrincipal, input: z.input<typeof reconcileSchema>): ServiceEnvelope<DeliveryRecord> {
      const parsed = reconcileSchema.safeParse(input);
      if (!parsed.success) return fail("invalid_input", "INVALID_RECONCILE");
      const scoped = scopedReport(principal, parsed.data.reportId);
      if (scoped.status !== "ok") return { status: scoped.status, issues: scoped.issues };
      const record = deliveries.get(keyFor(parsed.data.reportId, parsed.data.recipientRef));
      if (!record) return fail("not_found", "DELIVERY_NOT_FOUND");
      if (record.status !== "UNCERTAIN") return { status: "conflict", data: structuredClone(record), issues: [{ code: "DELIVERY_NOT_UNCERTAIN" }] };
      Object.assign(record, parsed.data.outcome === "SENT"
        ? { status: "SENT", providerMessageId: parsed.data.providerMessageId ?? null, updatedAt: now() }
        : { status: "FAILED", updatedAt: now() });
      return { status: "ok", data: structuredClone(record) };
    },
  };
}

export type ReportDeliveryService = ReturnType<typeof createReportDeliveryService>;
