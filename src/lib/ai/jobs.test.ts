import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { APICallError } from "ai";
import { presetKedaiKopiSenja } from "../workspace-model";
import { closedPeriod, createFakeJobStore, createJobRunner, createQuotaLimiter, routeJob, type EnqueueInput, type JobResult, type JobScope } from "./jobs";
import { createMemoryStore, createTrustedScope } from "./memory";
import { createPromoArtifactStore } from "./promo-tools";
import { createReportStore, createReportDeliveryService } from "./reports";
import { createForecastRunner } from "./forecast";
import { recordPromoOutcome } from "./learning";
import type { AgentRole, ResolvedAgentModel } from "./models";

const workspace = presetKedaiKopiSenja(0);
const days = (start: string, count: number) => Array.from({ length: count }, (_, index) => new Date(Date.parse(start) + index * 86_400_000).toISOString().slice(0, 10));
const history = { workspaceId: workspace.id, rows: days("2026-11-01", 49).flatMap(date => workspace.offers.map(offer => ({
  date, offerId: offer.id, qtySold: 2, revenueIdr: 20000, cogsIdr: 10000, source: "synthetic" as const }))) };
const fixture = { synthetic: true, workspace, history };
const OUTLET = "outlet-dramaga";
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 10, text: 10, reasoning: undefined },
};

type Behavior = "ok" | { status: number; headers?: Record<string, string> } | "hang" | Promise<void>;
function model(role: AgentRole, provider: string, quotaDomain: string, behavior: Behavior = "ok"): ResolvedAgentModel {
  const mock = new MockLanguageModelV4({ provider, modelId: `${provider}-model`, doGenerate: async options => {
    if (behavior === "hang") {
      await new Promise((_, reject) => options.abortSignal?.addEventListener("abort", () => reject(options.abortSignal?.reason)));
    }
    if (behavior instanceof Promise) await behavior;
    if (typeof behavior === "object" && "status" in behavior) {
      throw new APICallError({ message: "provider error", url: "https://example.invalid", requestBodyValues: {},
        statusCode: behavior.status, responseHeaders: behavior.headers });
    }
    return { content: [{ type: "text", text: `Ringkasan ${role}` }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] };
  } });
  return { role, provider, modelId: `${provider}-model`, quotaDomain, model: mock };
}

let now: number;
const clock = () => now;
let store: ReturnType<typeof createFakeJobStore>;
let scope: JobScope;
const loadScope = (workspaceId: string, outletId: string) => workspaceId === workspace.id && outletId === OUTLET ? scope : null;

function job(overrides: Partial<EnqueueInput> & Pick<EnqueueInput, "jobType" | "dedupeKey" | "payload">): EnqueueInput {
  const action = overrides.jobType === "PROMO_PLAN" ? "persist_brief" : overrides.jobType.endsWith("REPORT") ? "persist_report" : "persist_finding";
  return { workspaceId: workspace.id, outletId: OUTLET, policyVersion: "policy-v1", allowedActions: [action], ...overrides };
}
const stockJob = (requiredQty = 8000, itemId = "oat") => job({ jobType: "STOCK_CRITICAL", dedupeKey: `STOCK_CRITICAL:${itemId}:episode-1:policy-v1`, payload: { itemId, requiredQty } });
const reportJob = (jobType: "DAILY_REPORT" | "MONTHLY_REPORT", periodStart: string, periodEndExclusive: string) =>
  job({ jobType, dedupeKey: `${jobType}:${periodStart}`, payload: { periodStart, periodEndExclusive } });

function runner(resolve: (role: AgentRole, selection?: "primary" | "fallback") => ResolvedAgentModel, extra: Partial<Parameters<typeof createJobRunner>[0]> = {}) {
  return createJobRunner({ store, resolve, loadScope, clock, ...extra });
}
const noModel = () => { throw new Error("model must not be called"); };
const asResult = (value: Awaited<ReturnType<ReturnType<typeof runner>["runOnce"]>>) => value as JobResult;

beforeEach(() => {
  now = Date.parse("2026-12-20T00:00:00Z"); // 07:00 WIB
  store = createFakeJobStore(clock, 60_000);
  scope = { fixture, policyVersion: "policy-v1" };
});

describe("deterministic job routing", () => {
  it("routes each job type directly to its role without an HQ call", () => {
    expect(["STOCK_CRITICAL", "FORECAST_RISK", "DAILY_REPORT", "MONTHLY_REPORT", "PROMO_PLAN"].map(type => routeJob(type as never)))
      .toEqual(["OPS", "OPS", "FINANCE", "FINANCE", "HQ"]);
  });

  it("STOCK_CRITICAL checks Senja stock/quotes in Ops and waits for the owner without approving a PO", async () => {
    const invoked: string[] = [];
    const { job: queued } = await store.enqueueJob(stockJob());
    const result = asResult(await runner(role => { invoked.push(role); return model(role, "ops-primary", "d-ops"); }).runOnce());
    expect(invoked).toEqual(["OPS"]);
    expect(result).toMatchObject({ state: "WAITING_OWNER", artifact: { artifactType: "ops_finding", content: { aiSummary: "Ringkasan OPS",
      facts: { itemId: "oat", available: 5000, shortage: 3000, poApproved: false, pendingOwnerAction: "REVIEW_PROCUREMENT",
        quotes: [{ supplierName: "FreshDairy", totalIdr: 120000 }, { supplierName: "KopiSupply" }] } } } });
    expect(store.getJob(queued.jobId)).toMatchObject({ state: "WAITING_OWNER", resultRefs: [result.artifact?.artifactId] });
    expect(JSON.stringify(result)).not.toMatch(/APPROVED"|approve_po/);
  });

  it("skips the model when stock is above the threshold and denies non-service actions", async () => {
    await store.enqueueJob(stockJob(4000));
    expect(await runner(noModel).runOnce()).toMatchObject({ state: "COMPLETED", trace: [] });
    await store.enqueueJob({ ...stockJob(), dedupeKey: "approve", allowedActions: ["persist_finding", "approve_po"] });
    expect(await runner(noModel).runOnce()).toMatchObject({ state: "BLOCKED", reason: "FORBIDDEN_ACTION_SCOPE" });
    expect(store.listArtifacts()).toHaveLength(0);
  });

  it("computes WIB closed periods across midnight and month boundaries", () => {
    expect(closedPeriod("DAILY_REPORT", Date.parse("2026-12-19T17:10:00Z"))).toEqual({ periodStart: "2026-12-19", periodEndExclusive: "2026-12-20", dedupeKey: "DAILY_REPORT:2026-12-19" });
    expect(closedPeriod("DAILY_REPORT", Date.parse("2026-12-19T16:59:00Z")).periodStart).toBe("2026-12-18");
    expect(closedPeriod("MONTHLY_REPORT", Date.parse("2026-11-30T17:35:00Z"))).toEqual({ periodStart: "2026-11-01", periodEndExclusive: "2026-12-01", dedupeKey: "MONTHLY_REPORT:2026-11-01" });
    expect(closedPeriod("MONTHLY_REPORT", Date.parse("2027-01-01T00:00:00Z")).periodStart).toBe("2026-12-01");
  });

  it("DAILY_REPORT and MONTHLY_REPORT route to Finance, dedupe the period and summarise closed synthetic sales", async () => {
    const invoked: string[] = [];
    const resolve = (role: AgentRole) => { invoked.push(role); return model(role, "finance-primary", "d-fin"); };
    const daily = closedPeriod("DAILY_REPORT", now);
    const first = await store.enqueueJob(reportJob("DAILY_REPORT", daily.periodStart, daily.periodEndExclusive));
    const repeat = await store.enqueueJob(reportJob("DAILY_REPORT", daily.periodStart, daily.periodEndExclusive));
    expect(repeat).toMatchObject({ created: false, job: { jobId: first.job.jobId } });
    expect(await runner(resolve).runOnce()).toMatchObject({ state: "COMPLETED", artifact: { artifactKey: "DAILY_REPORT:2026-12-19",
      content: { facts: { units: 6, revenueIdr: 60000, grossProfitIdr: 30000, coverage: 1 } } } });

    await store.enqueueJob(reportJob("MONTHLY_REPORT", "2026-11-01", "2026-12-01"));
    expect(await runner(resolve).runOnce()).toMatchObject({ state: "COMPLETED", artifact: { artifactKey: "MONTHLY_REPORT:2026-11-01",
      content: { facts: { units: 180, revenueIdr: 1_800_000, observedDays: 30 } } } });
    expect(invoked).toEqual(["FINANCE", "FINANCE"]);
    expect(store.listArtifacts()).toHaveLength(2);
  });

  it("releases the report lease and schedules a retry after a transient report read failure", async () => {
    const { job: queued } = await store.enqueueJob(reportJob("DAILY_REPORT", "2026-12-19", "2026-12-20"));
    const loadReport = vi.fn().mockRejectedValueOnce(new Error("temporary read error"));
    const run = runner(noModel, { loadReport });
    expect(await run.runOnce()).toMatchObject({ state: "RETRY_DELAYED", reason: "REPORT_LOAD_FAILED", retryAt: now + 30_000 });
    expect(store.getJob(queued.jobId)).toMatchObject({ state: "RETRY_DELAYED", attempt: 1 });
    expect(await run.runOnce()).toEqual({ state: "IDLE" });
    expect(loadReport).toHaveBeenCalledTimes(1);
  });

  it("refuses open, malformed or uncovered periods without calling a model", async () => {
    await store.enqueueJob(reportJob("DAILY_REPORT", "2026-12-20", "2026-12-21"));
    await store.enqueueJob(reportJob("MONTHLY_REPORT", "2026-11-02", "2026-12-02"));
    await store.enqueueJob(reportJob("DAILY_REPORT", "2026-10-01", "2026-10-02"));
    const run = runner(noModel);
    expect(await run.runOnce()).toMatchObject({ state: "FAILED", reason: "PERIOD_NOT_CLOSED" });
    expect(await run.runOnce()).toMatchObject({ state: "FAILED", reason: "INVALID_PAYLOAD" });
    expect(await run.runOnce()).toMatchObject({ state: "BLOCKED", reason: "INSUFFICIENT_DATA" });
  });
});

describe("fake claimed-job store", () => {
  it("lets only one of two racing workers claim a job", async () => {
    await store.enqueueJob(stockJob());
    const claims = await Promise.all([store.claimJob(), store.claimJob()]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(claims.find(Boolean)).toMatchObject({ attempt: 1, maxAttempts: 4, leaseUntil: new Date(now + 60_000).toISOString() });
  });

  it("rejects expired and superseded lease tokens on persist, renew and finish", async () => {
    await store.enqueueJob(stockJob());
    const stale = (await store.claimJob())!;
    now += 60_001;
    const artifact = { artifactKey: "k", artifactType: "ops_finding", content: {}, sourceRefs: [] };
    expect(await store.persistArtifact(stale, artifact)).toEqual({ status: "stale" });
    expect(await store.finishJob(stale, { state: "COMPLETED" })).toEqual({ status: "stale" });
    const fresh = (await store.claimJob())!;
    expect(fresh).toMatchObject({ jobId: stale.jobId, attempt: 2 });
    expect(fresh.leaseToken).not.toBe(stale.leaseToken);
    expect(await store.renewLease(stale)).toEqual({ status: "stale" });
    expect(await store.persistArtifact({ ...stale, leaseUntil: fresh.leaseUntil }, artifact)).toEqual({ status: "stale" });
    expect(await store.finishJob(fresh, { state: "COMPLETED" })).toMatchObject({ status: "ok", job: { state: "COMPLETED" } });
  });

  it("reuses the same artifact when a worker crashes after persist and before finish", async () => {
    const { job: queued } = await store.enqueueJob(stockJob());
    const crashing = { ...store, persistArtifact: async (...args: Parameters<typeof store.persistArtifact>) => {
      await store.persistArtifact(...args);
      throw new Error("worker crashed");
    } };
    const resolve = (role: AgentRole) => model(role, "ops-primary", "d-ops");
    await expect(createJobRunner({ store: crashing, resolve, loadScope, clock }).runOnce()).rejects.toThrow("worker crashed");
    const [first] = store.listArtifacts();
    expect(store.getJob(queued.jobId)).toMatchObject({ state: "RUNNING", attempt: 1 });
    expect(await runner(resolve).runOnce()).toEqual({ state: "IDLE" });

    now += 60_001;
    const result = asResult(await runner(resolve).runOnce());
    expect(result).toMatchObject({ state: "WAITING_OWNER", artifact: { artifactId: first.artifactId } });
    expect(store.listArtifacts()).toHaveLength(1);
    expect(store.getJob(queued.jobId)).toMatchObject({ attempt: 2, resultRefs: [first.artifactId] });
  });
});

describe("quota, fallback and failure handling", () => {
  it("honours Retry-After, cools the quota domain and uses the healthy role fallback", async () => {
    const limiter = createQuotaLimiter(clock);
    const calls: string[] = [];
    const resolve = (role: AgentRole, selection: "primary" | "fallback" = "primary") => {
      calls.push(selection);
      return selection === "primary" ? model(role, "primary", "d-primary", { status: 429, headers: { "retry-after": "90" } })
        : model(role, "fallback", "d-fallback");
    };
    await store.enqueueJob(stockJob());
    const result = asResult(await runner(resolve, { limiter }).runOnce());
    expect(result).toMatchObject({ state: "WAITING_OWNER", artifact: { content: { model: { provider: "fallback" } } }, trace: [
      { agent: "OPS", provider: "primary", quotaDomain: "d-primary", attempt: 1, status: "rate_limited" },
      { agent: "OPS", provider: "fallback", modelId: "fallback-model", quotaDomain: "d-fallback", status: "ok" },
    ] });
    expect(limiter.cooldownUntil("d-primary")).toBe(now + 90_000);

    await store.enqueueJob({ ...stockJob(), dedupeKey: "episode-2" });
    expect(await runner(resolve, { limiter }).runOnce()).toMatchObject({ state: "WAITING_OWNER",
      trace: [{ provider: "primary", status: "cooldown_skipped" }, { provider: "fallback", status: "ok" }] });
    expect(calls).toEqual(["primary", "fallback", "primary", "fallback"]);
  });

  it("retries a failed scope read before calling the model", async () => {
    const { job: queued } = await store.enqueueJob(stockJob());
    const resolve = vi.fn(noModel);
    const result = await runner(resolve, { loadScope: async () => { throw new Error("DB offline"); } }).runOnce();
    expect(result).toMatchObject({ state: "RETRY_DELAYED", reason: "SCOPE_LOAD_FAILED" });
    expect(store.getJob(queued.jobId)).toMatchObject({ state: "RETRY_DELAYED" });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("delays with bounded backoff when all providers are unavailable, then fails after the retry budget", async () => {
    const resolve = (role: AgentRole, selection?: "primary" | "fallback") => selection === "fallback"
      ? model(role, "fallback", "d-fallback", { status: 503 }) : model(role, "primary", "d-primary", { status: 429 });
    const { job: queued } = await store.enqueueJob(stockJob());
    const run = runner(resolve);
    const delays: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const result = asResult(await run.runOnce());
      expect(result).toMatchObject({ state: "RETRY_DELAYED", reason: "PROVIDER_UNAVAILABLE" });
      expect(store.getJob(queued.jobId)).toMatchObject({ state: "RETRY_DELAYED", attempt });
      delays.push(result.retryAt! - now);
      expect(await run.runOnce()).toEqual({ state: "IDLE" });
      now = result.retryAt!;
    }
    expect(delays).toEqual([30_000, 120_000, 600_000]);
    expect(await run.runOnce()).toMatchObject({ state: "FAILED", reason: "RETRY_EXHAUSTED" });
    expect(store.listArtifacts()).toHaveLength(0);
  });

  it("times out a hung model call and schedules a bounded retry", async () => {
    await store.enqueueJob(stockJob());
    const result = asResult(await runner(role => model(role, "slow", "d-slow", "hang"), { timeoutMs: 20 }).runOnce());
    expect(result).toMatchObject({ state: "RETRY_DELAYED", reason: "TIMEOUT", retryAt: now + 30_000,
      trace: [{ provider: "slow", modelId: "slow-model", quotaDomain: "d-slow", attempt: 1, status: "timeout" }] });
    expect(result.trace[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(store.listArtifacts()).toHaveLength(0);
  });

  it("blocks on provider auth errors without swapping models", async () => {
    const calls: string[] = [];
    await store.enqueueJob(stockJob());
    const result = await runner((role, selection = "primary") => { calls.push(selection); return model(role, "primary", "d", { status: 401 }); }).runOnce();
    expect(result).toMatchObject({ state: "BLOCKED", reason: "PROVIDER_AUTH_DENIED", trace: [{ status: "auth_denied" }] });
    expect(calls).toEqual(["primary"]);
    expect(await store.claimJob()).toBeNull();
  });

  it("blocks wrong outlet/workspace, changed policy and missing data without model calls or retries", async () => {
    await store.enqueueJob({ ...stockJob(), outletId: "other-outlet" });
    await store.enqueueJob({ ...stockJob(), workspaceId: "ws-other" });
    await store.enqueueJob(stockJob(8000, "unknown-item"));
    const run = createJobRunner({ store, resolve: noModel, clock,
      loadScope: (workspaceId, outletId) => outletId === OUTLET ? { fixture, policyVersion: "policy-v1" } : null });
    expect(await run.runOnce()).toMatchObject({ state: "BLOCKED", reason: "FORBIDDEN_SCOPE" });
    expect(await run.runOnce()).toMatchObject({ state: "BLOCKED", reason: "FORBIDDEN_SCOPE" });
    expect(await run.runOnce()).toMatchObject({ state: "BLOCKED", reason: "MISSING_DATA" });
    await store.enqueueJob({ ...stockJob(), dedupeKey: "policy" });
    scope = { fixture, policyVersion: "policy-v2" };
    expect(await runner(noModel).runOnce()).toMatchObject({ state: "BLOCKED", reason: "POLICY_CHANGED" });
    expect(await store.claimJob()).toBeNull();
  });

  it("caps global active jobs and concurrent calls per quota domain", async () => {
    let open!: () => void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    for (const key of ["a", "b", "c"]) await store.enqueueJob({ ...stockJob(), dedupeKey: key });
    const run = runner(role => model(role, "shared", "d-shared", gate), { maxActiveJobs: 2 });
    const first = run.runOnce();
    const second = run.runOnce();
    expect(await run.runOnce()).toEqual({ state: "BUSY" });
    expect(await second).toMatchObject({ state: "RETRY_DELAYED", trace: [{ status: "busy" }, { status: "busy" }] });
    open();
    expect(await first).toMatchObject({ state: "WAITING_OWNER" });
  });

  it("runs an owner-requested promo plan in HQ and leaves it for owner review", async () => {
    await store.enqueueJob(job({ jobType: "PROMO_PLAN", dedupeKey: "plan-1:v1", payload: { message: "Promo wisuda 50 paket", entityRef: "plan-1" } }));
    expect(await runner(role => model(role, "hq", "d-hq")).runOnce()).toMatchObject({ state: "WAITING_OWNER",
      artifact: { artifactType: "promo_brief", content: { aiSummary: "Ringkasan HQ", facts: { planRef: "plan-1" } } } });
  });
});

describe("domain job integration", () => {
  const actor = { workspaceId: workspace.id, outletId: OUTLET, actorRole: "OWNER" as const };
  const resolve = (role: AgentRole) => model(role, "mock", "mock");
  beforeEach(() => {
    scope.fixture = { ...fixture, workspace: { ...workspace, outletId: OUTLET } };
  });

  it("persists an episode, independent draft and staff task across a crash retry even without a model", async () => {
    const memoryStore = createMemoryStore();
    const artifactStore = createPromoArtifactStore();
    const input = stockJob();
    await store.enqueueJob({ ...input, payload: { ...input.payload, assigneeId: "staff-1", persistDeterministicOnLlmFailure: true } });
    const crashing = { ...store, finishJob: async () => { throw new Error("crash"); } };
    await expect(runner(noModel, { store: crashing, memoryStore, artifactStore }).runOnce()).rejects.toThrow("crash");
    const first = store.listArtifacts()[0];
    now += 60_001;
    expect(await runner(noModel, { memoryStore, artifactStore }).runOnce()).toMatchObject({
      state: "WAITING_OWNER", artifact: { artifactId: first.artifactId, content: { aiSummaryStatus: "AI_SUMMARY_PENDING" } },
    });
    const episodes = memoryStore.listStockEpisodes({ ...actor, agentRole: "OPS" }).data!;
    expect(episodes).toHaveLength(1);
    expect(episodes[0]).toMatchObject({ status: "OPEN", itemId: "oat", eventIds: [expect.any(String)] });
    expect(artifactStore.state.poDrafts).toEqual([expect.objectContaining({ sourceRef: { kind: "STOCK_EPISODE", episodeId: episodes[0].id }, poApproved: false })]);
    expect(artifactStore.state.tasks).toEqual([expect.objectContaining({ assigneeId: "staff-1", itemId: "oat", status: "OPEN" })]);
  });

  it("persists daily and monthly reports, refreshes demand and delivers once per report on crash retry", async () => {
    const memoryStore = createMemoryStore();
    const reportStore = createReportStore();
    const transport = { send: vi.fn(async () => ({ providerMessageId: "mail-1" })) };
    const deliveryService = createReportDeliveryService({ reportStore, transport });
    let weekend = 0;
    let weekday = 0;
    const rows = days("2026-11-18", 32).flatMap(date => {
      const total = [0, 6].includes(new Date(date).getUTCDay())
        ? (++weekend === 9 ? 67 : 62) : (++weekday === 23 ? 74 : 57);
      return workspace.offers.map(offer => ({
        date, offerId: offer.id, qtySold: offer.id === "paket-wisuda" ? total : 0,
        revenueIdr: 20000, cogsIdr: 10000, source: "synthetic" as const,
      }));
    });
    scope.fixture = { ...fixture, workspace: { ...workspace, outletId: OUTLET }, history: { workspaceId: workspace.id, rows } };
    const deps = { memoryStore, reportStore, deliveryService };
    const delivery = { recipientRef: "owner-email", email: "owner@example.test", optIn: true, recipientVerified: true };
    const daily = reportJob("DAILY_REPORT", "2026-12-19", "2026-12-20");
    await store.enqueueJob({ ...daily, payload: { ...daily.payload, delivery } });
    const crashing = { ...store, finishJob: async () => { throw new Error("crash"); } };
    await expect(runner(noModel, { ...deps, store: crashing }).runOnce()).rejects.toThrow("crash");
    now += 60_001;
    const result = asResult(await runner(noModel, deps).runOnce());
    expect(result).toMatchObject({ state: "COMPLETED", artifact: { content: { aiSummaryStatus: "AI_SUMMARY_PENDING" } } });
    const facts = (result.artifact!.content as { facts: { reportId: string } }).facts;
    expect(reportStore.getById(facts.reportId)).toMatchObject({ actuals: { unitsSold: 67 } });
    expect(memoryStore.listRelevantInsights({ ...actor, agentRole: "FINANCE" }).data).toEqual([
      expect.objectContaining({ kind: "WEEKDAY_WEEKEND_DEMAND", value: expect.objectContaining({ relativeLiftPct: expect.closeTo(8.3417, 3) }) }),
    ]);
    expect(transport.send).toHaveBeenCalledOnce();
    expect(result.artifact!.content).toMatchObject({ facts: { deliveryStatus: "SENT", deliveryId: expect.any(String) } });
    const monthly = reportJob("MONTHLY_REPORT", "2026-11-01", "2026-12-01");
    await store.enqueueJob({ ...monthly, payload: { ...monthly.payload, delivery } });
    expect(await runner(resolve, deps).runOnce()).toMatchObject({ state: "COMPLETED", artifact: { content: {
      aiSummaryStatus: "READY", facts: { observedDays: 13, reportId: expect.any(String) },
    } } });
    expect(transport.send).toHaveBeenCalledTimes(2);
  });

  it("delays a FORECAST_RISK job when the forecast runner throws, without a draft", async () => {
    const forecastRunner = vi.fn(async () => { throw new Error("runner down"); });
    await store.enqueueJob(job({ jobType: "FORECAST_RISK", dedupeKey: "forecast-throw", payload: {
      forecastRequest: { workspaceId: workspace.id, outletId: OUTLET, entityType: "offer", entityId: "paket-wisuda", unit: "pcs",
        actualCutoff: "2026-12-19", horizon: 3, sourceKind: "synthetic", series: days("2026-12-06", 14).map(date => ({ date, qty: 30 })) },
    } }));
    expect(await runner(noModel, { forecastRunner }).runOnce()).toMatchObject({ state: "RETRY_DELAYED", reason: "FORECAST_RUNNER_FAILED", retryAt: expect.any(Number) });
  });

  it("projects forecast shortage into an advisory Ops finding", async () => {
    const forecastRunner = vi.fn(createForecastRunner());
    await store.enqueueJob(job({ jobType: "FORECAST_RISK", dedupeKey: "forecast-1", payload: {
      forecastRequest: { workspaceId: workspace.id, outletId: OUTLET, entityType: "offer", entityId: "paket-wisuda", unit: "pcs",
        actualCutoff: "2026-12-19", horizon: 3, sourceKind: "synthetic", series: days("2026-12-06", 14).map(date => ({ date, qty: 30 })) },
    } }));
    expect(await runner(resolve, { forecastRunner }).runOnce()).toMatchObject({ state: "WAITING_OWNER", artifact: { content: {
      sourceKind: "forecast", facts: { advisoryOnly: true, sourceKind: "forecast", poApproved: false, lines: expect.arrayContaining([
        expect.objectContaining({ itemId: "oat", shortage: expect.any(Number) }),
      ]) },
    } } });
    expect(forecastRunner).toHaveBeenCalledOnce();
  });

  it("reuses an authorized prior promo outcome in the HQ brief", async () => {
    const memoryStore = createMemoryStore();
    const outcome = recordPromoOutcome(memoryStore, createTrustedScope({ ...actor, agentRole: "FINANCE", jobId: "evaluation-1" }), {
      planId: "plan-1", planVersion: 1, offerId: "paket-wisuda", targetQty: 50, actualUnitsSold: 40,
      priceIdr: 22000, hppIdr: 12500,
      asOf: "2026-12-02T00:00:00Z", sourceKind: "synthetic",
      sourceRefs: [{ entityType: "campaign_evaluation", id: "evaluation-1", sourceKind: "synthetic" }],
    });
    expect(outcome.status).toBe("ok");
    const insight = memoryStore.upsertInsight(createTrustedScope({ ...actor, agentRole: "FINANCE", jobId: "evaluation-1" }), {
      kind: "PROMO_OUTCOME", subjectRef: { entityType: "offer", id: "paket-wisuda", sourceKind: "synthetic" },
      periodStart: "2026-12-01", periodEndExclusive: "2026-12-02", asOf: "2026-12-02T00:00:00Z",
      metricVersion: "v1", method: "campaign_eval", value: outcome.data!.outcome, unit: "idr", sampleCount: 1,
      coverage: 1, sourceKind: "synthetic", sourceRefs: [{ entityType: "campaign_evaluation", id: "evaluation-1", sourceKind: "synthetic" }],
      sourceHash: "evaluation-hash",
    });
    expect(insight.status).toBe("ok");
    await store.enqueueJob(job({ jobType: "PROMO_PLAN", dedupeKey: "promo-2", payload: { message: "Promo berikutnya", offerId: "paket-wisuda" } }));
    expect(await runner(resolve, { memoryStore }).runOnce()).toMatchObject({ state: "WAITING_OWNER", artifact: { content: { facts: {
      priorOutcomes: [expect.objectContaining({ offerId: "paket-wisuda", actualUnits: 40 })],
      insightRefs: [{ id: insight.data!.insight.id, kind: "PROMO_OUTCOME", revision: 1 }],
    } } } });
  });
});
