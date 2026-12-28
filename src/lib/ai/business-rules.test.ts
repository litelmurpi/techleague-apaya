import { describe, expect, it } from "vitest";
import { calculateOfferHpp, calculateStockAndPoDrafts, evaluateMargin, normalizeQty, rankQuotes, type UnitConversion } from "../umkm-engine";
import { presetKedaiKopiSenja, presetTokoRitelKaryaLokal } from "../workspace-model";
import { createFixtureContext } from "./context";
import type { ForecastArtifact } from "./forecast";
import { createPromoArtifactStore, createStaffOperationalTools, generatePromoPoster, prepareProcurementDraft } from "./promo-tools";
import { createFakeJobStore } from "./jobs";
import { demandInsightInput, recordPromoOutcome, type DailySaleRow } from "./learning";
import { createMemoryStore, createTrustedScope, type ActorScope } from "./memory";
import {
  assertStaffSafePayload, buildReportJobDedupeKey, buildStockJobDedupeKey, computeStockTriggerBounds, createKedaiKopiPagiFixture,
  DEFAULT_DEMAND_THRESHOLDS, DEFAULT_RESTOCK_BUFFER_DAYS, DEFAULT_RESTOCK_COVER_DAYS, evaluateDemandInsightRule,
  evaluateForecastEligibility, evaluatePeriodicReportTrigger, evaluatePriorOutcomeEligibility, evaluateReportEmailGate,
  evaluateStaffCheckTaskRule, evaluateStockTrigger, reconcilePromoRealization, STAFF_TOOL_ALLOWLIST,
} from "./business-rules";

function requireOk<T extends { status: string }>(result: T): Extract<T, { status: "ok" }> {
  if (result.status !== "ok") throw new Error(`Expected ok, got ${result.status}`);
  return result as Extract<T, { status: "ok" }>;
}

const WS = "ws-kopi-pagi";
const scope: ActorScope = { workspaceId: WS, outletId: WS, actorRole: "OWNER", agentRole: "FINANCE" };
const dateAt = (i: number) => new Date(Date.parse("2026-11-01") + i * 86_400_000).toISOString().slice(0, 10);
const rows = (): DailySaleRow[] => Array.from({ length: 28 }, (_, i) => ({ date: dateAt(i), offerId: "americano-r", qtySold: [0, 6].includes(new Date(dateAt(i)).getUTCDay()) ? 20 : 10, source: "synthetic" }));
const demandOpts = { periodStart: "2026-11-01", closedThroughDate: "2026-11-28" };
const stockInput = { workspaceId: WS, outletId: WS, itemId: "beans", available: 300, threshold: 500, restockTargetQty: 1400, policyVersion: "policy-v1", existingEpisodes: [] };
const opened = { episodeId: "ep1", status: "OPEN" as const, openedAt: "2026-12-24T00:00:00Z" };
const report = { workspaceId: WS, outletId: WS, jobType: "DAILY_REPORT" as const, periodStart: "2026-12-23", policyVersion: "v1", nowMs: Date.parse("2026-12-23T17:00:00Z") };
const task = { outletId: WS, itemId: "beans", itemName: "Biji Kopi", reason: "STOCK_UNKNOWN" as const, episodeKey: "ep1", existingOpenTasks: [] };
const realization = { planId: "wisuda", planVersion: 1, targetQty: 50, priceIdr: 22000, hppIdr: 12500, isSynthetic: true,
  source: "MANUAL" as const, manualTotalUnits: 40,
  posSales: [{ saleId: "sale1", unitsSold: 30, unitHppIdr: 12500, status: "COMMITTED" as const },
    { saleId: "void1", unitsSold: 5, unitHppIdr: 12500, status: "VOIDED" as const }] };
function forecast(): ForecastArtifact {
  return { forecastId: "fc1", workspaceId: WS, outletId: WS, entityType: "offer", entityId: "americano-r", unit: "pcs",
    actualCutoff: "2026-12-20", horizon: 1, modelUsed: "moving_average_7d", status: "COMPLETED", sourceKind: "forecast", inputSourceKind: "synthetic",
    coverage: { observedDays: 28, expectedDays: 28, missingDays: 0, ratio: 1 }, predictions: [{ date: "2026-12-21", point: 20 }] };
}

describe("AT-15 Pagi, custom profile and AT-15R retail", () => {
  it("computes canonical Pagi cost, margin, procurement and independent fixture instances", () => {
    const fx = createKedaiKopiPagiFixture();
    const w = fx.workspace;
    expect(calculateOfferHpp(w.offers[0], w.items)).toMatchObject({ ok: true, hppIdr: 4630 });
    expect(evaluateMargin(18000, 4630, 35)).toMatchObject({ passes: true, marginPctDisplay: 74.28 });
    const plan = calculateStockAndPoDrafts({ ...w, offer: w.offers[0], targetQty: 40 });
    expect(plan.lines.find(l => l.itemId === "beans")).toMatchObject({ need: 720, stock: 300, shortage: 420 });
    expect(plan.drafts[0].items[0]).toMatchObject({ buyQty: 1000, totalIdr: 160000, excess: 580 });
    expect(plan.totalIdr).toBe(160000);
    expect(fx).toMatchObject({ synthetic: true, referencePricesIdr: { "americano-r": 18000 }, workspace: { id: WS, outletId: WS } });
    w.items[0].stock = 0;
    expect(createKedaiKopiPagiFixture().workspace.items[0].stock).toBe(300);
  });

  it("runs a custom profile through scoped context without preset identity dependencies", () => {
    const fx = createKedaiKopiPagiFixture();
    fx.workspace.id = "custom";
    fx.workspace.outletId = "custom-outlet";
    fx.workspace.name = "Kedai Mandiri";
    const ctx = createFixtureContext(fx, { workspaceId: "custom", outletId: "custom-outlet", actorRole: "OWNER", agent: "FINANCE" });
    expect(ctx.evaluateMargin({ offerId: "americano-r", targetQty: 40, priceIdr: 18000 })).toMatchObject({ status: "ok", data: { hppIdr: 4630, marginPctDisplay: 74.28 } });
  });

  it("preserves retail 20-bundle shortage, pack rounding and quote variance", () => {
    const w = presetTokoRitelKaryaLokal(0);
    const plan = calculateStockAndPoDrafts({ ...w, offer: w.offers[0], targetQty: 20 });
    expect(plan.drafts[0].items[0]).toMatchObject({ itemId: "kaos", shortage: 8, packs: 2, buyQty: 10, excess: 2, totalIdr: 440000, costVariancePerUnitIdr: -1000 });
  });
});

describe("AT-19 stock trigger lifecycle", () => {
  it("deduplicates an active episode until its job is blocked by a policy change, then requeues and handles recovery", async () => {
    const first = requireOk(evaluateStockTrigger(stockInput));
    const store = createFakeJobStore(() => 0);
    const enqueue = (jobContext: NonNullable<typeof first.jobContext>, episodeId: string) => {
      const { dedupeKey } = requireOk(buildStockJobDedupeKey({ itemId: stockInput.itemId, episodeId, policyVersion: jobContext.policyVersion }));
      return store.enqueueJob({ ...jobContext, dedupeKey });
    };
    expect(first).toMatchObject({ status: "ok", decision: "OPEN_EPISODE_AND_ENQUEUE", episodeSequence: 1, shouldEnqueueJob: true,
      jobContext: { workspaceId: WS, outletId: WS, policyVersion: "policy-v1", jobType: "STOCK_CRITICAL",
        payload: { itemId: "beans", requiredQty: 1400, persistDeterministicOnLlmFailure: true }, allowedActions: ["persist_finding"] } });
    expect(first.jobContext).not.toHaveProperty("dedupeKey");
    const original = await enqueue(first.jobContext!, "ep1");
    expect(original).toMatchObject({ created: true, job: { dedupeKey: "STOCK_CRITICAL:beans:ep1:policy-v1" } });
    expect(await enqueue(first.jobContext!, "ep1")).toMatchObject({ created: false, job: { jobId: original.job.jobId } });

    const active = { ...opened, policyVersion: stockInput.policyVersion, jobState: "QUEUED" as const };
    for (const episode of [opened, active]) {
      expect(evaluateStockTrigger({ ...stockInput, existingEpisodes: [episode] })).toMatchObject({
        decision: "DEDUPLICATED_OPEN_EPISODE", shouldEnqueueJob: false, activeEpisodeId: "ep1",
      });
    }

    const updated = { ...stockInput, policyVersion: "policy-v2" };
    const blocked = { ...active, jobState: "BLOCKED" as const, jobErrorCode: "POLICY_CHANGED" };
    const requeued = requireOk(evaluateStockTrigger({ ...updated, existingEpisodes: [blocked] }));
    expect(requeued).toMatchObject({ decision: "REENQUEUE_FOR_POLICY_CHANGE", shouldEnqueueJob: true, activeEpisodeId: "ep1",
      jobContext: { ...first.jobContext, policyVersion: "policy-v2" } });
    expect(requeued.jobContext).not.toHaveProperty("dedupeKey");
    const replacement = await enqueue(requeued.jobContext!, "ep1");
    expect(replacement).toMatchObject({ created: true, job: { dedupeKey: "STOCK_CRITICAL:beans:ep1:policy-v2" } });
    expect(await enqueue(requeued.jobContext!, "ep1")).toMatchObject({ created: false, job: { jobId: replacement.job.jobId } });

    const current = { ...active, policyVersion: updated.policyVersion };
    expect(evaluateStockTrigger({ ...updated, available: 501, existingEpisodes: [current] })).toMatchObject({
      decision: "CLOSE_RECOVERED_EPISODE", shouldEnqueueJob: false, recoveredEpisodeId: "ep1", keepsExistingPhysicalCheckTasksOpen: true,
    });
    const recovered = { ...current, status: "CLOSED" as const, closedAt: "2026-12-24T01:00:00Z" };
    const next = requireOk(evaluateStockTrigger({ ...updated, existingEpisodes: [recovered] }));
    expect(next).toMatchObject({ decision: "OPEN_EPISODE_AND_ENQUEUE", episodeSequence: 2 });
    expect(await enqueue(next.jobContext!, "ep2")).toMatchObject({ created: true, job: { dedupeKey: "STOCK_CRITICAL:beans:ep2:policy-v2" } });
    expect(evaluateStockTrigger({ ...stockInput, available: 501, existingEpisodes: [recovered] })).toMatchObject({ decision: "NO_TRIGGER", stockStatus: "OK" });
  });

  it("triggers at 200 ml, targets 900 ml for restock, and only closes the episode above the threshold", () => {
    expect([DEFAULT_RESTOCK_BUFFER_DAYS, DEFAULT_RESTOCK_COVER_DAYS]).toEqual([1, 7]);
    const bounds = requireOk(computeStockTriggerBounds({ avgDailyUse: 100, leadTimeDays: 1 }));
    expect(bounds).toEqual({ status: "ok", lowStockThresholdQty: 200, restockTargetQty: 900 });
    const input = { ...stockInput, itemId: "oat", threshold: bounds.lowStockThresholdQty, restockTargetQty: bounds.restockTargetQty };
    expect(evaluateStockTrigger({ ...input, available: 200 })).toMatchObject({
      decision: "OPEN_EPISODE_AND_ENQUEUE", stockStatus: "LOW", shouldEnqueueJob: true,
      jobContext: { payload: { itemId: "oat", requiredQty: 900, persistDeterministicOnLlmFailure: true } },
    });
    expect(evaluateStockTrigger({ ...input, available: 200, existingEpisodes: [opened] })).toMatchObject({
      decision: "DEDUPLICATED_OPEN_EPISODE", stockStatus: "LOW", shouldEnqueueJob: false,
    });
    const low = requireOk(evaluateStockTrigger({ ...input, available: 150 }));
    const requiredQty = low.jobContext?.payload?.requiredQty;
    expect(requiredQty).toBe(900);
    if (typeof requiredQty !== "number") throw new Error("Expected the restock target in the job payload");
    const workspace = presetKedaiKopiSenja(0);
    workspace.items.find(item => item.id === "oat")!.stock = 150;
    const draft = prepareProcurementDraft(createPromoArtifactStore(), { synthetic: true, workspace },
      { ...scope, agentRole: "OPS", workspaceId: workspace.id, outletId: workspace.id }, {
      sourceRef: { kind: "STOCK_EPISODE", episodeId: "ep-oat" },
      lines: [{ itemId: "oat", requiredQty }], idempotencyKey: "restock-oat",
    });
    expect(draft).toMatchObject({ status: "ok", data: { draft: { items: [{ itemId: "oat", shortage: 750 }] } } });
    expect(evaluateStockTrigger({ ...input, available: 0 })).toMatchObject({ decision: "OPEN_EPISODE_AND_ENQUEUE", stockStatus: "OUT" });
    expect(evaluateStockTrigger({ ...input, available: 201, existingEpisodes: [opened] })).toMatchObject({
      decision: "CLOSE_RECOVERED_EPISODE", stockStatus: "OK", keepsExistingPhysicalCheckTasksOpen: true,
    });
  });

  it("keeps fractional thresholds, rounds the target up, and rejects invalid or overflowing bounds", () => {
    const valid = { avgDailyUse: 12.25, leadTimeDays: 1, bufferDays: 0, coverDays: 2 };
    expect(computeStockTriggerBounds(valid)).toEqual({ status: "ok", lowStockThresholdQty: 12.25, restockTargetQty: 37 });
    for (const input of [{ ...valid, avgDailyUse: 0 }, { ...valid, avgDailyUse: Infinity }, { ...valid, avgDailyUse: Number.MAX_VALUE },
      { ...valid, avgDailyUse: Number.MAX_SAFE_INTEGER }, { ...valid, leadTimeDays: -1 }, { ...valid, bufferDays: 1.5 },
      { ...valid, coverDays: 0 }, { ...valid, extra: true }]) {
      expect(computeStockTriggerBounds(input)).toMatchObject({ status: "invalid_input" });
    }
  });

  it("deduplicates changed policies until the active job is blocked by POLICY_CHANGED", () => {
    const input = { ...stockInput, policyVersion: "policy-v2" };
    const previous = { ...opened, policyVersion: "policy-v1" };
    for (const episode of [
      previous, { ...previous, jobState: "QUEUED" as const }, { ...previous, jobState: "COMPLETED" as const },
      { ...previous, jobState: "BLOCKED" as const, jobErrorCode: "OTHER" },
      { ...previous, jobState: "BLOCKED" as const, jobErrorCode: "POLICY_CHANGED", policyVersion: input.policyVersion },
    ]) {
      expect(evaluateStockTrigger({ ...input, existingEpisodes: [episode] })).toMatchObject({
        decision: "DEDUPLICATED_OPEN_EPISODE", stockStatus: "LOW", shouldEnqueueJob: false,
      });
    }
    expect(evaluateStockTrigger({ ...input, existingEpisodes: [{ ...opened, jobState: "BLOCKED", jobErrorCode: "POLICY_CHANGED" }] })).toMatchObject({
      decision: "REENQUEUE_FOR_POLICY_CHANGE", stockStatus: "LOW", activeEpisodeId: "ep1", shouldEnqueueJob: true,
    });
  });

  it("validates and trims the three components of a dispatcher stock key", () => {
    const valid = { itemId: " beans ", episodeId: " ep1 ", policyVersion: " policy-v1 " };
    expect(buildStockJobDedupeKey(valid)).toEqual({ status: "ok", dedupeKey: "STOCK_CRITICAL:beans:ep1:policy-v1" });
    for (const input of [{ ...valid, itemId: "" }, { ...valid, episodeId: " " }, { ...valid, policyVersion: "\t" }, { ...valid, outletId: WS }]) {
      expect(buildStockJobDedupeKey(input)).toMatchObject({ status: "invalid_input" });
    }
  });

  it.each([
    ["itemId", { itemId: "a:b", episodeId: "c", policyVersion: "policy-v1" }],
    ["episodeId", { itemId: "a", episodeId: "b:c", policyVersion: "policy-v1" }],
    ["policyVersion", { itemId: "a", episodeId: "b", policyVersion: "c:policy-v1" }],
  ] as const)("rejects the stock dedupe key delimiter inside %s", (_field, input) => {
    expect(buildStockJobDedupeKey(input)).toEqual({ status: "invalid_input", issues: [{ code: "INVALID_INPUT" }] });
  });

  it("requests a physical check for unknown stock and handles zero stock", () => {
    expect(evaluateStockTrigger({ ...stockInput, available: null })).toMatchObject({ decision: "MISSING_STOCK_DATA", stockStatus: "UNKNOWN", shouldEnqueueJob: false, requiresPhysicalCheckTask: true, canCreatePoDraft: false });
  });

  it.each([0, -1, NaN, Infinity])("rejects threshold %s", threshold => {
    expect(evaluateStockTrigger({ ...stockInput, threshold }).status).toBe("invalid_input");
  });

  it("rejects negative stock and malformed episode dates", () => {
    expect(evaluateStockTrigger({ ...stockInput, available: -1 }).status).toBe("invalid_input");
    expect(evaluateStockTrigger({ ...stockInput, existingEpisodes: [{ ...opened, openedAt: "bad" }] }).status).toBe("invalid_input");
  });

  it.each([0, NaN, Infinity, stockInput.threshold - 1])("rejects an invalid restock target of %s", restockTargetQty => {
    expect(evaluateStockTrigger({ ...stockInput, restockTargetQty }).status).toBe("invalid_input");
  });
});

describe("AT-09/21 operational staff tasks", () => {
  function physicalCheck(input: Parameters<typeof evaluateStaffCheckTaskRule>[0]) {
    const result = evaluateStaffCheckTaskRule(input);
    if (result.decision !== "CREATE_PHYSICAL_CHECK_TASK") throw new Error("Expected a physical check task");
    return result;
  }

  it.each(["STOCK_UNKNOWN", "STOCK_CRITICAL_OPENED", "PERISHABLE_EXCESS_CHECK"] as const)("creates deterministic safe physical checks for %s", reason => {
    const input = { ...task, reason, episodeKey: "episode/very?long".repeat(20) };
    const result = physicalCheck(input);
    expect(result).toMatchObject({ shouldCreateTask: true, assignmentMode: "OUTLET_QUEUE", assigneeId: null,
      completableBy: ["OUTLET_STAFF", "OWNER"], staysOpenOnStockRecovery: true, mutatesStockOnComplete: false, requiresOwnerApprovalForPo: true });
    expect(result.taskId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(result).toEqual(evaluateStaffCheckTaskRule({ ...task, reason, episodeKey: "episode/very?long".repeat(20) }));
    expect(result.title).not.toMatch(/Rp|HPP|margin|supplier|\d/i);
    expect(assertStaffSafePayload(result)).toEqual({ safe: true });
  });

  it.each(["staff-ani", null, "", " "])("rejects the extra assigneeId field with value %s", assigneeId => {
    const input = { ...task, assigneeId };
    expect(evaluateStaffCheckTaskRule(input)).toMatchObject({
      status: "invalid_input", shouldCreateTask: false, issues: [{ code: "INVALID_INPUT" }],
    });
  });

  it("deduplicates matching open item or task IDs in one outlet", () => {
    const { taskId } = physicalCheck(task);
    for (const existing of [{ id: "other", itemId: "beans" }, { id: taskId }]) {
      expect(evaluateStaffCheckTaskRule({ ...task, existingOpenTasks: [{ ...existing, outletId: WS, status: "OPEN" }] })).toMatchObject({ decision: "DUPLICATE_OPEN_TASK", shouldCreateTask: false });
    }
    for (const existing of [{ id: taskId, outletId: "other", status: "OPEN" as const }, { id: taskId, outletId: WS, status: "DONE" as const }]) {
      expect(evaluateStaffCheckTaskRule({ ...task, existingOpenTasks: [existing] }).shouldCreateTask).toBe(true);
    }
    expect(physicalCheck({ ...task, episodeKey: "ep2" }).taskId).not.toBe(taskId);
    expect(STAFF_TOOL_ALLOWLIST).toEqual(["get_staff_context", "get_menu_recipe", "get_operational_stock", "get_active_promotions", "get_my_tasks", "complete_staff_task"]);
  });

  it.each(["manual", "automatic"] as const)("keeps one open check per item when the %s check starts first", first => {
    const store = createPromoArtifactStore();
    const ops = createStaffOperationalTools(store, createKedaiKopiPagiFixture(), { ...scope, agentRole: "OPS" });
    const manual = { taskId: "owner-check", title: "Periksa stok bahan", itemId: task.itemId };
    const evaluate = () => evaluateStaffCheckTaskRule({
      ...task, existingOpenTasks: store.state.tasks.map(({ id, outletId, itemId, status }) => ({ id, outletId, itemId, status })),
    });

    if (first === "manual") {
      expect(ops.assignStaffTask(manual).status).toBe("ok");
      expect(evaluate()).toMatchObject({ decision: "DUPLICATE_OPEN_TASK", shouldCreateTask: false });
    } else {
      const automatic = requireOk(evaluate());
      if (automatic.decision !== "CREATE_PHYSICAL_CHECK_TASK") throw new Error("Expected automatic physical check");
      expect(ops.assignStaffTask({ taskId: automatic.taskId, title: automatic.title, itemId: automatic.itemId }).status).toBe("ok");
      expect(ops.assignStaffTask(manual)).toMatchObject({ status: "conflict", issues: [{ code: "OPEN_ITEM_TASK_EXISTS" }] });
    }
    expect(evaluateStockTrigger({ ...stockInput, available: 501, existingEpisodes: [opened] })).toMatchObject({
      decision: "CLOSE_RECOVERED_EPISODE", keepsExistingPhysicalCheckTasksOpen: true,
    });
    expect(store.state.tasks).toMatchObject([{ itemId: task.itemId, status: "OPEN" }]);
  });

  it("deep-scans every owner financial field while allowing public sales prices", () => {
    const keys = ["hppIdr", "unitCostIdr", "marginPct", "marginThresholdPct", "spendingLimitIdr", "pricePerPackIdr", "supplierQuotes", "actualCogsIdr", "actualGrossProfitIdr", "targetGrossProfitIdr", "costVariancePerUnitIdr", "quotes"];
    for (const key of keys) expect(assertStaffSafePayload({ data: [{ nested: { [key]: 0 } }] })).toEqual({ safe: false, leakedPaths: [`data[0].nested.${key}`] });
    expect(assertStaffSafePayload({ priceIdr: 18000, stock: 0, items: [null, "beans"] })).toEqual({ safe: true });
    const shared = { hppIdr: 1 };
    expect(assertStaffSafePayload([shared, shared])).toEqual({ safe: false, leakedPaths: ["[0].hppIdr", "[1].hppIdr"] });
  });
});

describe("AT-20 periodic reports and email", () => {
  it("waits until 00:00 WIB and returns daily job context without a dispatcher key", () => {
    expect(evaluatePeriodicReportTrigger({ ...report, nowMs: report.nowMs - 60000 })).toMatchObject({ decision: "PERIOD_NOT_CLOSED", shouldEnqueueJob: false });
    const result = evaluatePeriodicReportTrigger(report);
    expect(result).toMatchObject({ shouldEnqueueJob: true, periodEndExclusive: "2026-12-24", revision: 1,
      jobContext: { workspaceId: WS, outletId: WS, policyVersion: "v1", jobType: "DAILY_REPORT", allowedActions: ["persist_report"],
        payload: { periodStart: "2026-12-23", periodEndExclusive: "2026-12-24", revision: 1 } } });
    expect(result.jobContext).not.toHaveProperty("dedupeKey");
  });

  it.each([
    ["DAILY_REPORT", "2026-12-23", "2026-12-24"],
    ["MONTHLY_REPORT", "2026-12-01", "2027-01-01"],
  ] as const)("queues exactly one new %s revision from a POS void and deduplicates replay", async (jobType, periodStart, periodEndExclusive) => {
    const store = createFakeJobStore(() => 0);
    const enqueue = (revision?: number) => {
      const result = requireOk(evaluatePeriodicReportTrigger({
        ...report, jobType, periodStart, revision, nowMs: Date.parse("2027-01-01T00:00:00Z"),
      }));
      expect(result).toMatchObject({ shouldEnqueueJob: true, periodEndExclusive, revision: revision ?? 1,
        jobContext: { jobType, payload: { periodStart, periodEndExclusive, revision: revision ?? 1 } } });
      expect(result.jobContext).not.toHaveProperty("dedupeKey");
      const key = requireOk(buildReportJobDedupeKey({ jobType, periodStart, revision: result.revision }));
      return store.enqueueJob({ ...result.jobContext!, dedupeKey: key.dedupeKey });
    };
    const initial = await enqueue();
    expect(initial).toMatchObject({ created: true, job: { dedupeKey: `${jobType}:${periodStart}` } });
    // Simulate the backend dispatcher delivering and replaying the same POS void revision.
    const voidRevision = 2;
    const corrected = await enqueue(voidRevision);
    expect(corrected).toMatchObject({ created: true, job: { dedupeKey: `${jobType}:${periodStart}:r2` } });
    expect(corrected.job.jobId).not.toBe(initial.job.jobId);
    expect(await enqueue(voidRevision)).toMatchObject({ created: false, job: { jobId: corrected.job.jobId } });
    expect((await store.claimJob())?.jobId).toBe(initial.job.jobId);
    expect((await store.claimJob())?.jobId).toBe(corrected.job.jobId);
    expect(await store.claimJob()).toBeNull();
  });

  it("validates report key inputs and defaults the revision to one", () => {
    const valid = { jobType: "MONTHLY_REPORT", periodStart: "2024-02-01" } as const;
    expect(buildReportJobDedupeKey(valid)).toEqual({ status: "ok", dedupeKey: "MONTHLY_REPORT:2024-02-01" });
    for (const input of [{ ...valid, periodStart: "2024-02-29" }, { ...valid, periodStart: "2024-02-30" }, { ...valid, extra: true },
      ...[0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1].map(revision => ({ ...valid, revision }))]) {
      expect(buildReportJobDedupeKey(input)).toMatchObject({ status: "invalid_input" });
    }
    const unknownType = JSON.parse('{"jobType":"FORECAST_RISK","periodStart":"2024-02-01"}');
    expect(buildReportJobDedupeKey(unknownType)).toMatchObject({ status: "invalid_input" });
    expect(evaluatePeriodicReportTrigger({ ...report, revision: 0 })).toMatchObject({ status: "invalid_input", shouldEnqueueJob: false });
  });

  it("handles monthly/year/leap boundaries and respects the requested timezone", () => {
    expect(evaluatePeriodicReportTrigger({ ...report, jobType: "MONTHLY_REPORT", periodStart: "2026-12-01", nowMs: Date.parse("2026-12-31T17:00:00Z") })).toMatchObject({ shouldEnqueueJob: true, periodEndExclusive: "2027-01-01" });
    expect(evaluatePeriodicReportTrigger({ ...report, periodStart: "2024-02-29", nowMs: Date.parse("2024-02-29T17:00:00Z") }).periodEndExclusive).toBe("2024-03-01");
    expect(evaluatePeriodicReportTrigger({ ...report, timezone: "UTC" }).shouldEnqueueJob).toBe(false);
    expect(evaluatePeriodicReportTrigger({ ...report, timezone: "bogus" }).status).toBe("invalid_input");
    expect(evaluatePeriodicReportTrigger({ ...report, jobType: "MONTHLY_REPORT", periodStart: "2026-12-02" }).status).toBe("invalid_input");
    expect(evaluatePeriodicReportTrigger({ ...report, periodStart: "2026-02-30" }).status).toBe("invalid_input");
    expect(evaluatePeriodicReportTrigger({ ...report, nowMs: Infinity }).status).toBe("invalid_input");
  });

  it("requires all four email gates plus a valid email and reports every failure", () => {
    const gate = { ownerApproved: true, scheduleActive: true, optIn: true, recipientVerified: true, email: "owner@example.com" };
    expect(evaluateReportEmailGate(gate)).toEqual({ allowed: true, reasons: [] });
    for (const [field, code] of [["ownerApproved", "OWNER_APPROVAL_REQUIRED"], ["scheduleActive", "SCHEDULE_INACTIVE"], ["optIn", "RECIPIENT_NOT_OPTED_IN"], ["recipientVerified", "RECIPIENT_NOT_VERIFIED"]] as const) {
      expect(evaluateReportEmailGate({ ...gate, [field]: false })).toEqual({ allowed: false, reasons: [code] });
    }
    expect(evaluateReportEmailGate({ ...gate, email: "bad" })).toEqual({ allowed: false, reasons: ["INVALID_EMAIL"] });
    expect(evaluateReportEmailGate({ ownerApproved: false, scheduleActive: false, optIn: false, recipientVerified: false, email: "bad" }).reasons).toHaveLength(5);
  });
});

describe("AT-23 observed demand and correction revisions", () => {
  it("applies 28/4/10 thresholds and computes independent weekday/weekend arithmetic", () => {
    expect(DEFAULT_DEMAND_THRESHOLDS).toEqual({ minClosedDays: 28, minWeekendDays: 4, minWeekdayDays: 10 });
    expect(evaluateDemandInsightRule(rows(), demandOpts)).toMatchObject({ status: "CURRENT", excludedOpenPeriodRows: 0, observedZeroSalesDays: 0, missingDays: 0,
      data: { closedDays: 28, weekendDays: 8, weekdayDays: 20, weekendUnits: 160, weekdayUnits: 200, weekendMean: 20, weekdayMean: 10, relativeLiftPct: 100, coverage: 1, sourceKind: "synthetic" } });
    expect(evaluateDemandInsightRule(rows().slice(1), demandOpts)).toMatchObject({ status: "INSUFFICIENT_DATA", missingDays: 1 });
    expect(evaluateDemandInsightRule(rows(), { ...demandOpts, minWeekendDays: 9 }).status).toBe("INSUFFICIENT_DATA");
    expect(evaluateDemandInsightRule(rows(), { ...demandOpts, minWeekdayDays: 21 }).status).toBe("INSUFFICIENT_DATA");
  });

  it("distinguishes observed zero, absent dates and excluded unclosed dates", () => {
    const zero = rows().map(r => ({ ...r, qtySold: 0 }));
    expect(evaluateDemandInsightRule(zero, demandOpts)).toMatchObject({ status: "CURRENT", observedZeroSalesDays: 28, missingDays: 0, data: { weekdayMean: 0, relativeLiftPct: null, coverage: 1 } });
    expect(evaluateDemandInsightRule(zero.slice(1), demandOpts)).toMatchObject({ status: "INSUFFICIENT_DATA", observedZeroSalesDays: 27, missingDays: 1, data: { coverage: 27 / 28 } });
    const base = evaluateDemandInsightRule(rows(), demandOpts);
    const extra = evaluateDemandInsightRule([...rows(), { date: "2026-11-29", offerId: "americano-r", qtySold: 9999, source: "synthetic" }], demandOpts);
    expect(extra).toMatchObject({ ...base, excludedOpenPeriodRows: 1 });
  });

  it("allows explicit thresholds and rejects forecast, mixed, duplicate and invalid observations", () => {
    expect(evaluateDemandInsightRule(rows().slice(0, 7), { closedThroughDate: "2026-11-07", minClosedDays: 7, minWeekendDays: 2, minWeekdayDays: 5 }).status).toBe("CURRENT");
    expect(evaluateDemandInsightRule(rows(), { ...demandOpts, minClosedDays: 1 }).status).toBe("invalid_input");
    for (const input of [[...rows(), rows()[0]], rows().map(r => ({ ...r, source: "forecast" as const })), [{ ...rows()[0], source: "actual" as const }, ...rows().slice(1)], [{ ...rows()[0], qtySold: -1 }]]) {
      expect(evaluateDemandInsightRule(input, demandOpts).status).toBe("invalid_input");
    }
  });

  it("stores once, invalidates to STALE, creates one fresh revision and survives restart", () => {
    const store = createMemoryStore();
    const trusted = createTrustedScope({ ...scope, runId: "demand-rule-test" });
    const ref = { entityType: "workspace" as const, id: WS, sourceKind: "synthetic" as const };
    const calc = (input: DailySaleRow[]) => {
      const result = evaluateDemandInsightRule(input, demandOpts);
      if (result.status === "invalid_input") throw new Error("invalid test demand");
      return demandInsightInput(result, { subjectRef: ref, sourceRefs: [{ ...ref, entityType: "sales_history" }], asOf: "2026-11-29T00:00:00Z" });
    };
    const initial = calc(rows());
    expect(store.upsertInsight(trusted, initial)).toMatchObject({ status: "ok", data: { insight: { revision: 1, status: "CURRENT" } } });
    expect(store.upsertInsight(trusted, initial).data?.idempotentReplay).toBe(true);
    const correction = { correctionRef: { ...ref, entityType: "pos_correction" as const, id: "void1" }, kind: "WEEKDAY_WEEKEND_DEMAND" as const, subjectRef: ref,
      period: { start: "2026-11-01", endExclusive: "2026-11-29" } };
    expect(store.invalidateInsights(trusted, correction).data?.invalidated).toHaveLength(1);
    expect(store.listRelevantInsights(scope, { includeHistorical: true }).data?.[0].status).toBe("STALE");
    expect(store.upsertInsight(trusted, initial).status).toBe("stale");
    const corrected = calc(rows().map((r, i) => i === 0 ? { ...r, qtySold: 0 } : r));
    expect(store.upsertInsight(trusted, corrected)).toMatchObject({ status: "ok", data: { insight: { revision: 2, status: "CURRENT" } } });
    expect(store.upsertInsight(trusted, corrected).data?.idempotentReplay).toBe(true);
    expect(store.invalidateInsights(trusted, correction).data?.idempotentReplay).toBe(true);
    expect(createMemoryStore(store.serialize()).listRelevantInsights(scope).data?.[0]).toMatchObject({ revision: 2, status: "CURRENT" });
  });
});

describe("AT-16/18 anti-double-count realization", () => {
  it("reconciles a manual total that includes POS and excludes voids with exact Senja financials", () => {
    expect(reconcilePromoRealization(realization)).toMatchObject({ status: "ok", data: { actualUnitsSold: 40, actualRevenueIdr: 880000, actualCogsIdr: 500000, actualGrossProfitIdr: 380000,
      revenueVarianceIdr: -220000, achievementPct: 80, source: "MANUAL", posUnits: 30, isEstimatedCogs: true,
      sourceBreakdown: { posUnits: 30, posCogsIdr: 375000, manualAdditionalUnits: 10, manualAdditionalCogsIdr: 125000, voidedUnitsExcluded: 5 },
      resolvedSourceKind: "MANUAL", isSynthetic: true } });
  });

  it("uses the recorded Rp19.700 HPP for the ten POS units inside a manual total of twelve", () => {
    const posSales = [{ saleId: "sale-promo", unitsSold: 10, unitHppIdr: 19700, status: "COMMITTED" as const }];
    expect(reconcilePromoRealization({ ...realization, posSales, manualTotalUnits: 12, expectedCommittedSaleIds: ["sale-promo"] })).toMatchObject({
      status: "ok", data: {
        actualUnitsSold: 12, actualCogsIdr: 222000, actualRevenueIdr: 264000, actualGrossProfitIdr: 42000,
        source: "MANUAL", posUnits: 10, isEstimatedCogs: true, resolvedSourceKind: "MANUAL",
        sourceBreakdown: { posUnits: 10, posCogsIdr: 197000, manualAdditionalUnits: 2, manualAdditionalCogsIdr: 25000, voidedUnitsExcluded: 0 },
      },
    });
  });

  it("uses each committed POS sale's HPP with no estimate, and accepts reviewed sale IDs in either order", () => {
    const posSales = [
      { saleId: "sale-b", unitsSold: 3, unitHppIdr: 19700, status: "COMMITTED" as const },
      { saleId: "sale-a", unitsSold: 7, unitHppIdr: 17000, status: "COMMITTED" as const },
      realization.posSales[1],
    ];
    expect(reconcilePromoRealization({
      ...realization, source: "POS", posSales, manualTotalUnits: undefined, expectedCommittedSaleIds: ["sale-a", "sale-b"],
    })).toMatchObject({
      status: "ok", data: {
        actualUnitsSold: 10, actualCogsIdr: 178100, actualRevenueIdr: 220000, actualGrossProfitIdr: 41900,
        source: "POS", posUnits: 10, isEstimatedCogs: false, resolvedSourceKind: "POS",
        sourceBreakdown: { posUnits: 10, posCogsIdr: 178100, manualAdditionalUnits: 0, manualAdditionalCogsIdr: 0, voidedUnitsExcluded: 5 },
      },
    });
  });

  it("requires a manual total only for the manual source and supports zero observed sales", () => {
    const invalid = { status: "invalid_input", issues: [{ code: "INVALID_INPUT" }] };
    expect(reconcilePromoRealization({ ...realization, source: "POS" })).toEqual(invalid);
    expect(reconcilePromoRealization({ ...realization, manualTotalUnits: undefined })).toEqual(invalid);
    expect(reconcilePromoRealization({ ...realization, posSales: [], manualTotalUnits: 0 })).toMatchObject({
      status: "ok", data: { actualRevenueIdr: 0, achievementPct: 0, resolvedSourceKind: "MANUAL", isEstimatedCogs: false },
    });
  });

  it("rejects totals below recorded POS, duplicate sales and duplicate reviewed IDs", () => {
    expect(reconcilePromoRealization({ ...realization, manualTotalUnits: 29 })).toMatchObject({
      status: "invalid_input", issues: [{ code: "BELOW_POS_SALES" }],
    });
    expect(reconcilePromoRealization({ ...realization, posSales: [realization.posSales[0], realization.posSales[0]] })).toMatchObject({
      status: "invalid_input", issues: [{ code: "DUPLICATE_POS_SALE_ID" }],
    });
    expect(reconcilePromoRealization({ ...realization, expectedCommittedSaleIds: ["sale1", "sale1"] })).toMatchObject({
      status: "invalid_input", issues: [{ code: "INVALID_INPUT" }],
    });
  });

  it.each(["POS", "MANUAL"] as const)("rejects changed POS sale IDs even with the same unit count in %s mode", source => {
    const original = { ...realization.posSales[0], status: "VOIDED" as const };
    const replacement = { ...realization.posSales[0], saleId: "sale2", unitHppIdr: 19700 };
    const input = { ...realization, source, manualTotalUnits: source === "MANUAL" ? 30 : undefined,
      posSales: [original, replacement], expectedCommittedSaleIds: [original.saleId] };
    expect(reconcilePromoRealization(input)).toEqual({ status: "conflict", issues: [{ code: "SALES_CHANGED" }] });
  });

  it("rejects negative or noninteger quantities and amounts", () => {
    expect(reconcilePromoRealization({ ...realization, targetQty: 0 }).status).toBe("invalid_input");
    expect(reconcilePromoRealization({ ...realization, manualTotalUnits: -1 }).status).toBe("invalid_input");
    expect(reconcilePromoRealization({ ...realization, priceIdr: 1.5 }).status).toBe("invalid_input");
  });

  it("rejects totals above Rp2 billion and unsafe unit counts or HPP products", () => {
    const sale = realization.posSales[0];
    const largeCogs = { ...sale, unitsSold: 1, unitHppIdr: Number.MAX_SAFE_INTEGER };
    for (const input of [
      { ...realization, targetQty: 100000 },
      { ...realization, manualTotalUnits: 100000 },
      { ...realization, posSales: [{ ...sale, unitHppIdr: 100000000 }] },
      { ...realization, posSales: [{ ...sale, unitHppIdr: Number.MAX_SAFE_INTEGER }] },
      { ...realization, posSales: [largeCogs, { ...largeCogs, saleId: "sale2" }] },
      { ...realization, posSales: [
        { ...realization.posSales[1], unitsSold: Number.MAX_SAFE_INTEGER },
        { ...realization.posSales[1], saleId: "void2", unitsSold: 1 },
      ] },
    ]) {
      expect(reconcilePromoRealization(input)).toEqual({ status: "invalid_input", issues: [{ code: "UNSAFE_TOTAL" }] });
    }
  });
});

describe("AT-24 prior outcome and forecast eligibility", () => {
  it("filters prior outcomes by scope and offer, preserves source and requires fresh facts after cost change", () => {
    const store = createMemoryStore();
    const trusted = createTrustedScope({ ...scope, runId: "outcome-rule-test" });
    recordPromoOutcome(store, trusted, { offerId: "americano-r", planId: "pagi-plan", planVersion: 1, targetQty: 40, actualUnitsSold: 30, priceIdr: 18000, hppIdr: 4630,
      asOf: "2026-12-21T00:00:00Z", sourceKind: "synthetic", sourceRefs: [{ entityType: "plan", id: "pagi-plan", sourceKind: "synthetic" }] });
    const outcome = store.listPromoOutcomes(scope).data![0];
    expect(outcome).toBeDefined();
    const input = { scope, offerId: "americano-r", currentHppIdr: 5000, currentMarginThresholdPct: 35,
      outcomes: [outcome, { ...outcome, workspaceId: "foreign" }, { ...outcome, outletId: "foreign" }, { ...outcome, offerId: "other" }] };
    expect(evaluatePriorOutcomeEligibility(input)).toMatchObject({ status: "ok", data: [{ sourceKind: "synthetic", costChanged: true, advisoryOnly: true, requiresFreshFactsValidation: true }] });
    expect(requireOk(evaluatePriorOutcomeEligibility(input)).data).toHaveLength(1);
    expect(requireOk(evaluatePriorOutcomeEligibility({ ...input, currentHppIdr: 4630 })).data?.[0].costChanged).toBe(false);
    expect(requireOk(evaluatePriorOutcomeEligibility({ ...input, currentHppIdr: null })).data?.[0].costChanged).toBe(false);
    for (const agentRole of ["STAFF", "CREATIVE"] as const) expect(evaluatePriorOutcomeEligibility({ ...input, scope: { ...scope, agentRole } }).status).toBe("forbidden");
    expect(evaluatePriorOutcomeEligibility({ ...input, scope: { ...scope, actorRole: "STAFF" } }).status).toBe("forbidden");
    for (const agentRole of ["HQ", "FINANCE", "OPS"] as const) expect(evaluatePriorOutcomeEligibility({ ...input, scope: { ...scope, agentRole } }).status).toBe("ok");
  });

  it("keeps eligible synthetic forecasts advisory and accepts exact coverage/lag boundaries", () => {
    expect(evaluateForecastEligibility({ scope, artifact: forecast(), asOfDate: "2026-12-23" })).toEqual({ status: "ok", eligible: true, artifactSourceKind: "forecast", historyInputSourceKind: "synthetic", advisoryOnly: true, canMutateTransactions: false, requiresOwnerApprovalForPo: true, issues: [] });
    expect(evaluateForecastEligibility({ scope, artifact: { ...forecast(), inputSourceKind: "actual", coverage: { observedDays: 16, expectedDays: 20, missingDays: 4, ratio: 0.8 } }, asOfDate: "2026-12-20" }).eligible).toBe(true);
  });

  it.each([
    ["FORECAST_LOW_COVERAGE", { observedDays: 14, expectedDays: 20, missingDays: 6, ratio: 0.7 }],
    ["FORECAST_LOW_OBSERVATIONS", { observedDays: 13, expectedDays: 13, missingDays: 0, ratio: 1 }],
  ] as const)("blocks %s", (code, coverage) => {
    expect(evaluateForecastEligibility({ scope, artifact: { ...forecast(), coverage }, asOfDate: "2026-12-20" }).issues).toContainEqual({ code });
  });

  it.each([["2026-12-24", "FORECAST_STALE_CUTOFF"], ["2026-12-19", "FORECAST_CUTOFF_IN_FUTURE"]])("blocks cutoff mismatch at %s", (asOfDate, code) => {
    expect(evaluateForecastEligibility({ scope, artifact: forecast(), asOfDate }).issues).toContainEqual({ code });
  });

  it.each(["UNAVAILABLE", "INSUFFICIENT_DATA"] as const)("blocks %s artifacts and empty predictions", status => {
    const result = evaluateForecastEligibility({ scope, artifact: { ...forecast(), status, predictions: [] }, asOfDate: "2026-12-20" });
    expect(result.eligible).toBe(false);
    expect(result.issues).toContainEqual({ code: `FORECAST_${status}` });
    expect(result.issues).toContainEqual({ code: "FORECAST_NO_PREDICTIONS" });
  });

  it("accepts exact observation thresholds and explicit stricter forecast policy", () => {
    const artifact = { ...forecast(), coverage: { observedDays: 14, expectedDays: 14, missingDays: 0, ratio: 1 } };
    expect(evaluateForecastEligibility({ scope, artifact, asOfDate: "2026-12-20" }).eligible).toBe(true);
    expect(evaluateForecastEligibility({ scope, artifact, asOfDate: "2026-12-20", minObservedDays: 15 }).issues).toContainEqual({ code: "FORECAST_LOW_OBSERVATIONS" });
    expect(evaluateForecastEligibility({ scope, artifact, asOfDate: "2026-12-21", maxCutoffLagDays: 0 }).issues).toContainEqual({ code: "FORECAST_STALE_CUTOFF" });
  });

  it("fails closed on malformed artifacts and invalid thresholds/dates", () => {
    expect(evaluateForecastEligibility({ scope, artifact: { ...forecast(), predictions: [] }, asOfDate: "2026-12-20" }).eligible).toBe(false);
    expect(evaluateForecastEligibility({ scope, artifact: forecast(), asOfDate: "bad" }).issues).toContainEqual({ code: "INVALID_INPUT" });
    expect(evaluateForecastEligibility({ scope, artifact: forecast(), asOfDate: "2026-12-20", minCoverageRatio: 2 }).eligible).toBe(false);
  });
});


describe("Phase 2 tester regressions: corrupt episodes, staff keys and forecast scope", () => {
  it.each([300, null])("rejects corrupt episode state before evaluating stock %s", available => {
    for (const existingEpisodes of [
      [opened, { ...opened, episodeId: "ep2" }],
      [{ ...opened, status: "CLOSED" as const }, { ...opened, status: "CLOSED" as const }],
      [opened, { ...opened, status: "CLOSED" as const }],
    ]) {
      expect(evaluateStockTrigger({ ...stockInput, available, existingEpisodes })).toEqual({ status: "invalid_input", issues: [{ code: "CORRUPT_EPISODE_STATE" }] });
    }
  });

  it("rejects owner revenue, budget, supplier, policy and procurement keys regardless of case", () => {
    const keys = ["actualRevenueIdr", "targetRevenueIdr", "revenueIdr", "revenueVarianceIdr", "grossProfitIdr", "totalIdr", "planTotalIdr", "requestedTotalIdr",
      "budget", "budgetIdr", "planBudgetIdr", "supplierId", "supplierName", "quoteId", "moqPacks", "poDrafts", "drafts", "purchaseOrders", "poNumber", "tradeOffs", "policy", "minPriceIdr", "guardrailReason", "UNITCOSTIDR", "HPPIDR", "GrossProfitReport"];
    for (const key of keys.flatMap(key => [key, key.toUpperCase()])) {
      expect(assertStaffSafePayload({ data: [{ [key]: "sensitive" }] })).toEqual({ safe: false, leakedPaths: [`data[0].${key}`] });
    }
  });

  it("accepts actual public promotions, inventory, recipe and own-task projections", () => {
    const fx = createKedaiKopiPagiFixture();
    const store = createPromoArtifactStore();
    const now = () => new Date("2026-12-24T03:00:00Z");
    const toolScope = { ...scope, agentRole: "CREATIVE" as const };
    expect(generatePromoPoster(store, fx, toolScope, { offerId: "americano-r", planId: "pagi-public", planVersion: 1, priceIdr: 18000,
      promoPeriod: { start: "2026-12-24", end: "2026-12-25" } }, { now }).status).toBe("ok");
    const ops = createStaffOperationalTools(store, fx, { ...scope, agentRole: "OPS" }, { now });
    expect(ops.assignStaffTask({ taskId: "task-public", assigneeId: "staff-ani", title: "Periksa stok biji kopi", itemId: "beans" }).status).toBe("ok");
    const staffScope = { ...scope, actorRole: "STAFF" as const, agentRole: "STAFF" as const, actorId: "staff-ani" };
    const staff = createStaffOperationalTools(store, fx, staffScope, { now });
    const ctx = createFixtureContext(fx, { ...staffScope, agent: "STAFF" });
    const promotions = staff.getActivePromotions();
    expect(promotions.data).toMatchObject([{ priceIdr: 18000, offerId: "americano-r" }]);
    expect(staff.getMyTasks().data).toHaveLength(1);
    for (const payload of [promotions, staff.getMyTasks(), ctx.getInventoryStatus("beans"), ctx.getRelatedContext("americano-r"), ctx.getOutletContext()]) {
      expect(assertStaffSafePayload(payload)).toEqual({ safe: true });
    }
  });

  it.each([
    { ...scope, actorRole: "STAFF" as const, agentRole: "STAFF" as const },
    { ...scope, actorRole: "STAFF" as const },
    { ...scope, agentRole: "CREATIVE" as const },
    { ...scope, workspaceId: "foreign" },
    { ...scope, outletId: "foreign" },
    { ...scope, workspaceId: " " },
    { ...scope, outletId: "" },
  ])("rejects unauthorized forecast scope %j without exposing provenance", deniedScope => {
    expect(evaluateForecastEligibility({ scope: deniedScope, artifact: forecast(), asOfDate: "invalid" })).toMatchObject({ status: "forbidden", historyInputSourceKind: null });
    expect(evaluateForecastEligibility({ scope: deniedScope, artifact: forecast(), asOfDate: "2026-12-20" })).toEqual({
      status: "forbidden", eligible: false, artifactSourceKind: "forecast", historyInputSourceKind: null,
      advisoryOnly: true, canMutateTransactions: false, requiresOwnerApprovalForPo: true, issues: [{ code: "FORBIDDEN_FORECAST_SCOPE" }],
    });
  });

  it.each(["HQ", "FINANCE", "OPS"] as const)("accepts matching owner %s forecast scope and exposes blocked status for insufficient evidence", agentRole => {
    const allowedScope = { ...scope, agentRole };
    expect(evaluateForecastEligibility({ scope: allowedScope, artifact: forecast(), asOfDate: "2026-12-20" })).toMatchObject({ status: "ok", eligible: true });
    expect(evaluateForecastEligibility({ scope: allowedScope, artifact: forecast(), asOfDate: "2026-12-24" })).toMatchObject({ status: "blocked", eligible: false });
  });
});


describe("Sprint 2 audit: canonical BOM unit families", () => {
  it.each([
    [2, "kg", "g", 2000], [0.3, "L", "ml", 300],
    [3, "cup", "pcs", 3], [4, "pack", "pcs", 4], [5, "box", "pcs", 5],
    [7, "g", "g", 7], [8, "ml", "ml", 8], [9, "pcs", "pcs", 9],
  ] as const)("normalizes %s %s into %s", (qty, inputUnit, baseUnit, expected) => {
    expect(normalizeQty(qty, inputUnit, baseUnit)).toEqual({ ok: true, qty: expected, baseUnit });
    const fx = createKedaiKopiPagiFixture();
    const item = { ...fx.workspace.items[0], baseUnit, unitCostIdr: 2 };
    const offer = { ...fx.workspace.offers[0], components: [{ itemId: item.id, qty, unit: inputUnit }] };
    expect(calculateOfferHpp(offer, [item])).toMatchObject({ ok: true, hppIdr: expected * 2, lines: [{ qty: expected, baseUnit }] });
  });

  it.each([["g", "ml"], ["ml", "pcs"], ["pcs", "g"]] as const)("rejects %s to %s in normalization and HPP without an explicit rule", (from, to) => {
    expect(normalizeQty(2, from, to)).toEqual({ ok: false, reason: "INCOMPATIBLE_UNIT" });
    const fx = createKedaiKopiPagiFixture();
    const item = { ...fx.workspace.items[0], baseUnit: to };
    const offer = { ...fx.workspace.offers[0], components: [{ itemId: item.id, qty: 2, unit: from }] };
    expect(calculateOfferHpp(offer, [item])).toMatchObject({ ok: false, issues: [{ itemId: item.id, reason: "INCOMPATIBLE_UNIT" }], lines: [] });
    const explicit: UnitConversion[] = [{ from, to, factor: 3 }];
    expect(normalizeQty(2, from, to, explicit)).toEqual({ ok: true, qty: 6, baseUnit: to });
    expect(normalizeQty(2, from, to, [{ from, to: from, factor: 3 }])).toEqual({ ok: false, reason: "INCOMPATIBLE_UNIT" });
  });
});

describe("Sprint 2 audit: supplier validity, deterministic ranking and perishable pack excess", () => {
  const procurement = { sourceRef: { kind: "PROMO_PLAN" as const, planId: "audit-pagi", planVersion: 1 }, offerId: "americano-r", priceIdr: 18000, targetQty: 40, idempotencyKey: "audit-pagi-po" };
  const opsScope = { ...scope, agentRole: "OPS" as const };
  const now = () => new Date("2026-12-24T03:00:00Z");

  it.each([
    [{ isActive: false }, "ok"], [{ pricePerPackIdr: 0 }, "ok"], [{ pricePerPackIdr: -1 }, "invalid_input"],
    [{ packSize: 0 }, "invalid_input"], [{ packSize: -1 }, "invalid_input"], [{ itemId: "water" }, "ok"],
  ] as const)("excludes invalid quote %j in ranking and rejects or ignores it at the fixture boundary", (override, status) => {
    const fx = createKedaiKopiPagiFixture();
    const valid = fx.workspace.quotes[0];
    const bad = { ...valid, id: "invalid-quote", supplierId: "bad", pricePerPackIdr: 1, ...override };
    fx.workspace.quotes = [bad, valid];
    expect(rankQuotes(fx.workspace.items[0], 420, fx.workspace.quotes).map(q => q.quoteId)).toEqual(["q-beans"]);
    const store = createPromoArtifactStore();
    const result = prepareProcurementDraft(store, fx, opsScope, procurement, { now });
    expect(result.status).toBe(status);
    if (status === "ok") expect(result.data?.draft?.items).toEqual([expect.objectContaining({ quoteId: "q-beans", totalIdr: 160000 })]);
    else expect(store.state.poDrafts).toHaveLength(0); // strict fixture schema rejects negative price / nonpositive pack size
  });

  it.each(["totalIdr", "moqPacks", "leadTimeDays"] as const)("resolves supplier ordering by %s before later tie-breakers", criterion => {
    const fx = createKedaiKopiPagiFixture();
    const base = fx.workspace.quotes[0];
    const preferred = criterion === "totalIdr" ? { ...base, pricePerPackIdr: 50000, moqPacks: 3, leadTimeDays: 9 }
      : criterion === "moqPacks" ? { ...base, moqPacks: 1, leadTimeDays: 9 } : { ...base, moqPacks: 1, leadTimeDays: 1 };
    const other = criterion === "totalIdr" ? { ...base, pricePerPackIdr: 160000, moqPacks: 1, leadTimeDays: 1 }
      : criterion === "moqPacks" ? { ...base, pricePerPackIdr: 80000, moqPacks: 2, leadTimeDays: 1 } : { ...base, moqPacks: 1, leadTimeDays: 3 };
    const winner = { ...preferred, id: "winner", supplierId: "winner-supplier" };
    const loser = { ...other, id: "loser", supplierId: "loser-supplier" };
    for (const quotes of [[loser, winner], [winner, loser]]) {
      fx.workspace.quotes = quotes;
      expect(rankQuotes(fx.workspace.items[0], 420, quotes).map(q => q.quoteId)).toEqual(["winner", "loser"]);
      expect(prepareProcurementDraft(createPromoArtifactStore(), fx, opsScope, procurement, { now }).data?.draft?.items[0].quoteId).toBe("winner");
    }
  });

  it.each([
    [420, 1, true, 1, 1000, 580, true],
    [1000, 1, true, 1, 1000, 0, false],
    [1001, 1, true, 2, 2000, 999, true],
    [420, 2, true, 2, 2000, 1580, true],
    [420, 1, false, 1, 1000, 580, false],
  ] as const)("handles shortage %s / MOQ %s / perishable %s", (shortage, moqPacks, isPerishable, packs, buyQty, excess, warning) => {
    const fx = createKedaiKopiPagiFixture();
    fx.workspace.items[0].stock = 0;
    fx.workspace.items[0].isPerishable = isPerishable;
    fx.workspace.quotes[0].moqPacks = moqPacks;
    fx.workspace.policy.spendingLimitIdr = 1000000;
    const ranked = rankQuotes(fx.workspace.items[0], shortage, fx.workspace.quotes);
    expect(ranked[0]).toMatchObject({ packs, buyQty, excess, totalIdr: packs * 160000 });
    const result = prepareProcurementDraft(createPromoArtifactStore(), fx, opsScope, {
      sourceRef: { kind: "STOCK_EPISODE", episodeId: "audit-beans" }, lines: [{ itemId: "beans", requiredQty: shortage }], idempotencyKey: "audit-rounding-po",
    }, { now });
    expect(result).toMatchObject({ status: "ok", data: { draft: { items: [{ itemId: "beans", packs, buyQty, excess, isPerishable, perishableWarning: warning }] } } });
  });
});
