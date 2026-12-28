// Local end-to-end integration: real entrypoints (chat handlers, job runner, report/delivery, forecast) wired together
// with mock language models, serializable stores and a simulated process restart. Synthetic fixtures only.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { approveDraft, executePlan, presetKedaiKopiSenja } from "../workspace-model";
import { createChatHandlers, createChatStore, type ActorAuth, type ChatEvent, type ChatStore } from "./chat-service";
import { createForecastRunner, createTimesFmSubprocessRunner, type ForecastArtifact, type ForecastRequest } from "./forecast";
import { createFakeJobStore, createJobRunner, type EnqueueInput, type JobResult } from "./jobs";
import { createMemoryStore, type MemoryStore } from "./memory";
import type { AgentRole, ResolvedAgentModel } from "./models";
import { createPromoArtifactStore, generatePromoPoster, prepareProcurementDraft, type PromoArtifactStore } from "./promo-tools";
import { createReportDeliveryService, createReportStore } from "./reports";

const WS = "ws-kopi-senja";
const senja = () => ({ synthetic: true as const, workspace: presetKedaiKopiSenja(0) });
const owner: ActorAuth = { actorId: "owner-1", workspaceId: WS, outletId: WS, role: "OWNER" };
const staff: ActorAuth = { ...owner, actorId: "staff-1", role: "STAFF" };
const ownerScope = (agentRole: AgentRole) => ({ workspaceId: WS, outletId: WS, actorRole: "OWNER" as const, agentRole });
const LEAK = /hppIdr|unitCostIdr|marginPct|priceIdr|supplier|totalIdr|policy|cogs|profit|FreshDairy|KopiSupply/i;
/** Active promotions keep their public selling price for staff (AT-21); owner-private fields stay out. */
const PROMO_LEAK = /hppIdr|unitCost|margin|supplier|quote|totalIdr|policy|cogs|profit|draft|FreshDairy|KopiSupply/i;
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };

// --- mock models -------------------------------------------------------------

type ToolPlan = Partial<Record<AgentRole, [tool: string, input: unknown]>>;
/** Each role answers with the tool call its plan names at call time; every prompt is captured for prior-context checks. */
function toolResolver(plan: () => ToolPlan, prompts: Partial<Record<AgentRole, string[]>> = {}) {
  return (role: AgentRole): ResolvedAgentModel => {
    const provider = `mock-${role.toLowerCase()}`;
    const model = new MockLanguageModelV4({ provider, modelId: `${provider}-model`, doGenerate: async options => {
      (prompts[role] ??= []).push(JSON.stringify(options.prompt));
      const call = plan()[role];
      if (!call) throw new Error(`unexpected ${role} call`);
      return { content: [{ type: "tool-call", toolCallId: `${role}-1`, toolName: call[0], input: JSON.stringify(call[1]) }],
        finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] };
    } });
    return { role, provider, modelId: `${provider}-model`, quotaDomain: provider, model };
  };
}
/** Text-summary model for jobs; a numeric behavior throws that HTTP status for every selection. */
function textResolver(behavior: "ok" | number, calls: AgentRole[] = []) {
  return (role: AgentRole, selection: "primary" | "fallback" = "primary"): ResolvedAgentModel => {
    const provider = `mock-${role.toLowerCase()}-${selection}`;
    const model = new MockLanguageModelV4({ provider, modelId: `${provider}-model`, doGenerate: async () => {
      calls.push(role);
      if (behavior !== "ok") throw new APICallError({ message: "provider error", url: "https://example.invalid", requestBodyValues: {}, statusCode: behavior });
      return { content: [{ type: "text", text: `Ringkasan ${role} dari angka deterministik.` }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] };
    } });
    return { role, provider, modelId: `${provider}-model`, quotaDomain: provider, model };
  };
}

// --- HTTP helpers ------------------------------------------------------------

function handlersFor(opts: { readFixture: () => unknown; resolve: ReturnType<typeof toolResolver>; chatStore: ChatStore; memoryStore: MemoryStore; artifactStore: PromoArtifactStore; now: () => Date }) {
  return createChatHandlers({
    resolveActor: request => JSON.parse(request.headers.get("x-test-actor") ?? "null"),
    readFixture: opts.readFixture, modelResolver: opts.resolve, chatStore: opts.chatStore,
    memoryStore: opts.memoryStore, artifactStore: opts.artifactStore, clock: opts.now,
  });
}
type Handlers = ReturnType<typeof handlersFor>;
const headers = (actor: ActorAuth) => ({ host: "app.test", "content-type": "application/json", "x-test-actor": JSON.stringify(actor) });
const post = (h: Handlers, actor: ActorAuth, body: unknown) =>
  h.postChat(new Request("http://app.test/api/chat", { method: "POST", headers: headers(actor), body: JSON.stringify(body) }));
const get = (actor: ActorAuth) => new Request("http://app.test/api/chat", { headers: headers(actor) });

async function sse(response: Response): Promise<ChatEvent[]> {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
  return (await response.text()).split("\n\n").filter(Boolean).map(chunk => JSON.parse(chunk.split("\n")[1].slice("data: ".length)) as ChatEvent);
}
type CardEvent = Extract<ChatEvent, { type: "card.upsert" }>;
const cards = (events: ChatEvent[]) => events.filter((e): e is CardEvent => e.type === "card.upsert");
const card = (events: ChatEvent[], kind: string) => cards(events).find(c => c.kind === kind)!.typedPayload;
const toolCard = (events: ChatEvent[]) => cards(events).find(c => c.kind === "tool_result")!.typedPayload as { tool: string; status: string; data: Record<string, unknown> };
const finished = (events: ChatEvent[]) => events.at(-1) as Extract<ChatEvent, { type: "run.finished" }>;
const conversationOf = (events: ChatEvent[]) => (events[0] as Extract<ChatEvent, { type: "run.started" }>).conversationId;

// -----------------------------------------------------------------------------

describe("E2E 1: chat promo → PO draft → poster → approval guard → evaluation → restart → closed loop", () => {
  it("AT-03/04/06/08/09/10/14/16/22/24 through /api/chat, engine approval and a full store restart", async () => {
    const NOW = new Date("2026-12-22T03:00:00.000Z");
    const now = () => NOW;
    let fixture: unknown = senja();
    let price = 18000;
    let plan: ToolPlan = {};
    const promoPlan = (): ToolPlan => {
      const input = { offerId: "paket-wisuda", targetQty: 50, priceIdr: price };
      return { HQ: ["delegate_finance", input], FINANCE: ["evaluate_margin", input], OPS: ["check_stock", input] };
    };
    const prompts: Partial<Record<AgentRole, string[]>> = {};
    const resolve = toolResolver(() => plan, prompts);
    let chatStore = createChatStore();
    let memoryStore = createMemoryStore();
    let artifactStore = createPromoArtifactStore();
    let h = handlersFor({ readFixture: () => fixture, resolve, chatStore, memoryStore, artifactStore, now });

    // AT-03: below-margin price stops at SELECT_PRICE; nothing is drafted or rendered yet.
    plan = promoPlan();
    const first = await sse(await post(h, owner, { message: "Siapkan promo wisuda untuk 50 paket dengan harga Rp18.000.", clientMessageId: "e1-start" }));
    expect(first[0]).toMatchObject({ type: "run.started", status: "RUNNING", seq: 0 });
    expect(finished(first)).toMatchObject({ type: "run.finished", status: "AWAITING_INPUT" });
    const pending = (first.find(e => e.type === "run.updated") as Extract<ChatEvent, { type: "run.updated" }>).pendingAction!;
    expect(pending).toMatchObject({ type: "SELECT_PRICE", version: 1 });
    expect(pending.options).toContain(22000);
    expect(artifactStore.state).toMatchObject({ poDrafts: [], posters: [] });
    const conversationId = conversationOf(first);

    // AT-04/14: owner picks Rp22.000 → Ops PO draft (unapproved) and a PNG poster with no cost/supplier data.
    price = 22000;
    plan = promoPlan();
    const second = await sse(await post(h, owner, { conversationId, clientMessageId: "e1-select",
      action: { type: "SELECT_PRICE", planId: pending.planId, version: pending.version, priceIdr: 22000 } }));
    expect(finished(second).status).toBe("COMPLETED");
    const poCard = card(second, "PO_DRAFT");
    expect(poCard).toMatchObject({ totalIdr: 240000, poApproved: false, draftStatus: "PENDING_OWNER_APPROVAL", sourceRef: { kind: "PROMO_PLAN", planId: pending.planId, planVersion: 2 } });
    const { pngBase64, ...posterMeta } = card(second, "PROMO_POSTER");
    expect(posterMeta).toMatchObject({ mimeType: "image/png", status: "ACTIVE", priceIdr: 22000, planVersion: 2 });
    expect([...Buffer.from(pngBase64 as string, "base64").subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(JSON.stringify(posterMeta)).not.toMatch(/hpp|cost|margin|supplier|cogs|profit|FreshDairy|12\.?500/i);
    expect(JSON.stringify(second)).not.toMatch(/poNumber|"APPROVED"/);
    expect(artifactStore.state.poDrafts).toHaveLength(1);

    // Reload via GET /api/chat/runs/[id] and GET /api/chat/conversations/[id]/messages.
    const run = (await (await h.getRun(get(owner), second[0].runId)).json()).data;
    expect(run).toMatchObject({ status: "COMPLETED", pendingAction: null, events: second });
    const thread = (await (await h.getConversationMessages(get(owner), conversationId)).json()).data;
    expect(thread.messages.map((m: { status: string }) => m.status)).toEqual(["COMPLETED", "AWAITING_INPUT", "COMPLETED", "COMPLETED"]);
    expect(thread.messages[3].cards.map((c: { kind: string }) => c.kind)).toEqual(["pricing", "stock", "PO_DRAFT", "PROMO_POSTER"]);
    expect((await h.getRun(get(staff), second[0].runId)).status).toBe(404);

    // AT-14: a revised price for the same plan outdates the Rp22.000 poster in one step.
    plan = { CREATIVE: ["generate_promo_poster", { planId: pending.planId, planVersion: 2, offerId: "paket-wisuda", priceIdr: 23000, promoPeriod: { start: "2026-12-23", end: "2026-12-29" } }] };
    const revised = toolCard(await sse(await post(h, owner, { message: "Revisi poster ke Rp23.000", target: { mode: "PERSONAL", agents: ["CREATIVE"] }, clientMessageId: "e1-poster-v2" })));
    expect(revised).toMatchObject({ tool: "generate_promo_poster", status: "ok", data: { outdatedPosterIds: [posterMeta.posterId] } });
    expect(artifactStore.state.posters.map(p => [p.priceIdr, p.status])).toEqual([[22000, "OUTDATED"], [23000, "ACTIVE"]]);

    // AT-06/08/09/10: the persisted AI draft is only a proposal. Approval runs through the canonical engine guard,
    // whose draft must reconcile line-for-line with the persisted PO_DRAFT before anything is approved.
    const aiDraft = artifactStore.state.poDrafts[0];
    const at = NOW.getTime();
    const planned = executePlan(senja().workspace, { offerId: "paket-wisuda", targetQty: 50, priceIdr: 22000 }, { role: "OWNER", now: at }).ws;
    const engineDraft = planned.drafts.at(-1)!;
    expect(engineDraft.totalIdr).toBe(aiDraft.totalIdr);
    expect(engineDraft.items.map(i => [i.itemId, i.quoteId, i.packs, i.totalIdr])).toEqual(aiDraft.items.map(i => [i.itemId, i.quoteId, i.packs, i.totalIdr]));
    const byStaff = approveDraft(planned, engineDraft.id, { role: "STAFF", idempotencyKey: "approve-1", now: at });
    expect(byStaff.result.status).toBe(403);
    expect(byStaff.ws.purchaseOrders).toHaveLength(0);
    const approved = approveDraft(byStaff.ws, engineDraft.id, { role: "OWNER", idempotencyKey: "approve-1", now: at });
    const doubleClick = approveDraft(approved.ws, engineDraft.id, { role: "OWNER", idempotencyKey: "approve-1", now: at + 50 });
    expect(approved.result).toMatchObject({ status: 201, poNumber: "PO-20261222-0001" });
    expect(doubleClick.result).toMatchObject({ ok: true, poNumber: "PO-20261222-0001" });
    expect(doubleClick.ws.purchaseOrders).toEqual([expect.objectContaining({ draftId: engineDraft.id, totalIdr: 240000, approvedBy: "OWNER" })]);
    expect(doubleClick.ws.audit.filter(a => a.action === "PO_APPROVED")).toHaveLength(1);
    expect(doubleClick.ws.items.find(i => i.id === "oat")!.stock).toBe(5000);
    const stalePlan = executePlan(senja().workspace, { offerId: "paket-wisuda", targetQty: 50, priceIdr: 22000 }, { role: "OWNER", now: at }).ws;
    const expired = approveDraft(stalePlan, stalePlan.drafts.at(-1)!.id, { role: "OWNER", idempotencyKey: "approve-late", now: at + 25 * 3_600_000 });
    expect(expired.result.status).toBe(409);
    expect(expired.ws.purchaseOrders).toHaveLength(0);
    // The persisted AI draft itself also refuses to replay once its 24 h window has passed, and is never flipped to approved.
    const lateReplay = prepareProcurementDraft(artifactStore, fixture, ownerScope("OPS"), { sourceRef: aiDraft.sourceRef as never,
      offerId: "paket-wisuda", priceIdr: 22000, targetQty: 50, idempotencyKey: aiDraft.idempotencyKey }, { now: () => new Date(at + 25 * 3_600_000) });
    expect(lateReplay).toMatchObject({ status: "stale", issues: [{ code: "DRAFT_EXPIRED" }] });
    expect(artifactStore.state.poDrafts[0]).toMatchObject({ poApproved: false, status: "STALE" });

    // AT-16: Finance evaluates 40 realized units and records PROMO_OUTCOME through the trusted run scope.
    plan = { FINANCE: ["get_campaign_evaluation", { planId: pending.planId, planVersion: 2, offerId: "paket-wisuda", priceIdr: 22000, targetQty: 50, actualUnits: 40, sourceKind: "POS" }] };
    const evaluation = toolCard(await sse(await post(h, owner, { message: "Evaluasi promo wisuda: terjual 40 paket", target: { mode: "PERSONAL", agents: ["FINANCE"] }, clientMessageId: "e1-eval" })));
    expect(evaluation).toMatchObject({ status: "ok", data: { memoryStatus: "ok", evaluation: {
      actualUnitsSold: 40, actualRevenueIdr: 880000, actualCogsIdr: 500000, actualGrossProfitIdr: 380000 } } });
    const [outcome] = memoryStore.listPromoOutcomes(ownerScope("FINANCE"), { offerId: "paket-wisuda" }).data!;
    expect(outcome).toMatchObject({ planId: pending.planId, actualUnitsSold: 40, actualGrossProfitIdr: 380000 });

    // Full server restart: only serialized state survives; live plan sessions and trusted-scope handles do not.
    chatStore = createChatStore(chatStore.snapshot());
    memoryStore = createMemoryStore(memoryStore.serialize());
    artifactStore = createPromoArtifactStore(artifactStore.serialize());
    const fresh = senja();
    fresh.workspace.items.find(i => i.id === "oat")!.stock = 20000; // a delivery arrived since the last promo
    fixture = fresh;
    h = handlersFor({ readFixture: () => fixture, resolve, chatStore, memoryStore, artifactStore, now });
    expect((await (await h.getRun(get(owner), second[0].runId)).json()).data).toMatchObject({ status: "COMPLETED", events: second });

    // AT-22/24: the prior outcome reaches HQ and Finance as structured context, but fresh margin and stock still decide.
    price = 18000;
    plan = promoPlan();
    for (const role of ["HQ", "FINANCE"] as const) prompts[role] = [];
    const again = await sse(await post(h, owner, { message: "Siapkan promo Paket Wisuda 50 paket harga Rp18.000.", clientMessageId: "e1-after-restart" }));
    expect(finished(again).status).toBe("AWAITING_INPUT");
    expect(prompts.HQ![0]).toContain(outcome.id);
    expect(prompts.FINANCE![0]).toMatch(/priorPromoOutcomes/);
    expect(prompts.FINANCE![0]).toContain(outcome.id);
    const next = (again.find(e => e.type === "run.updated") as Extract<ChatEvent, { type: "run.updated" }>).pendingAction!;
    expect(next.planId).not.toBe(pending.planId);
    price = 22000;
    plan = promoPlan();
    const reused = await sse(await post(h, owner, { conversationId: conversationOf(again), clientMessageId: "e1-after-restart-select",
      action: { type: "SELECT_PRICE", planId: next.planId, version: next.version, priceIdr: 22000 } }));
    expect(finished(reused).status).toBe("COMPLETED");
    expect(card(reused, "stock")).toMatchObject({ status: "ok", totalIdr: 0 });
    expect(cards(reused).some(c => c.kind === "PO_DRAFT")).toBe(false);
    expect(artifactStore.state.poDrafts).toHaveLength(1);
    expect(artifactStore.state.posters.filter(p => p.status === "ACTIVE").map(p => p.planId)).toEqual(expect.arrayContaining([next.planId]));
  });
});

describe("E2E 2: STOCK_CRITICAL job → episode + draft + staff task → staff completes via /api/chat", () => {
  it("AT-19/AT-21 with zero stock mutation and zero financial leak to staff", async () => {
    const NOW = new Date("2026-12-22T03:00:00.000Z");
    const fixture = senja();
    const before = JSON.stringify(fixture);
    const memoryStore = createMemoryStore();
    const artifactStore = createPromoArtifactStore();
    const jobStore = createFakeJobStore(() => NOW.getTime());
    const runner = createJobRunner({ store: jobStore, resolve: textResolver("ok"), clock: () => NOW.getTime(), memoryStore, artifactStore,
      loadScope: (workspaceId, outletId) => workspaceId === WS && outletId === WS ? { fixture, policyVersion: "policy-v1" } : null });
    const { job } = await jobStore.enqueueJob({ jobType: "STOCK_CRITICAL", workspaceId: WS, outletId: WS, dedupeKey: "STOCK_CRITICAL:oat:2026-12-22",
      policyVersion: "policy-v1", allowedActions: ["persist_finding"], payload: { itemId: "oat", requiredQty: 8000, assigneeId: "staff-1" } });

    const result = await runner.runOnce() as JobResult;
    expect(result).toMatchObject({ state: "WAITING_OWNER", artifact: { content: { aiSummaryStatus: "READY",
      facts: { shortage: 3000, poApproved: false, staffTaskRef: job.jobId, staffTaskStatus: "ok", draftStatus: "ok" } } } });
    const [episode] = memoryStore.listStockEpisodes(ownerScope("OPS"), { itemId: "oat" }).data!;
    expect(episode).toMatchObject({ status: "OPEN", itemId: "oat", availableAtOpen: 5000, threshold: 8000 });
    expect(artifactStore.state.poDrafts).toEqual([expect.objectContaining({ sourceRef: { kind: "STOCK_EPISODE", episodeId: episode.id },
      poApproved: false, status: "PENDING_OWNER_APPROVAL", totalIdr: 120000 })]);
    expect(JSON.stringify(artifactStore.state.poDrafts[0].sourceRef)).not.toMatch(/plan/i);
    expect(artifactStore.state.tasks).toEqual([expect.objectContaining({ id: job.jobId, assigneeId: "staff-1", itemId: "oat", status: "OPEN" })]);

    generatePromoPoster(artifactStore, fixture, ownerScope("CREATIVE"), { offerId: "paket-wisuda", planId: "plan-live", planVersion: 1, priceIdr: 22000,
      promoPeriod: { start: "2026-12-20", end: "2026-12-31" } });
    let staffCall: [string, unknown] = ["get_active_promotions", {}];
    const h = handlersFor({ readFixture: () => fixture, resolve: toolResolver(() => ({ STAFF: staffCall })), chatStore: createChatStore(),
      memoryStore, artifactStore, now: () => NOW });
    const ask = async (call: [string, unknown], clientMessageId: string) => {
      staffCall = call;
      const events = await sse(await post(h, staff, { message: "Cek promo dan tugas saya", clientMessageId }));
      const run = (await (await h.getRun(get(staff), events[0].runId)).json()).data;
      const leak = call[0] === "get_active_promotions" ? PROMO_LEAK : LEAK;
      expect(JSON.stringify(events)).not.toMatch(leak);
      expect(JSON.stringify(run)).not.toMatch(leak);
      expect(finished(events).status).toBe("COMPLETED");
      return toolCard(events);
    };

    expect(await ask(["get_active_promotions", {}], "e2-promos")).toMatchObject({ status: "ok", data: [{ offerId: "paket-wisuda", priceIdr: 22000, posterStatus: "ACTIVE" }] });
    expect(await ask(["get_my_tasks", {}], "e2-tasks")).toMatchObject({ status: "ok", data: [{ id: job.jobId, status: "OPEN", title: "Periksa stok Susu Oat" }] });
    const done = await ask(["complete_staff_task", { taskId: job.jobId, observedNote: "Sisa 5 botol oat di chiller", observedStockQty: 5000, expectedVersion: 1 }], "e2-done");
    expect(done).toMatchObject({ status: "ok", data: { stockMutated: false, task: { status: "DONE", completedBy: "staff-1" } } });
    expect(artifactStore.state.tasks[0]).toMatchObject({ status: "DONE", observedStockQty: 5000 });
    expect(JSON.stringify(fixture)).toBe(before);
    expect(artifactStore.state.poDrafts[0]).toMatchObject({ poApproved: false, status: "PENDING_OWNER_APPROVAL" });

    const hq = await post(h, staff, { message: "HPP paket?", target: { mode: "HQ" }, clientMessageId: "e2-hq" });
    expect(hq.status).toBe(403);
  });
});

describe("E2E 3: DAILY_REPORT job → AI_SUMMARY_PENDING → restart → READY replay without duplicate email", () => {
  it("AT-20/AT-23 keeps reportId, upgrades the summary and dedupes opt-in delivery across a restart", async () => {
    const NOW = Date.parse("2026-12-20T00:00:00.000Z"); // 07:00 WIB; 2026-12-19 is closed
    const workspace = presetKedaiKopiSenja(0);
    // 32 synthetic days, Paket Wisuda only: weekend 62 (one 67), weekday 57 (one 74) → weekend lift +8.3417%.
    let weekend = 0;
    let weekday = 0;
    const rows = Array.from({ length: 32 }, (_, i) => new Date(Date.parse("2026-11-18") + i * 86_400_000).toISOString().slice(0, 10)).flatMap(date => {
      const total = [0, 6].includes(new Date(date).getUTCDay()) ? (++weekend === 9 ? 67 : 62) : (++weekday === 23 ? 74 : 57);
      return workspace.offers.map(offer => ({ date, offerId: offer.id, qtySold: offer.id === "paket-wisuda" ? total : 0, revenueIdr: 20000, cogsIdr: 10000, source: "synthetic" as const }));
    });
    const fixture = { synthetic: true as const, workspace, history: { workspaceId: WS, rows } };
    const transport = { send: vi.fn(async () => ({ providerMessageId: "mail-1" })) };
    const delivery = { recipientRef: "owner-email", email: "owner@example.test", optIn: true, recipientVerified: true };
    const job: EnqueueInput = { jobType: "DAILY_REPORT", workspaceId: WS, outletId: WS, dedupeKey: "DAILY_REPORT:2026-12-19", policyVersion: "policy-v1",
      allowedActions: ["persist_report"], payload: { periodStart: "2026-12-19", periodEndExclusive: "2026-12-20", delivery } };
    const loadScope = (workspaceId: string, outletId: string) => workspaceId === WS && outletId === WS ? { fixture, policyVersion: "policy-v1" } : null;
    const runDaily = async (deps: { memoryStore: MemoryStore; reportStore: ReturnType<typeof createReportStore>; deliveryService: ReturnType<typeof createReportDeliveryService> }, behavior: "ok" | number) => {
      // ponytail: the fake job store is not serializable, so each process run gets its own; persistence lives in the report/delivery/memory stores.
      const store = createFakeJobStore(() => NOW);
      await store.enqueueJob(job);
      return await createJobRunner({ store, resolve: textResolver(behavior), loadScope, clock: () => NOW, ...deps }).runOnce() as JobResult;
    };

    let memoryStore = createMemoryStore();
    let reportStore = createReportStore();
    let deliveryService = createReportDeliveryService({ reportStore, transport });
    const pending = await runDaily({ memoryStore, reportStore, deliveryService }, 429);
    expect(pending).toMatchObject({ state: "COMPLETED", artifact: { content: { aiSummaryStatus: "AI_SUMMARY_PENDING", aiSummary: null } } });
    expect(pending.trace.map(t => t.status)).toEqual(["rate_limited", "rate_limited"]);
    const reportId = (pending.artifact!.content as { facts: { reportId: string } }).facts.reportId;
    expect(reportStore.getById(reportId)).toMatchObject({ aiSummaryStatus: "AI_SUMMARY_PENDING", actuals: { unitsSold: 67, sourceKind: "synthetic" } });
    const demand = memoryStore.listRelevantInsights(ownerScope("FINANCE"), { kinds: ["WEEKDAY_WEEKEND_DEMAND"] }).data!;
    expect(demand).toEqual([expect.objectContaining({ revision: 1, value: expect.objectContaining({ relativeLiftPct: expect.closeTo(8.3417, 4) }) })]);
    expect(transport.send).toHaveBeenCalledOnce();

    // Restart: rebuild every store from its snapshot.
    memoryStore = createMemoryStore(memoryStore.serialize());
    reportStore = createReportStore(reportStore.snapshot());
    deliveryService = createReportDeliveryService({ reportStore, transport, snapshot: deliveryService.snapshot() });
    const ready = await runDaily({ memoryStore, reportStore, deliveryService }, "ok");
    expect(ready).toMatchObject({ state: "COMPLETED", artifact: { content: { aiSummaryStatus: "READY", facts: { reportId } } } });
    expect(reportStore.getById(reportId)).toMatchObject({ aiSummaryStatus: "READY", aiSummary: "Ringkasan FINANCE dari angka deterministik.", actuals: { unitsSold: 67 } });
    expect(memoryStore.listRelevantInsights(ownerScope("FINANCE"), { kinds: ["WEEKDAY_WEEKEND_DEMAND"] }).data!.map(i => i.revision)).toEqual([1]);
    expect(transport.send).toHaveBeenCalledOnce();
    expect(deliveryService.getDelivery(reportId, "owner-email")).toMatchObject({ status: "SENT", attempts: 1, providerMessageId: "mail-1" });
  });
});

describe("E2E 4: FORECAST_RISK with TimesFM fallback and Kedai Kopi Pagi smoke check", () => {
  it("AT-15: forecast shortage stays advisory; Pagi 40 Americano drafts Rp160.000 without approval", async () => {
    const NOW = Date.parse("2026-12-20T00:00:00.000Z");
    const fixture = senja();
    const artifactStore = createPromoArtifactStore();
    // The subprocess bridge is real; a missing interpreter makes it report TIMESFM_UNAVAILABLE without spawning anything.
    const timesFm = createForecastRunner({ externalRunner: createTimesFmSubprocessRunner({ pythonPath: path.join(process.cwd(), "missing", "python") }) });
    const forecasts: ForecastArtifact[] = [];
    const forecastRunner = async (request: ForecastRequest) => {
      const artifact = await timesFm(request);
      forecasts.push(artifact);
      return artifact;
    };
    const jobStore = createFakeJobStore(() => NOW);
    const series = Array.from({ length: 14 }, (_, i) => ({ date: new Date(Date.parse("2026-12-06") + i * 86_400_000).toISOString().slice(0, 10), qty: 40 }));
    await jobStore.enqueueJob({ jobType: "FORECAST_RISK", workspaceId: WS, outletId: WS, dedupeKey: "FORECAST_RISK:paket-wisuda:2026-12-19", policyVersion: "policy-v1",
      allowedActions: ["persist_finding"], payload: { forecastRequest: { workspaceId: WS, outletId: WS, entityType: "offer", entityId: "paket-wisuda", unit: "pcs",
        actualCutoff: "2026-12-19", horizon: 3, sourceKind: "synthetic", preferredModel: "timesfm_2_5", series } } });
    const result = await createJobRunner({ store: jobStore, resolve: textResolver("ok"), clock: () => NOW, artifactStore, forecastRunner,
      loadScope: () => ({ fixture, policyVersion: "policy-v1" }) }).runOnce() as JobResult;

    expect(forecasts).toEqual([expect.objectContaining({ modelUsed: "seasonal_naive_7d", fallbackReason: "TIMESFM_UNAVAILABLE", sourceKind: "forecast" })]);
    expect(result).toMatchObject({ state: "WAITING_OWNER", artifact: { content: { sourceKind: "forecast", facts: {
      sourceKind: "forecast", advisoryOnly: true, poApproved: false, forecastId: forecasts[0].forecastId,
      modelUsed: "seasonal_naive_7d", fallbackReason: "TIMESFM_UNAVAILABLE",
      // 3 days × 40 paket = 120 → oat 36 L vs 5 L, cup 120 vs 100.
      lines: expect.arrayContaining([
        expect.objectContaining({ itemId: "oat", need: 36000, stock: 5000, shortage: 31000 }),
        expect.objectContaining({ itemId: "cup", need: 120, stock: 100, shortage: 20 }),
      ]),
      // Spending limit and unsourced cups still block the draft; a forecast never bypasses procurement gates.
      draftRef: null, draftStatus: "blocked",
    } } } });
    expect(artifactStore.state.poDrafts).toEqual([]);

    const pagiPath = path.join(process.cwd(), "docs", "local", "data-science", "synthetic", "kedai-kopi-pagi.json");
    const pagi = existsSync(pagiPath) ? JSON.parse(readFileSync(pagiPath, "utf8")) : PAGI_INLINE;
    const pagiOwner: ActorAuth = { actorId: "owner-pagi", workspaceId: "ws-kopi-pagi", outletId: "ws-kopi-pagi", role: "OWNER" };
    const input = { offerId: "americano-r", targetQty: 40, priceIdr: 18000 };
    const pagiArtifacts = createPromoArtifactStore();
    const h = handlersFor({ readFixture: () => pagi, resolve: toolResolver(() => ({ HQ: ["delegate_finance", input], FINANCE: ["evaluate_margin", input], OPS: ["check_stock", input] })),
      chatStore: createChatStore(), memoryStore: createMemoryStore(), artifactStore: pagiArtifacts, now: () => new Date(NOW) });
    const events = await sse(await post(h, pagiOwner, { message: "Siapkan promo 40 Americano Regular harga Rp18.000", clientMessageId: "pagi-1" }));
    expect(finished(events).status).toBe("COMPLETED");
    expect(card(events, "pricing")).toMatchObject({ hppIdr: 4630, passes: true });
    expect(card(events, "PO_DRAFT")).toMatchObject({ totalIdr: 160000, poApproved: false, draftStatus: "PENDING_OWNER_APPROVAL" });
    expect(pagiArtifacts.state.poDrafts).toEqual([expect.objectContaining({ workspaceId: "ws-kopi-pagi", totalIdr: 160000, poApproved: false })]);
    expect((await post(h, owner, { message: "Promo Paket Wisuda", clientMessageId: "pagi-cross" })).status).toBe(403);
  });
});

/** Minimal synthetic Kedai Kopi Pagi slice for checkouts without docs/local (gitignored): Americano Regular BOM and quotes. */
const PAGI_INLINE = {
  synthetic: true,
  workspace: {
    id: "ws-kopi-pagi", name: "Kedai Kopi Pagi", outletName: "Outlet Pagi",
    policy: { marginThresholdPct: 35, spendingLimitIdr: 300000 },
    items: [
      { id: "beans", name: "Biji Kopi", kind: "RAW_MATERIAL", baseUnit: "g", unitCostIdr: 160, stock: 300, isPerishable: false },
      { id: "water", name: "Air Mineral", kind: "RAW_MATERIAL", baseUnit: "ml", unitCostIdr: 1, stock: 30000, isPerishable: false },
      { id: "ice", name: "Es Batu", kind: "RAW_MATERIAL", baseUnit: "g", unitCostIdr: 1, stock: 12000, isPerishable: true },
      { id: "cup", name: "Cup & Kemasan Paket", kind: "PACKAGING", baseUnit: "pcs", unitCostIdr: 1500, stock: 100, isPerishable: false },
    ],
    offers: [{ id: "americano-r", name: "Americano Regular", isBundle: false, components: [
      { itemId: "beans", qty: 18 }, { itemId: "water", qty: 150 }, { itemId: "ice", qty: 100 }, { itemId: "cup", qty: 1 },
    ] }],
    quotes: [
      { id: "q-beans", supplierId: "pagi-pantry", supplierName: "Grosir Fiktif", itemId: "beans", packSize: 1000, packLabel: "1000 g", pricePerPackIdr: 160000, moqPacks: 1, leadTimeDays: 1, isActive: true },
    ],
  },
};
