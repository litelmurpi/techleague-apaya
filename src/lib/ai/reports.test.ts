import { describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { APICallError } from "ai";
import { presetKedaiKopiSenja } from "../workspace-model";
import { createForecastRunner } from "./forecast";
import { computeWeekdayWeekendDemand, demandInsightInput } from "./learning";
import { createMemoryStore, createTrustedScope } from "./memory";
import type { AgentRole, ResolvedAgentModel } from "./models";
import { createReportDeliveryService, createReportStore, DeliveryRejectedError, generatePeriodReport, type ReportRequest, type ReportTransport } from "./reports";

const workspace = presetKedaiKopiSenja(0);
const WS = workspace.id;
const prices: Record<string, [number, number]> = { "paket-wisuda": [22000, 12500], "matcha-latte": [25000, 9000], "kopi-karamel": [20000, 8000] };
// Synthetic Senja history 2026-11-18..2026-12-19 (32 days): paket qty cycles 2,3,4; matcha 3; karamel 1.
const dates = Array.from({ length: 32 }, (_, i) => new Date(Date.parse("2026-11-18") + i * 86_400_000).toISOString().slice(0, 10));
const rows = dates.flatMap((date, i) => workspace.offers.map(offer => {
  const qtySold = offer.id === "paket-wisuda" ? 2 + (i % 3) : offer.id === "matcha-latte" ? 3 : 1;
  const [price, hpp] = prices[offer.id];
  return { date, offerId: offer.id, qtySold, revenueIdr: qtySold * price, cogsIdr: qtySold * hpp, source: "synthetic" as const };
}));
const fixture = { synthetic: true as const, workspace, history: { workspaceId: WS, rows } };
const clock = () => new Date("2026-12-20T01:00:00Z"); // 08:00 WIB on 20 Dec

const daily: ReportRequest = { workspaceId: WS, outletId: WS, actorRole: "OWNER", agentRole: "FINANCE", periodType: "DAILY", periodStart: "2026-12-19", periodEndExclusive: "2026-12-20" };
const monthly: ReportRequest = { ...daily, periodType: "MONTHLY", periodStart: "2026-11-01", periodEndExclusive: "2026-12-01" };

function summaryModel(behavior: "ok" | number, calls: { n: number }): ResolvedAgentModel {
  const model = new MockLanguageModelV4({
    provider: "mock-finance", modelId: "finance-test",
    doGenerate: async () => {
      calls.n++;
      if (behavior !== "ok") throw new APICallError({ message: "provider error", url: "https://example.invalid", requestBodyValues: {}, statusCode: behavior });
      return {
        content: [{ type: "text", text: "Penjualan stabil; lihat angka aktual." }],
        finishReason: { unified: "stop", raw: undefined },
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } },
        warnings: [],
      };
    },
  });
  return { role: "FINANCE", provider: "mock-finance", modelId: "finance-test", quotaDomain: "mock", model };
}
const resolverFor = (behavior: "ok" | number, calls = { n: 0 }) => (role: AgentRole) => {
  if (role !== "FINANCE") throw new Error("unexpected role");
  return summaryModel(behavior, calls);
};

describe("periodic finance report", () => {
  it("computes exact daily and monthly synthetic actuals with coverage", async () => {
    const reportStore = createReportStore();
    const day = await generatePeriodReport(daily, { readFixture: () => fixture, reportStore, clock });
    expect(day.status).toBe("ok");
    expect(day.data!.report.actuals).toEqual({
      unitsSold: 7, revenueIdr: 161000, cogsIdr: 72500, grossProfitIdr: 88500, grossMarginPct: 54.97,
      coverage: 1, observedDays: 1, sourceKind: "synthetic", sourceRefs: [expect.objectContaining({ entityType: "sales_history", sourceKind: "synthetic" })],
    });
    expect(day.data!.report).toMatchObject({ forecast: null, aiSummaryStatus: "AI_SUMMARY_PENDING", aiSummary: null });

    // November only has 13 of 30 days in history: persisted, but flagged as incomplete.
    const month = await generatePeriodReport(monthly, { readFixture: () => fixture, reportStore, clock });
    expect(month.status).toBe("missing_data");
    expect(month.data!.report.actuals).toMatchObject({
      unitsSold: 90, revenueIdr: 2071000, cogsIdr: 930000, grossProfitIdr: 1141000, grossMarginPct: 55.09, observedDays: 13, coverage: 13 / 30,
    });
    expect(reportStore.getById(month.data!.report.reportId)).toEqual(month.data!.report);
  });

  it("rejects open, malformed and non-calendar periods", async () => {
    const deps = { readFixture: () => fixture, reportStore: createReportStore(), clock };
    for (const bad of [
      { ...daily, periodStart: "2026-12-20", periodEndExclusive: "2026-12-21" },
      { ...monthly, periodStart: "2026-12-01", periodEndExclusive: "2027-01-01" },
      { ...daily, periodStart: "2026-02-30", periodEndExclusive: "2026-03-01" },
      { ...daily, periodEndExclusive: "2026-12-21" },
      { ...monthly, periodStart: "2026-11-02", periodEndExclusive: "2026-12-02" },
    ]) {
      expect((await generatePeriodReport(bad, deps)).status).toBe("invalid_input");
    }
  });

  it("persists numbers with AI_SUMMARY_PENDING when the model is rate limited or unavailable, READY when healthy", async () => {
    for (const status of [429, 503]) {
      const result = await generatePeriodReport(daily, { readFixture: () => fixture, reportStore: createReportStore(), clock, modelResolver: resolverFor(status) });
      expect(result.status).toBe("ok");
      expect(result.data!.report).toMatchObject({ aiSummaryStatus: "AI_SUMMARY_PENDING", aiSummary: null, actuals: { revenueIdr: 161000 } });
    }
    const unresolvable = await generatePeriodReport(daily, { readFixture: () => fixture, reportStore: createReportStore(), clock,
      modelResolver: () => { throw new Error("AI_FINANCE_MODEL is not configured."); } });
    expect(unresolvable.data!.report.aiSummaryStatus).toBe("AI_SUMMARY_PENDING");

    const healthy = await generatePeriodReport(daily, { readFixture: () => fixture, reportStore: createReportStore(), clock, modelResolver: resolverFor("ok") });
    expect(healthy.data!.report).toMatchObject({ aiSummaryStatus: "READY", aiSummary: "Penjualan stabil; lihat angka aktual.", actuals: { revenueIdr: 161000 } });
  });

  it("replays the same period and source hash without regenerating or calling the model", async () => {
    const reportStore = createReportStore();
    const calls = { n: 0 };
    const deps = { readFixture: () => fixture, reportStore, clock, modelResolver: resolverFor("ok", calls) };
    const first = await generatePeriodReport(daily, deps);
    const replay = await generatePeriodReport(daily, deps);
    expect(calls.n).toBe(1);
    expect(replay.data).toEqual({ report: first.data!.report, idempotentReplay: true });
    const restored = await generatePeriodReport(daily, { ...deps, reportStore: createReportStore(reportStore.snapshot()) });
    expect(restored.data!.report.reportId).toBe(first.data!.report.reportId);
    expect(calls.n).toBe(1);

    const corrected = structuredClone(fixture);
    corrected.history.rows.find(r => r.date === "2026-12-19")!.qtySold = 9;
    const changed = await generatePeriodReport(daily, { ...deps, readFixture: () => corrected });
    expect(changed.data!.report.reportId).not.toBe(first.data!.report.reportId);
    expect(changed.data!.report.sourceHash).not.toBe(first.data!.report.sourceHash);
  });

  it("denies staff, creative and cross-outlet scopes", async () => {
    const deps = { readFixture: () => fixture, reportStore: createReportStore(), clock, modelResolver: resolverFor("ok") };
    expect(await generatePeriodReport({ ...daily, actorRole: "STAFF" } as unknown as ReportRequest, deps)).toMatchObject({ status: "forbidden" });
    expect(await generatePeriodReport({ ...daily, agentRole: "CREATIVE" } as unknown as ReportRequest, deps)).toMatchObject({ status: "forbidden" });
    expect(await generatePeriodReport({ ...daily, agentRole: "STAFF" } as unknown as ReportRequest, deps)).toMatchObject({ status: "forbidden" });
    expect(await generatePeriodReport({ ...daily, outletId: "other-outlet" }, deps)).toMatchObject({ status: "forbidden" });
    expect(await generatePeriodReport({ ...daily, workspaceId: "ws-other", outletId: "ws-other" }, deps)).toMatchObject({ status: "forbidden" });
    expect(await generatePeriodReport({ ...daily, agentRole: "HQ" }, deps)).toMatchObject({ status: "ok" });
  });

  it("attaches current insights and forecast separately from actuals", async () => {
    const memoryStore = createMemoryStore();
    const demand = computeWeekdayWeekendDemand(rows.map(({ date, offerId, qtySold }) => ({ date, offerId, qtySold, source: "synthetic" as const })), { closedThroughDate: "2026-12-19" });
    if (demand.status === "invalid_input") throw new Error("demand invalid");
    const ref = (entityType: "workspace" | "sales_history") => ({ entityType, id: WS, sourceKind: "synthetic" as const });
    const insight = memoryStore.upsertInsight(createTrustedScope({ workspaceId: WS, outletId: WS, agentRole: "FINANCE", runId: "run-1" }),
      demandInsightInput(demand, { subjectRef: ref("workspace"), sourceRefs: [ref("sales_history")], asOf: "2026-12-20T00:00:00Z" }));
    expect(insight.status).toBe("ok");
    const forecast = await createForecastRunner()({ workspaceId: WS, outletId: WS, entityType: "offer", entityId: "paket-wisuda", unit: "pcs",
      actualCutoff: "2026-12-19", horizon: 3, sourceKind: "synthetic", series: rows.filter(r => r.offerId === "paket-wisuda").map(r => ({ date: r.date, qty: r.qtySold })) });

    const result = await generatePeriodReport(daily, { readFixture: () => fixture, reportStore: createReportStore(), clock, memoryStore, forecast });
    const report = result.data!.report;
    expect(report.insights).toEqual([expect.objectContaining({ kind: "WEEKDAY_WEEKEND_DEMAND", sourceKind: "synthetic" })]);
    expect(report.forecast).toMatchObject({ sourceKind: "forecast", forecastId: forecast.forecastId, horizon: 3 });
    expect(report.actuals).toMatchObject({ sourceKind: "synthetic", unitsSold: 7 });
    expect(await generatePeriodReport(daily, { readFixture: () => fixture, reportStore: createReportStore(), clock,
      forecast: { ...forecast, outletId: "other-outlet" } })).toMatchObject({ status: "forbidden" });
  });
});

describe("opt-in report email delivery", () => {
  const owner = { kind: "OWNER" as const, workspaceId: WS, outletId: WS };
  const recipient = { recipientRef: "owner-1-email", email: "owner@example.test", optIn: true, recipientVerified: true };
  async function setup(send: ReportTransport["send"]) {
    const reportStore = createReportStore();
    const report = (await generatePeriodReport(daily, { readFixture: () => fixture, reportStore, clock })).data!.report;
    const transport = { send: vi.fn(send) };
    return { report, transport, service: createReportDeliveryService({ reportStore, transport, clock }) };
  }

  it("blocks non-opt-in, unverified, invalid and out-of-scope recipients without calling transport", async () => {
    const { report, transport, service } = await setup(async () => ({ providerMessageId: "m-1" }));
    const deliver = (input: Partial<typeof recipient>, principal = owner) => service.deliver(principal, { reportId: report.reportId, recipient: { ...recipient, ...input } });
    expect(await deliver({ optIn: false })).toMatchObject({ status: "blocked", issues: [{ code: "RECIPIENT_NOT_OPTED_IN" }] });
    expect(await deliver({ recipientVerified: false })).toMatchObject({ status: "blocked", issues: [{ code: "RECIPIENT_NOT_VERIFIED" }] });
    expect(await deliver({ email: "not-an-email" })).toMatchObject({ status: "invalid_input" });
    expect(await deliver({}, { ...owner, outletId: "other-outlet" })).toMatchObject({ status: "forbidden" });
    expect(await deliver({}, { ...owner, kind: "STAFF" } as unknown as typeof owner)).toMatchObject({ status: "forbidden" });
    expect(await service.deliver(owner, { reportId: "missing", recipient })).toMatchObject({ status: "not_found" });
    expect(transport.send).not.toHaveBeenCalled();
  });

  it("sends once and dedupes retries on the same report and recipient", async () => {
    const { report, transport, service } = await setup(async () => ({ providerMessageId: "m-1" }));
    const first = await service.deliver(owner, { reportId: report.reportId, recipient });
    expect(first).toMatchObject({ status: "ok", data: { idempotentReplay: false, delivery: { status: "SENT", providerMessageId: "m-1", attempts: 1 } } });
    const retry = await service.deliver({ ...owner, kind: "SERVICE" }, { reportId: report.reportId, recipient });
    expect(retry).toMatchObject({ status: "ok", data: { idempotentReplay: true, delivery: { status: "SENT" } } });
    expect(transport.send).toHaveBeenCalledOnce();
    const [message] = transport.send.mock.calls[0];
    expect(message).toMatchObject({ to: "owner@example.test", idempotencyKey: first.data!.delivery.deliveryKey });
    expect(message.text).toContain("Rp161.000");
  });

  it("marks ambiguous transport errors UNCERTAIN and blocks blind retry until reconciled", async () => {
    const { report, transport, service } = await setup(async () => { throw new Error("socket timeout"); });
    const input = { reportId: report.reportId, recipient };
    expect(await service.deliver(owner, input)).toMatchObject({ status: "upstream_error", data: { delivery: { status: "UNCERTAIN" } } });
    expect(await service.deliver(owner, input)).toMatchObject({ status: "conflict", issues: [{ code: "DELIVERY_UNCERTAIN_RECONCILE_FIRST" }] });
    expect(transport.send).toHaveBeenCalledOnce();

    expect(service.reconcileDelivery(owner, { reportId: report.reportId, recipientRef: recipient.recipientRef, outcome: "NOT_SENT" }))
      .toMatchObject({ status: "ok", data: { status: "FAILED" } });
    transport.send.mockImplementation(async () => ({ providerMessageId: "m-2" }));
    expect(await service.deliver(owner, input)).toMatchObject({ status: "ok", data: { delivery: { status: "SENT", attempts: 2, providerMessageId: "m-2" } } });
    expect(transport.send).toHaveBeenCalledTimes(2);

    const reconciledSent = await setup(async () => { throw new Error("gateway timeout"); });
    await reconciledSent.service.deliver(owner, { reportId: reconciledSent.report.reportId, recipient });
    expect(reconciledSent.service.reconcileDelivery(owner, { reportId: reconciledSent.report.reportId, recipientRef: recipient.recipientRef, outcome: "SENT", providerMessageId: "m-9" }))
      .toMatchObject({ status: "ok", data: { status: "SENT", providerMessageId: "m-9" } });
    expect(await reconciledSent.service.deliver(owner, { reportId: reconciledSent.report.reportId, recipient })).toMatchObject({ status: "ok", data: { idempotentReplay: true } });
    expect(reconciledSent.transport.send).toHaveBeenCalledOnce();
  });

  it("records a definite provider rejection as FAILED", async () => {
    const { report, service } = await setup(async () => { throw new DeliveryRejectedError("mailbox rejected"); });
    expect(await service.deliver(owner, { reportId: report.reportId, recipient })).toMatchObject({
      status: "upstream_error", data: { delivery: { status: "FAILED" } }, issues: [{ code: "DELIVERY_REJECTED" }] });
  });
});

it("upgrades a pending summary on replay without changing the report ID", async () => {
  const reportStore = createReportStore();
  const deps = { readFixture: () => fixture, reportStore, clock };
  const first = await generatePeriodReport(daily, deps);
  const replay = await generatePeriodReport(daily, { ...deps, modelResolver: resolverFor("ok") });
  expect(replay.data).toMatchObject({ idempotentReplay: true, report: {
    reportId: first.data!.report.reportId, aiSummaryStatus: "READY", aiSummary: "Penjualan stabil; lihat angka aktual.",
  } });
  expect(reportStore.getById(first.data!.report.reportId)).toEqual(replay.data!.report);
});

it.each(["SENT", "UNCERTAIN"] as const)("restores %s delivery without resending after restart", async status => {
  const reportStore = createReportStore();
  const report = (await generatePeriodReport(daily, { readFixture: () => fixture, reportStore, clock })).data!.report;
  const transport = { send: vi.fn(async () => {
    if (status === "UNCERTAIN") throw new Error("connection lost");
    return { providerMessageId: "m-1" };
  }) };
  const principal = { kind: "SERVICE" as const, workspaceId: WS, outletId: WS };
  const input = { reportId: report.reportId, recipient: { recipientRef: "owner-email", email: "owner@example.test", optIn: true, recipientVerified: true } };
  const service = createReportDeliveryService({ reportStore, transport, clock });
  await service.deliver(principal, input);
  const restored = createReportDeliveryService({ reportStore, transport, clock, snapshot: service.snapshot() });
  expect(await restored.deliver(principal, input)).toMatchObject({ data: { idempotentReplay: true, delivery: { status } } });
  expect(transport.send).toHaveBeenCalledOnce();
});
