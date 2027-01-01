import { describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { presetKedaiKopiSenja } from "../workspace-model";
import { createChatHandlers, createChatStore, getDefaultChatHandlers, type ActorAuth, type ChatEvent, type ChatStore, type ChatMemoryLoader, type ChatDeps } from "./chat-service";
import { createMemoryStore } from "./memory";
import type { AgentRole, ResolvedAgentModel } from "./models";
import { createPromoArtifactStore, createStaffOperationalTools, generatePromoPoster, type PromoArtifactStore } from "./promo-tools";

const fixture = { synthetic: true, workspace: presetKedaiKopiSenja(0) };
const owner: ActorAuth = { actorId: "owner-1", workspaceId: "ws-kopi-senja", outletId: "ws-kopi-senja", role: "OWNER" };
const otherOwner: ActorAuth = { ...owner, actorId: "owner-2" };
const staff: ActorAuth = { ...owner, actorId: "staff-1", role: "STAFF" };
const otherTenant: ActorAuth = { ...owner, workspaceId: "ws-other", outletId: "ws-other" };

function mockToolModel(role: AgentRole, toolName: string, input: unknown, calls: AgentRole[], gate?: Promise<void>, prompts?: string[], more: [string, unknown][] = []): ResolvedAgentModel {
  const provider = `mock-${role.toLowerCase()}`;
  const modelId = `${role.toLowerCase()}-test`;
  const model = new MockLanguageModelV4({
    provider, modelId,
    doGenerate: async ({ prompt }) => {
      await gate;
      prompts?.push(JSON.stringify(prompt));
      calls.push(role);
      return {
        content: [[toolName, input] as [string, unknown], ...more].map(([name, value], i) => ({ type: "tool-call" as const, toolCallId: `${role}-${i + 1}`, toolName: name, input: JSON.stringify(value) })),
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } },
        warnings: [],
      };
    },
  });
  return { role, provider, modelId, quotaDomain: provider, model };
}

function setup(options: { now?: () => Date; chatStore?: ChatStore & Pick<ReturnType<typeof createChatStore>, "snapshot">; artifactStore?: PromoArtifactStore; fixture?: unknown; loadMemory?: ChatMemoryLoader; runBuckets?: ChatDeps["runBuckets"]; getOpenPlan?: ChatDeps["getOpenPlan"]; rateLimit?: { limit: number; windowMs: number }; forecastRunner?: ChatDeps["forecastRunner"] } = {}) {
  const state = { price: 18000, calls: [] as AgentRole[], prompts: [] as string[], failHq: false, gate: undefined as Promise<void> | undefined, opsGate: undefined as Promise<void> | undefined,
    staffTool: ["get_operational_stock", { itemId: "oat" }] as [string, unknown], tools: {} as Partial<Record<AgentRole, [string, unknown, ...[string, unknown][]]>> };
  const chatStore = options.chatStore ?? createChatStore();
  const handlers = createChatHandlers({
    resolveActor: request => {
      const raw = request.headers.get("x-test-actor");
      return raw ? JSON.parse(raw) : null;
    },
    ...(options.loadMemory ? { loadMemory: options.loadMemory } : { readFixture: () => options.fixture ?? fixture }),
    chatStore,
    artifactStore: options.artifactStore,
    clock: options.now,
    rateLimit: options.rateLimit,
    runBuckets: options.runBuckets,
    getOpenPlan: options.getOpenPlan,
    forecastRunner: options.forecastRunner,
    modelResolver: role => {
      if (role === "HQ" && state.failHq) {
        return { ...mockToolModel(role, "noop", {}, state.calls), model: new MockLanguageModelV4({ doGenerate: async () => { throw new Error("secret-key-123 upstream"); } }) };
      }
      const override = state.tools[role];
      if (override) return mockToolModel(role, override[0], override[1], state.calls, undefined, undefined, override.slice(2) as [string, unknown][]);
      const input = { offerId: "paket-wisuda", targetQty: 50, priceIdr: state.price };
      if (role === "HQ") return mockToolModel(role, "delegate_finance", input, state.calls, state.gate);
      if (role === "FINANCE") return mockToolModel(role, "evaluate_margin", input, state.calls);
      if (role === "OPS") return mockToolModel(role, "check_stock", input, state.calls, state.opsGate);
      return mockToolModel(role, state.staffTool[0], state.staffTool[1], state.calls, undefined, state.prompts);
    },
  });
  return { state, handlers, chatStore };
}

const headersFor = (actor: ActorAuth | null, extra: Record<string, string> = {}) => ({
  host: "app.test", "content-type": "application/json", ...(actor ? { "x-test-actor": JSON.stringify(actor) } : {}), ...extra,
});
const post = (handlers: ReturnType<typeof setup>["handlers"], actor: ActorAuth | null, body: unknown, extra?: Record<string, string>) =>
  handlers.postChat(new Request("http://app.test/api/chat", { method: "POST", headers: headersFor(actor, extra), body: JSON.stringify(body) }));
const get = (actor: ActorAuth | null) => new Request("http://app.test/api/chat", { headers: headersFor(actor) });

async function events(response: Response): Promise<ChatEvent[]> {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
  const text = await response.text();
  return text.split("\n\n").filter(Boolean).map(chunk => {
    const [eventLine, dataLine] = chunk.split("\n");
    const event = JSON.parse(dataLine.slice("data: ".length)) as ChatEvent;
    expect(eventLine).toBe(`event: ${event.type}`);
    return event;
  });
}
const errorOf = async (response: Response) => (await response.json()) as { error: { code: string; retryAt?: string; fieldErrors?: Record<string, string[]> }; requestId: string };
const LEAK = /hppIdr|unitCostIdr|marginPct|priceIdr|supplier|totalIdr|policy/i;
/** Active promotions keep their public selling price (AT-21); everything owner-private stays out. */
const PROMO_LEAK = /hppIdr|unitCost|margin|cogs|profit|supplier|quote|totalIdr|policy|draft/i;
const promoBody = { conversationId: null, message: "Siapkan promo 50 Paket Wisuda harga Rp18.000", target: { mode: "HQ", agents: [] }, planRef: null, clientMessageId: "msg-001" };

describe("POST /api/chat owner HQ promo stream", () => {
  it("streams pricing, waits for SELECT_PRICE, then completes with an Ops estimate and no PO approval; reload is actor-scoped", async () => {
    const artifactStore = createPromoArtifactStore();
    const { state, handlers } = setup({ artifactStore });
    const first = await events(await post(handlers, owner, promoBody));
    expect(artifactStore.state).toMatchObject({ poDrafts: [], posters: [] });
    expect(first.some(event => event.type === "card.upsert" && ["PO_DRAFT", "PROMO_POSTER"].includes(event.kind))).toBe(false);
    expect(first.map(event => event.seq)).toEqual(first.map((_, index) => index));
    expect(new Set(first.map(event => event.runId)).size).toBe(1);
    expect(first.map(event => event.type)).toEqual(expect.arrayContaining(["run.started", "agent.started", "tool.started", "tool.completed", "card.upsert", "message.delta", "run.updated", "run.finished"]));
    expect(first[0]).toMatchObject({ type: "run.started", status: "RUNNING" });
    const conversationId = (first[0] as Extract<ChatEvent, { type: "run.started" }>).conversationId;
    expect(first.find(event => event.type === "card.upsert")).toMatchObject({ kind: "pricing", typedPayload: { hppIdr: 12500, priceIdr: 18000, passes: false } });
    const updated = first.find(event => event.type === "run.updated") as Extract<ChatEvent, { type: "run.updated" }>;
    expect(updated).toMatchObject({ status: "AWAITING_INPUT", pendingAction: { type: "SELECT_PRICE", version: 1 } });
    expect(updated.pendingAction!.options).toContain(22000);
    expect(first.at(-1)).toMatchObject({ type: "run.finished", status: "AWAITING_INPUT" });
    expect(state.calls).toEqual(["HQ", "FINANCE"]);
    expect(JSON.stringify(first)).not.toMatch(/instructions|Anda HQ|mock-hq|secret/i);

    state.price = 22000;
    const { planId, version } = updated.pendingAction!;
    const selectBody = { conversationId, clientMessageId: "msg-002", action: { type: "SELECT_PRICE", planId, version, priceIdr: 22000 } };
    expect((await errorOf(await post(handlers, owner, { ...selectBody, clientMessageId: "msg-stale", action: { ...selectBody.action, version: 9 } }))).error.code).toBe("STALE_ACTION");
    const second = await events(await post(handlers, owner, selectBody));
    expect(second.at(-1)).toMatchObject({ type: "run.finished", status: "COMPLETED" });
    const stockCard = second.find(event => event.type === "card.upsert" && event.kind === "stock") as Extract<ChatEvent, { type: "card.upsert" }>;
    expect(stockCard.typedPayload).toMatchObject({ status: "ok", totalIdr: 240000, simulationOnly: true });
    expect(JSON.stringify(second)).not.toMatch(/APPROVED|"approval"|poNumber/);
    expect(second.find(event => event.type === "message.delta")).toMatchObject({ textDelta: expect.stringContaining("Rp240.000") });
    const cardOf = (kind: string) => (second.find(event => event.type === "card.upsert" && event.kind === kind) as Extract<ChatEvent, { type: "card.upsert" }>).typedPayload;
    expect(cardOf("PO_DRAFT")).toMatchObject({ status: "ok", poApproved: false, totalIdr: 240000, draftStatus: "PENDING_OWNER_APPROVAL", version: 1, sourceRef: { kind: "PROMO_PLAN", planId, planVersion: 2 } });
    const posterCard = cardOf("PROMO_POSTER");
    expect(posterCard).toMatchObject({ status: "ACTIVE", mimeType: "image/png", planId, planVersion: 2, priceIdr: 22000, width: 360, height: 450 });
    expect([...Buffer.from(posterCard.pngBase64 as string, "base64").subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(Object.keys(posterCard).join(",")).not.toMatch(/hpp|cost|margin|supplier|cogs|profit/i);
    expect(JSON.stringify(posterCard.copy)).not.toMatch(/12\.?500|hpp|supplier/i);
    expect(artifactStore.state.poDrafts).toHaveLength(1);
    expect(artifactStore.state.posters.map(poster => poster.status)).toEqual(["ACTIVE"]);
    expect(state.calls).toEqual(["HQ", "FINANCE", "FINANCE", "OPS"]);

    const messages = await handlers.getConversationMessages(get(owner), conversationId);
    expect(messages.status).toBe(200);
    const { data } = await messages.json();
    expect(data.nextCursor).toBeNull();
    expect(data.items.map((message: { status: string; agent: string | null }) => [message.agent, message.status])).toEqual([[null, "COMPLETED"], ["HQ", "AWAITING_INPUT"], [null, "COMPLETED"], ["HQ", "COMPLETED"]]);
    expect(data.items[3].cards.map((card: { kind: string }) => card.kind)).toEqual(["pricing", "stock", "PO_DRAFT", "PROMO_POSTER"]);

    const runResponse = await handlers.getRun(get(owner), second[0].runId);
    const run = (await runResponse.json()).data;
    expect(run).toMatchObject({ conversationId, status: "COMPLETED", pendingAction: null, finishedAt: expect.any(String) });
    expect(run.trace.map((step: { agent: string; tool: string }) => `${step.agent}:${step.tool}`)).toEqual(["FINANCE:evaluate_margin", "OPS:check_stock", "OPS:prepare_po_draft", "CREATIVE:generate_promo_poster"]);
    expect(run.events).toEqual(second);
    expect(run.resultRefs.length).toBeGreaterThan(0);

    for (const intruder of [otherTenant, otherOwner, staff]) {
      expect((await handlers.getConversationMessages(get(intruder), conversationId)).status).toBe(404);
      expect((await handlers.getRun(get(intruder), second[0].runId)).status).toBe(404);
      expect((await post(handlers, intruder, { ...promoBody, conversationId, clientMessageId: "msg-x" })).status).toBe(intruder === otherOwner ? 404 : 403);
    }
    expect((await handlers.getRun(get(null), second[0].runId)).status).toBe(401);
    expect((await handlers.getConversationMessages(get(null), conversationId)).status).toBe(401);
    expect((await handlers.getRun(get(owner), "missing-run")).status).toBe(404);
  });

  it("replays the same clientMessageId without re-running models and rejects a conflicting payload", async () => {
    const { state, handlers } = setup();
    const first = await events(await post(handlers, owner, promoBody));
    const calls = state.calls.length;
    const replay = await events(await post(handlers, owner, promoBody));
    expect(replay).toEqual(first);
    expect(state.calls.length).toBe(calls);
    const conflict = await post(handlers, owner, { ...promoBody, message: "Siapkan 60 Paket Wisuda" });
    expect(conflict.status).toBe(409);
    expect((await errorOf(conflict)).error.code).toBe("IDEMPOTENCY_CONFLICT");
    expect(state.calls.length).toBe(calls);
  });

  it("emits run.error and a terminal FAILED status when the model fails after start", async () => {
    const { state, handlers } = setup();
    state.failHq = true;
    const stream = await events(await post(handlers, owner, promoBody));
    expect(stream[0].type).toBe("run.started");
    expect(stream.find(event => event.type === "run.error")).toMatchObject({ code: "RUN_FAILED" });
    expect(stream.at(-1)).toMatchObject({ type: "run.finished", status: "FAILED" });
    expect(JSON.stringify(stream)).not.toContain("secret-key-123");
    const run = (await (await handlers.getRun(get(owner), stream[0].runId)).json()).data;
    expect(run).toMatchObject({ status: "FAILED", finishedAt: expect.any(String) });
  });
});

describe("POST /api/chat staff and request guards", () => {
  it.each([
    ["2026-12-27T16:59:59Z", "2026-12-27"],
    ["2026-12-27T17:00:00Z", "2026-12-28"],
  ])("uses the server's WIB date at %s for relative questions", async (now, date) => {
    const { handlers, state } = setup({ now: () => new Date(now) });
    await events(await post(handlers, staff, { message: "Stok oat hari ini?", clientMessageId: "wib-date" }));
    expect(state.prompts[0]).toContain(`Hari ini ${date} WIB`);
  });

  it("staff gets operational stock without financial fields and cannot target agents or select prices", async () => {
    const { state, handlers } = setup();
    const stream = await events(await post(handlers, staff, { message: "Stok oat berapa?", clientMessageId: "staff-001" }));
    expect(stream.at(-1)).toMatchObject({ type: "run.finished", status: "COMPLETED" });
    expect(stream.find(event => event.type === "card.upsert")).toMatchObject({ kind: "tool_result", typedPayload: { tool: "get_operational_stock", data: { available: 5000, unit: "ml" } } });
    expect(stream.find(event => event.type === "message.delta")).toMatchObject({ agent: "STAFF" });
    expect(JSON.stringify(stream)).not.toMatch(/hppIdr|unitCostIdr|marginPct|priceIdr|supplier|totalIdr|policy/i);
    expect(state.calls).toEqual(["STAFF"]);

    for (const target of [{ mode: "HQ" }, { mode: "PERSONAL", agents: ["FINANCE"] }]) {
      const denied = await post(handlers, staff, { message: "HPP paket?", target, clientMessageId: "staff-002" });
      expect(denied.status).toBe(403);
    }
    const conversationId = (stream[0] as Extract<ChatEvent, { type: "run.started" }>).conversationId;
    const action = await post(handlers, staff, { conversationId, clientMessageId: "staff-003", action: { type: "SELECT_PRICE", planId: "plan-1", version: 1, priceIdr: 22000 } });
    expect(action.status).toBe(403);
    expect((await errorOf(action)).error.code).toBe("FORBIDDEN");
    expect(state.calls).toEqual(["STAFF"]);
  });

  it("staff reads live promotions and own tasks, then completes a task with zero stock mutation and zero financial leak", async () => {
    const artifactStore = createPromoArtifactStore();
    const scope = { workspaceId: owner.workspaceId, outletId: owner.outletId, actorRole: "OWNER" as const };
    generatePromoPoster(artifactStore, fixture, { ...scope, agentRole: "CREATIVE" }, {
      offerId: "paket-wisuda", planId: "plan-staff", planVersion: 1, priceIdr: 22000, promoPeriod: { start: "2026-12-20", end: "2026-12-31" },
    });
    const ops = createStaffOperationalTools(artifactStore, fixture, { ...scope, agentRole: "OPS" });
    ops.assignStaffTask({ taskId: "task-oat-1", assigneeId: "staff-1", title: "Cek stok susu oat", itemId: "oat" });
    ops.assignStaffTask({ taskId: "task-cup-1", assigneeId: "staff-2", title: "Cek cup" });
    const before = JSON.stringify(fixture);
    const { state, handlers } = setup({ artifactStore, now: () => new Date("2026-12-22T03:00:00Z") });
    const ask = async (tool: string, input: unknown, id: string) => {
      state.staffTool = [tool, input];
      const stream = await events(await post(handlers, staff, { message: "Bantu cek tugas", clientMessageId: id }));
      const leak = tool === "get_active_promotions" ? PROMO_LEAK : LEAK;
      expect(JSON.stringify(stream)).not.toMatch(leak);
      const run = (await (await handlers.getRun(get(staff), stream[0].runId)).json()).data;
      expect(JSON.stringify(run)).not.toMatch(leak);
      return { stream, card: (stream.find(event => event.type === "card.upsert") as Extract<ChatEvent, { type: "card.upsert" }>).typedPayload };
    };

    const promos = await ask("get_active_promotions", {}, "staff-promo");
    expect(promos.stream.at(-1)).toMatchObject({ type: "run.finished", status: "COMPLETED" });
    expect(promos.stream).toContainEqual(expect.objectContaining({ type: "message.delta", textDelta: "Ada 1 promo aktif." }));
    expect(promos.card).toMatchObject({ tool: "get_active_promotions", status: "ok", data: [{ offerId: "paket-wisuda", headline: "Promo Paket Wisuda", priceIdr: 22000, posterStatus: "ACTIVE" }] });
    const tasks = await ask("get_my_tasks", {}, "staff-tasks");
    expect(tasks.card).toMatchObject({ status: "ok", data: [{ id: "task-oat-1", status: "OPEN" }] });
    expect(tasks.stream).toContainEqual(expect.objectContaining({ type: "message.delta", textDelta: "Ada 1 tugas yang belum selesai." }));
    const done = await ask("complete_staff_task", { taskId: "task-oat-1", observedNote: "Sisa 4 botol", observedStockQty: 4000, expectedVersion: 1 }, "staff-done");
    expect(done.card).toMatchObject({ status: "ok", data: { stockMutated: false, task: { status: "DONE", completedBy: "staff-1" } } });
    const foreign = await ask("complete_staff_task", { taskId: "task-cup-1", observedNote: "Bukan tugas saya", expectedVersion: 1 }, "staff-foreign");
    expect(foreign.card).toMatchObject({ status: "not_found" });
    expect(foreign.stream.at(-1)).toMatchObject({ type: "run.finished", status: "AWAITING_INPUT" });
    expect(artifactStore.state.tasks.map(task => [task.id, task.status])).toEqual([["task-oat-1", "DONE"], ["task-cup-1", "OPEN"]]);
    expect(JSON.stringify(fixture)).toBe(before);
  });

  it("rejects unauthenticated, invalid, cross-origin and default-wired requests before streaming", async () => {
    const { state, handlers } = setup();
    const unauthenticated = await post(handlers, null, promoBody);
    expect(unauthenticated.status).toBe(401);
    expect(await errorOf(unauthenticated)).toMatchObject({ error: { code: "UNAUTHENTICATED" }, requestId: expect.any(String) });
    expect((await post(handlers, { ...owner, role: "ADMIN" } as unknown as ActorAuth, promoBody)).status).toBe(401);

    for (const message of ["", "   ", "x".repeat(501)]) {
      const invalid = await post(handlers, owner, { ...promoBody, message });
      expect(invalid.status).toBe(400);
      expect((await errorOf(invalid)).error.fieldErrors).toHaveProperty("message");
    }
    expect((await post(handlers, owner, { ...promoBody, role: "OWNER" })).status).toBe(400);
    expect((await post(handlers, owner, { ...promoBody, target: { mode: "MULTI_MENTION", agents: ["OPS", "OPS"] } })).status).toBe(400);
    expect((await post(handlers, owner, { ...promoBody, conversationId: "unknown-thread" })).status).toBe(404);

    expect((await post(handlers, owner, promoBody, { origin: "https://evil.test" })).status).toBe(403);
    expect((await post(handlers, owner, promoBody, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post(handlers, otherTenant, promoBody)).status).toBe(403);
    expect(state.calls).toEqual([]);
    expect((await post(handlers, owner, promoBody, { origin: "http://app.test" })).status).toBe(200);
    expect((await post(handlers, owner, { ...promoBody, clientMessageId: "proxied" }, { origin: "https://app.example", "x-forwarded-host": "app.example, proxy.internal" })).status).toBe(200);

    const defaults = await getDefaultChatHandlers().postChat(new Request("http://app.test/api/chat", { method: "POST", headers: headersFor(owner), body: JSON.stringify(promoBody) }));
    expect(defaults.status).toBe(401);
  });

  it("limits interactive runs to 15 per hour per actor and returns retryAt", async () => {
    let now = new Date("2026-12-22T01:00:00.000Z");
    const { handlers } = setup({ now: () => now });
    for (let index = 0; index < 15; index++) {
      await (await post(handlers, staff, { message: "Stok oat?", clientMessageId: `rate-${index}` })).text();
    }
    const limited = await post(handlers, staff, { message: "Stok oat?", clientMessageId: "rate-15" });
    expect(limited.status).toBe(429);
    expect((await errorOf(limited)).error).toMatchObject({ code: "RATE_LIMITED", retryAt: "2026-12-22T02:00:00.000Z" });
    expect((await post(handlers, owner, { ...promoBody, clientMessageId: "owner-ok" })).status).toBe(200);
    now = new Date("2026-12-22T02:00:00.001Z");
    expect((await post(handlers, staff, { message: "Stok oat?", clientMessageId: "rate-16" })).status).toBe(200);
  });

  it("chat store snapshots round-trip and keep scope", async () => {
    const { handlers, chatStore } = setup();
    const stream = await events(await post(handlers, owner, promoBody));
    const restored = createChatStore(chatStore.snapshot());
    const scope = { workspaceId: owner.workspaceId, outletId: owner.outletId, actorId: owner.actorId, actorRole: owner.role };
    expect(restored.getRun(scope, stream[0].runId)).toMatchObject({ status: "AWAITING_INPUT", events: stream });
    expect(restored.getRun({ ...scope, actorId: "owner-2" }, stream[0].runId)).toBeNull();
  });
});

function asyncChatStore(snapshot?: string) {
  const store = createChatStore(snapshot);
  return {
    snapshot: store.snapshot,
    async getConversation(...args: Parameters<ChatStore["getConversation"]>) { return store.getConversation(...args); },
    async getRun(...args: Parameters<ChatStore["getRun"]>) { return store.getRun(...args); },
    async beginRun(...args: Parameters<ChatStore["beginRun"]>) { return store.beginRun(...args); },
    async finishRun(...args: Parameters<ChatStore["finishRun"]>) { return store.finishRun(...args); },
  };
}

describe("PR #19 async chat memory", () => {
  it("loads fresh stock once per new run, isolates conversations, and bypasses the loader on replay", async () => {
    let available = 1500;
    const loadMemory = vi.fn<ChatMemoryLoader>(async () => {
      const fresh = structuredClone(fixture);
      fresh.workspace.items.find(item => item.id === "oat")!.stock = available;
      return { store: createMemoryStore(), readFixture: () => fresh };
    });
    const initial = setup({ loadMemory, chatStore: asyncChatStore() });
    const firstBody = { message: "Cek oat untuk threadA-Senja", clientMessageId: "memory-a" };
    const first = await events(await post(initial.handlers, staff, firstBody));
    const { conversationId } = first[0] as Extract<ChatEvent, { type: "run.started" }>;
    const stockOf = (stream: ChatEvent[]) => stream.find(event => event.type === "card.upsert" && event.kind === "tool_result");
    expect(stockOf(first)).toMatchObject({ typedPayload: { data: { available: 1500 } } });
    expect(first).toContainEqual(expect.objectContaining({ type: "message.delta", textDelta: "Stok Susu Oat tersisa 1,5 L." }));
    expect(loadMemory).toHaveBeenNthCalledWith(1, { workspaceId: staff.workspaceId, outletId: staff.outletId }, { actor: staff, threadId: conversationId });

    available = 1000;
    const followUp = { conversationId, message: "Berapa stok sekarang?", clientMessageId: "memory-a-next" };
    const next = await events(await post(initial.handlers, staff, followUp));
    expect(stockOf(next)).toMatchObject({ typedPayload: { data: { available: 1000 } } });
    expect(initial.state.prompts[1]).toContain("threadA-Senja");
    expect(loadMemory).toHaveBeenNthCalledWith(2, expect.any(Object), { actor: staff, threadId: conversationId });

    const separate = await events(await post(initial.handlers, staff, { message: "Cek oat di sini", clientMessageId: "memory-b" }));
    const otherThread = (separate[0] as Extract<ChatEvent, { type: "run.started" }>).conversationId;
    expect(otherThread).not.toBe(conversationId);
    expect(loadMemory).toHaveBeenNthCalledWith(3, expect.any(Object), { actor: staff, threadId: otherThread });
    expect(initial.state.prompts[2]).not.toContain("threadA-Senja");

    const restored = setup({ loadMemory, chatStore: asyncChatStore(initial.chatStore.snapshot()) });
    expect(await events(await post(restored.handlers, staff, followUp))).toEqual(next);
    expect((await post(restored.handlers, owner, followUp)).status).toBe(404);
    expect(loadMemory).toHaveBeenCalledTimes(3);
    expect(restored.state.calls).toEqual([]);
  });

  it("fails closed when the loaded context does not match the reserved outlet", async () => {
    const loadMemory = vi.fn<ChatMemoryLoader>(async () => ({
      store: createMemoryStore(),
      readFixture: () => ({ ...fixture, workspace: { ...fixture.workspace, outletId: "another-outlet" } }),
    }));
    const { handlers, state } = setup({ loadMemory });
    const stream = await events(await post(handlers, staff, { message: "Cek oat", clientMessageId: "wrong-memory" }));
    expect(stream.at(-1)).toMatchObject({ type: "run.finished", status: "FAILED" });
    expect(stream.some(event => event.type === "card.upsert")).toBe(false);
    expect(state.calls).toEqual([]);
  });
});

describe("POST /api/chat run lifecycle hardening", () => {
  it("returns 409 RUN_IN_PROGRESS for a concurrent duplicate clientMessageId, then replays once finished", async () => {
    const { state, handlers } = setup({ chatStore: asyncChatStore() });
    let release!: () => void;
    state.gate = new Promise(resolve => { release = resolve; });
    const [first, duplicate] = await Promise.all([post(handlers, owner, promoBody), post(handlers, owner, promoBody)]);
    expect(duplicate.status).toBe(409);
    expect((await errorOf(duplicate)).error.code).toBe("RUN_IN_PROGRESS");
    release();
    const stream = await events(first);
    expect(stream.at(-1)).toMatchObject({ type: "run.finished", status: "AWAITING_INPUT" });
    expect(await events(await post(handlers, owner, promoBody))).toEqual(stream);
    expect(state.calls.filter(role => role === "HQ")).toHaveLength(1);
  });

  it("replays a committed draft after disconnect and reload without re-running the model or using quota", async () => {
    const artifactStore = createPromoArtifactStore();
    const rateLimit = { limit: 1, windowMs: 3_600_000 };
    const before = setup({ artifactStore, rateLimit, chatStore: asyncChatStore() });
    before.state.price = 22000;
    const body = { ...promoBody, message: "Siapkan promo 50 Paket Wisuda harga Rp22.000" };
    const response = await post(before.handlers, owner, body);
    const reader = response.body!.getReader();
    const { value } = await reader.read();
    const started = JSON.parse(new TextDecoder().decode(value).split("data: ")[1]) as Extract<ChatEvent, { type: "run.started" }>;
    await reader.cancel();

    const { conversationId, runId } = started;
    await expect.poll(async () => (await (await before.handlers.getRun(get(owner), runId)).json()).data.status).toBe("COMPLETED");
    const after = setup({ artifactStore, rateLimit, chatStore: asyncChatStore(before.chatStore.snapshot()) });
    const { data: stored } = await (await after.handlers.getRun(get(owner), runId)).json();
    const replay = await events(await post(after.handlers, owner, body));
    expect(replay).toEqual(stored.events);
    expect(replay).toContainEqual(expect.objectContaining({ type: "card.upsert", kind: "PO_DRAFT" }));
    expect(artifactStore.state.poDrafts).toMatchObject([{ status: "PENDING_OWNER_APPROVAL" }]);
    const { data } = await (await after.handlers.getConversationMessages(get(owner), conversationId)).json();
    expect(data.items).toHaveLength(2);
    expect((await post(after.handlers, owner, { ...body, clientMessageId: "second" })).status).toBe(429);
    expect(after.state.calls).toEqual([]);
  });

  it("replays a first message without a conversation ID and rejects reuse in another thread after reload", async () => {
    const before = setup({ chatStore: asyncChatStore() });
    const body = { message: "Stok oat?", clientMessageId: "first-no-thread" };
    const first = await events(await post(before.handlers, staff, body));
    const second = await events(await post(before.handlers, staff, { ...body, clientMessageId: "new-thread" }));
    const { conversationId } = second[0] as Extract<ChatEvent, { type: "run.started" }>;
    const after = setup({ chatStore: asyncChatStore(before.chatStore.snapshot()), rateLimit: { limit: 3, windowMs: 3_600_000 } });

    expect(await events(await post(after.handlers, staff, body))).toEqual(first);
    expect((await (await after.handlers.getRun(get(staff), first[0].runId)).json()).data.events).toEqual(first);
    const conflict = await post(after.handlers, staff, { ...body, conversationId });
    expect(conflict.status).toBe(409);
    expect((await errorOf(conflict)).error.code).toBe("IDEMPOTENCY_CONFLICT");
    expect((await (await after.handlers.getConversationMessages(get(staff), conversationId)).json()).data.items).toHaveLength(2);
    expect(after.state.calls).toEqual([]);
    expect((await post(after.handlers, staff, { ...body, clientMessageId: "one-slot-left" })).status).toBe(200);
  });

  it("settles an expired run once and rejects a late completion", async () => {
    let now = new Date("2026-12-25T03:00:00Z");
    const store = asyncChatStore();
    const body = { message: "Stok oat?", clientMessageId: "expired-run" };
    const scope = { workspaceId: staff.workspaceId, outletId: staff.outletId, actorId: staff.actorId, actorRole: staff.role };
    const reserved = await store.beginRun(scope, {
      conversationId: null, clientMessageId: body.clientMessageId, payload: body, text: body.message,
      now, limit: 15, windowMs: 3_600_000,
    });
    if (!("run" in reserved)) throw new Error("Expected a run reservation.");
    const { run } = reserved;
    const after = setup({ now: () => now, chatStore: asyncChatStore(store.snapshot()) });

    now = new Date(now.getTime() + 119_999);
    expect((await errorOf(await post(after.handlers, staff, body))).error.code).toBe("RUN_IN_PROGRESS");
    now = new Date(now.getTime() + 1);
    const failed = (await (await after.handlers.getRun(get(staff), run.runId)).json()).data;
    expect(failed).toMatchObject({ status: "FAILED", finishedAt: now.toISOString() });
    expect(failed.events).toContainEqual(expect.objectContaining({ type: "run.error", code: "RUN_TIMEOUT" }));
    expect(await events(await post(after.handlers, staff, body))).toEqual(failed.events);
    await expect(after.chatStore.finishRun(scope, { ...run, status: "COMPLETED", finishedAt: now.toISOString() }, null)).rejects.toThrow();
    expect((await (await after.handlers.getConversationMessages(get(staff), run.conversationId)).json()).data.items).toHaveLength(2);
    expect(after.state.calls).toEqual([]);
  });

  it("denies a different owner at the same outlet during async history, reconnect and POST replay", async () => {
    const before = setup({ chatStore: asyncChatStore() });
    const first = await events(await post(before.handlers, owner, promoBody));
    const { conversationId } = first[0] as Extract<ChatEvent, { type: "run.started" }>;
    const body = { message: "Hitung ulang promo", conversationId, clientMessageId: "same-outlet-private" };
    const subsequent = await events(await post(before.handlers, owner, body));
    const after = setup({ chatStore: asyncChatStore(before.chatStore.snapshot()) });
    expect((await after.handlers.getConversationMessages(get(otherOwner), conversationId)).status).toBe(404);
    expect((await after.handlers.getRun(get(otherOwner), subsequent[0].runId)).status).toBe(404);
    const refused = await post(after.handlers, otherOwner, body);
    expect(refused.status).toBe(404);
    expect((await errorOf(refused)).error.code).toBe("NOT_FOUND");
    expect(after.state.calls).toEqual([]);
    expect(await events(await post(after.handlers, owner, body))).toEqual(subsequent);
  });

  it("resumes a saved pending plan after restart and creates only one draft", async () => {
    const before = setup({ chatStore: asyncChatStore() });
    const first = await events(await post(before.handlers, owner, promoBody));
    const conversationId = (first[0] as Extract<ChatEvent, { type: "run.started" }>).conversationId;
    const { planId, version } = (first.find(event => event.type === "run.updated") as Extract<ChatEvent, { type: "run.updated" }>).pendingAction!;

    const artifactStore = createPromoArtifactStore();
    const afterSale = structuredClone(fixture);
    afterSale.workspace.items.find(item => item.id === "oat")!.stock = 4700;
    const after = setup({ chatStore: asyncChatStore(before.chatStore.snapshot()), artifactStore, fixture: afterSale });
    after.state.price = 22000;
    const saved = (await (await after.handlers.getRun(get(owner), first[0].runId)).json()).data;
    expect(saved).toMatchObject({ status: "AWAITING_INPUT", pendingAction: { planId, version } });
    expect(saved).not.toHaveProperty("pendingPlan");
    const body = { conversationId, clientMessageId: "msg-after-restart", action: { type: "SELECT_PRICE", planId, version, priceIdr: 22000 } };
    const stale = await post(after.handlers, owner, { ...body, action: { ...body.action, version: version + 1 } });
    expect(stale.status).toBe(409);
    expect((await errorOf(stale)).error.code).toBe("STALE_ACTION");
    expect(after.state.calls).toEqual([]);
    expect(artifactStore.state.poDrafts).toHaveLength(0);

    const otherBody = { ...body, clientMessageId: "another-selection" };
    const responses = await Promise.all([post(after.handlers, owner, body), post(after.handlers, owner, otherBody)]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    const winner = responses[0].status === 200 ? 0 : 1;
    const selected = responses[winner];
    const competing = responses[1 - winner];
    const completed = await events(selected);
    expect(competing.status).toBe(409);
    expect((await errorOf(competing)).error.code).toBe("STALE_ACTION");
    expect(completed.at(-1)).toMatchObject({ type: "run.finished", status: "COMPLETED" });
    expect(completed.find(event => event.type === "card.upsert" && event.kind === "PO_DRAFT")).toMatchObject({
      typedPayload: { poApproved: false, sourceRef: { planId, planVersion: version + 1 } },
    });

    const restoredArtifacts = createPromoArtifactStore(artifactStore.serialize());
    const reloaded = setup({ chatStore: asyncChatStore(after.chatStore.snapshot()), artifactStore: restoredArtifacts });
    expect(await events(await post(reloaded.handlers, owner, winner === 0 ? body : otherBody))).toEqual(completed);
    expect(restoredArtifacts.state.poDrafts).toHaveLength(1);
    expect(restoredArtifacts.state.poDrafts[0].items).toContainEqual(expect.objectContaining({ itemId: "oat", shortage: 10300 }));
    expect(after.state.calls).toEqual(["FINANCE", "OPS"]);
    expect(reloaded.state.calls).toEqual([]);
  });

  it("idempotent replays do not consume rate-limit quota", async () => {
    const { handlers } = setup({ rateLimit: { limit: 2, windowMs: 60 * 60 * 1000 } });
    const body = { message: "Stok oat?", clientMessageId: "replay-1" };
    await (await post(handlers, staff, body)).text();
    for (let index = 0; index < 3; index++) expect((await post(handlers, staff, body)).status).toBe(200);
    expect((await post(handlers, staff, { ...body, clientMessageId: "replay-2" })).status).toBe(200);
    expect((await post(handlers, staff, { ...body, clientMessageId: "replay-3" })).status).toBe(429);
  });

  it("buffers draft cards until finishRun and replays only the persisted failure if the result write fails", async () => {
    const chatStore = asyncChatStore();
    const finish = chatStore.finishRun;
    const finishRun = vi.fn(async (...args: Parameters<ChatStore["finishRun"]>) => {
      if (args[1].status === "COMPLETED") {
        expect(args[1].events).toContainEqual(expect.objectContaining({ type: "card.upsert", kind: "PO_DRAFT" }));
        throw new Error("db write failed");
      }
      await finish(...args);
    });
    chatStore.finishRun = finishRun;
    const { handlers, state } = setup({ chatStore });
    state.price = 22000;
    const body = { ...promoBody, message: "Siapkan promo 50 Paket Wisuda Rp22.000", clientMessageId: "persist-fail" };
    const stream = await events(await post(handlers, owner, body));
    expect(finishRun).toHaveBeenCalledTimes(2);
    expect(stream.filter(event => event.type === "run.finished")).toEqual([expect.objectContaining({ status: "FAILED" })]);
    expect(stream.some(event => event.type === "card.upsert")).toBe(false);
    expect(JSON.stringify(stream)).not.toContain("menunggu persetujuan");
    expect(await events(await post(handlers, owner, body))).toEqual(stream);
    const run = (await (await handlers.getRun(get(owner), stream[0].runId)).json()).data;
    expect(run).toMatchObject({ status: "FAILED", events: stream, cards: [], resultRefs: [] });
    const conversation = (await (await handlers.getConversationMessages(get(owner), run.conversationId)).json()).data;
    expect(conversation.items.at(-1)).toMatchObject({ status: "FAILED", text: expect.stringContaining("belum dapat disimpan") });
  });

  /** Reads the events one by one, while the run is still going on. */
  function live(response: Response) {
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "";
    return async (until: (event: ChatEvent) => boolean) => {
      const seen: ChatEvent[] = [];
      while (!seen.some(until)) {
        const part = await reader.read();
        if (part.done) throw new Error("The stream ended first.");
        const frames = (rest + part.value).split("\n\n");
        rest = frames.pop()!;
        seen.push(...frames.map(chunk => JSON.parse(chunk.split("\ndata: ")[1]) as ChatEvent));
      }
      return seen;
    };
  }
  function held() {
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    return { gate, release: () => release() };
  }

  it.each(["60 Paket Wisuda Rp18.000", "50 Paket Wisuda Rp22.000", "50 Matcha Latte Rp18.000", "50 Paket Wisuda"])(
    "asks for clarification before Finance when HQ guesses or changes the request: %s", async message => {
      const { handlers, state } = setup();
      const stream = await events(await post(handlers, owner, { ...promoBody, message }));
      expect(stream.at(-1)).toMatchObject({ status: "AWAITING_INPUT" });
      expect(stream.find(event => event.type === "message.delta")).toMatchObject({ textDelta: expect.stringContaining("jumlah") });
      expect(stream.some(event => event.type === "card.upsert" || event.type === "run.updated")).toBe(false);
      expect(state.calls).toEqual(["HQ"]);
    },
  );

  it.each(["Paket Wisuda Rp39.000 untuk 60 orang", "60 Paket Wisuda dijual 39.000 per porsi"])(
    "checks the stated quantity and unit price before delegating: %s", async message => {
      const { handlers, state } = setup();
      const input = { offerId: "paket-wisuda", targetQty: 60, priceIdr: 39000 };
      for (const change of [{ targetQty: 50 }, { priceIdr: 22000 }]) {
        state.tools.HQ = ["delegate_finance", { ...input, ...change }];
        const stream = await events(await post(handlers, owner, { message, clientMessageId: change.targetQty ? 'wrong-qty' : 'wrong-price' }));
        expect(stream.at(-1)).toMatchObject({ status: "AWAITING_INPUT" });
        expect(stream.some(event => event.type === "card.upsert")).toBe(false);
      }
      expect(state.calls).toEqual(["HQ", "HQ"]);
      state.tools = { HQ: ["delegate_finance", input], FINANCE: ["evaluate_margin", input], OPS: ["check_stock", input] };
      const accepted = await events(await post(handlers, owner, { message, clientMessageId: "matching" }));
      expect(accepted.find(event => event.type === "card.upsert")).toMatchObject({ kind: "pricing", typedPayload: input });
      expect(state.calls).toContain("FINANCE");
    },
  );

  it("asks for one menu when the owner names several, whatever the model passes on", async () => {
    const { handlers, state } = setup();
    const other = fixture.workspace.offers.find(offer => offer.id !== "paket-wisuda")!.name;
    const stream = await events(await post(handlers, owner, { ...promoBody, message: `Siapkan 50 Paket Wisuda dan 20 ${other} harga Rp22.000`, clientMessageId: "two-menus" }));
    expect(stream.at(-1)).toMatchObject({ type: "run.finished", status: "AWAITING_INPUT" });
    expect(stream.find(event => event.type === "message.delta")).toMatchObject({ textDelta: expect.stringContaining("satu menu") });
    expect(stream.some(event => event.type === "card.upsert" || event.type === "run.updated")).toBe(false);
    expect(state.calls).toEqual(["HQ"]);
  });

  it("sends the steps of HQ and Finance while Ops is still working, and the cards only at the end", async () => {
    const { handlers, state } = setup();
    const { gate, release } = held();
    state.price = 22000;
    state.opsGate = gate;
    const next = live(await post(handlers, owner, { ...promoBody, message: "Siapkan promo 50 Paket Wisuda Rp22.000", clientMessageId: "live-1" }));
    const during = await next(event => event.type === "agent.started" && event.agent === "OPS");
    expect(during.map(event => event.type)).toEqual(["run.started", "agent.started", "tool.started", "tool.completed", "agent.started", "tool.started", "tool.completed", "agent.started"]);
    expect(during.filter(event => event.type === "tool.started")).toMatchObject([{ agent: "HQ", tool: "delegate_finance" }, { agent: "FINANCE", tool: "evaluate_margin" }]);
    const running = (await (await handlers.getRun(get(owner), during[0].runId)).json()).data;
    expect(running).toMatchObject({ status: "RUNNING", cards: [] });

    release();
    const after = await next(event => event.type === "run.finished");
    expect(after.slice(0, 2)).toMatchObject([{ type: "tool.started", agent: "OPS", tool: "check_stock" }, { type: "tool.completed", status: "ok" }]);
    expect(after.some(event => event.type === "card.upsert")).toBe(true);
    const run = (await (await handlers.getRun(get(owner), during[0].runId)).json()).data;
    expect(run.events).toEqual([...during, ...after]);
    expect(run.trace.map((step: { traceId: string }) => step.traceId)).toEqual(run.events.flatMap((event: ChatEvent) => event.type === "tool.completed" ? [event.traceId] : []));
  });

  it("says that a tool started before the tool gives its result", async () => {
    const { gate, release } = held();
    const daily = Array.from({ length: 5 }, (_, index) => ({ date: `2026-12-0${index + 1}`, offerId: "paket-wisuda", qtySold: 3, revenueIdr: 60_000, cogsIdr: 37_500, source: "synthetic" as const }));
    const { handlers, state } = setup({
      fixture: { ...fixture, history: { workspaceId: fixture.workspace.id, rows: daily } },
      forecastRunner: async () => { await gate; throw new Error("runner down"); },
    });
    state.tools.FINANCE = ["get_demand_forecast", { offerId: "paket-wisuda", horizon: 7 }];
    const next = live(await post(handlers, owner, { message: "Prakiraan minggu depan?", target: { mode: "PERSONAL", agents: ["FINANCE"] }, clientMessageId: "live-2" }));
    const during = await next(event => event.type === "tool.started");
    expect(during.map(event => event.type)).toEqual(["run.started", "agent.started", "tool.started"]);
    release();
    const after = await next(event => event.type === "run.finished");
    expect(after[0]).toMatchObject({ type: "tool.completed", status: "upstream_error" });
    expect(after.at(-1)).toMatchObject({ status: "FAILED" });
  });

  it("shares the demo IP bucket across a demo reset and does not charge replays", async () => {
    const runBuckets: NonNullable<ChatDeps["runBuckets"]> = (actor, request) =>
      [`ai.run:user:${actor.actorId}`, `ai.run:ip:${request.headers.get("x-test-demo-ip")}`];
    const before = setup({ runBuckets, rateLimit: { limit: 1, windowMs: 3_600_000 } });
    const body = { message: "Cek oat", clientMessageId: "demo-first" };
    const address = { "x-test-demo-ip": "same-demo-network" };
    const first = await events(await post(before.handlers, staff, body, address));
    expect(await events(await post(before.handlers, staff, body, address))).toEqual(first);
    const reset = { ...staff, actorId: "new-demo-staff" };
    expect((await post(before.handlers, reset, body, address)).status).toBe(429);
    await events(await post(before.handlers, reset, body, { "x-test-demo-ip": "another-network" }));
    expect(before.state.calls).toEqual(["STAFF", "STAFF"]);
  });

  it("keeps the price question open when Ops fails before a draft is made", async () => {
    const artifactStore = createPromoArtifactStore();
    const { handlers, state } = setup({ artifactStore });
    const first = await events(await post(handlers, owner, promoBody));
    const { conversationId } = first[0] as Extract<ChatEvent, { type: "run.started" }>;
    const pending = (first.find(event => event.type === "run.updated") as Extract<ChatEvent, { type: "run.updated" }>).pendingAction!;
    const action = { type: "SELECT_PRICE", planId: pending.planId, version: pending.version, priceIdr: 22000 };
    state.price = 22000;
    state.tools = { OPS: ["not_an_ops_tool", {}] };

    const blocked = await events(await post(handlers, owner, { conversationId, action, clientMessageId: "ops-failed" }));
    expect(blocked).toContainEqual(expect.objectContaining({ type: "run.updated", pendingAction: pending }));
    expect(artifactStore.state.poDrafts).toHaveLength(0);

    state.tools = {};
    const retried = await events(await post(handlers, owner, { conversationId, action, clientMessageId: "ops-retry" }));
    expect(retried.at(-1)).toMatchObject({ status: "COMPLETED" });
    expect(artifactStore.state.poDrafts).toHaveLength(1);
  });

  it("keeps the approved replacement ref and explicit budget private and rejects a changed plan", async () => {
    let open = { planId: "open-plan", version: 3 };
    const getOpenPlan = vi.fn(async () => open);
    const before = setup({ chatStore: asyncChatStore(), getOpenPlan });
    const first = await events(await post(before.handlers, owner, { ...promoBody, message: `${promoBody.message}, budget Rp200.000` }));
    const { conversationId } = first[0] as Extract<ChatEvent, { type: "run.started" }>;
    const { planId, version } = (first.find(event => event.type === "run.updated") as Extract<ChatEvent, { type: "run.updated" }>).pendingAction!;
    expect(JSON.stringify(first)).not.toContain("open-plan");
    expect(JSON.stringify(before.chatStore.snapshot())).toContain('open-plan');
    const privateRuns = JSON.parse(before.chatStore.snapshot()).runs;
    expect(privateRuns[first[0].runId].pendingPlan).toMatchObject({ budgetIdr: 200000, replaces: open });

    open = { ...open, version: 4 };
    const after = setup({ chatStore: asyncChatStore(before.chatStore.snapshot()), getOpenPlan });
    const body = { conversationId, clientMessageId: "select-old-plan", action: { type: "SELECT_PRICE", planId, version, priceIdr: 22000 } };
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await post(after.handlers, owner, body);
      expect(response.status).toBe(409);
      expect((await errorOf(response)).error.code).toBe("PLAN_CHANGED");
    }
    expect(after.state.calls).toEqual([]);
  });

});

describe("POST /api/chat answers every part of a question", () => {
  const workspace = structuredClone(fixture.workspace);
  workspace.items.find(item => item.id === "oat")!.stock = 1500;
  workspace.offers.push({ ...workspace.offers[0], id: "teh-uji", name: "Teh Uji", components: [{ itemId: "gula-uji", qty: 10 }] });
  workspace.items.push({ ...workspace.items[0], id: "gula-uji", name: "Gula Uji", unitCostIdr: null, stock: 100 });
  const textOf = async (role: "FINANCE" | "OPS", tools: [string, unknown, ...[string, unknown][]]) => {
    const { handlers, state } = setup({ fixture: { synthetic: true, workspace } });
    state.tools[role] = tools;
    const stream = await events(await post(handlers, owner, { message: "Pertanyaan ganda", target: { mode: "PERSONAL", agents: [role] }, clientMessageId: `parts-${role}` }));
    return stream.flatMap(event => event.type === "message.delta" ? [event.textDelta] : []).join("");
  };

  it("names each menu with its margin and writes a whole percentage once, the same way", async () => {
    const margin = (offerId: string, priceIdr: number) => ({ offerId, targetQty: 1, priceIdr });
    expect(await textOf("FINANCE", ["evaluate_margin", margin("paket-wisuda", 22_000), ["evaluate_margin", margin("teh-uji", 9_000)]]))
      .toBe("Margin Paket Wisuda 43,18% memenuhi batas 35%. HPP Teh Uji belum bisa dihitung. Data Gula Uji belum lengkap.");
  });
  it("gives the cost it found and says which menu it did not", async () => {
    expect(await textOf("FINANCE", ["get_offer_cost", { offerId: "paket-wisuda" }, ["get_offer_cost", { offerId: "tidak-ada" }]]))
      .toBe("HPP Paket Wisuda Rp12.500 per porsi. Menu yang ditanyakan belum ditemukan di daftar menu aktif.");
  });
  it("answers the stock and the supplier, and says when an item has none", async () => {
    expect(await textOf("OPS", ["get_inventory_status", { itemId: "oat" }, ["compare_supplier_quotes", { itemId: "oat", shortage: 10_000 }], ["compare_supplier_quotes", { itemId: "gula-uji", shortage: 10 }]]))
      .toBe("Stok Susu Oat tersisa 1,5 L. Supplier Susu Oat yang disarankan FreshDairy, Rp240.000, dikirim 1 hari. Belum ada penawaran supplier aktif untuk Gula Uji.");
  });
});

describe("POST /api/chat owner specialist business tools", () => {
  it("OPS get_demand_forecast projects Senja sales history into ingredient needs", async () => {
    const rows = Array.from({ length: 14 }, (_, index) => new Date(Date.parse("2026-12-06") + index * 86_400_000).toISOString().slice(0, 10))
      .map(date => ({ date, offerId: "paket-wisuda", qtySold: 30, revenueIdr: 660000, cogsIdr: 375000, source: "synthetic" as const }));
    const { state, handlers } = setup({ fixture: { ...fixture, history: { workspaceId: owner.workspaceId, rows } } });
    state.tools = { OPS: ["get_demand_forecast", { offerId: "paket-wisuda", horizon: 3 }] };
    const stream = await events(await post(handlers, owner, { message: "Prakiraan bahan paket wisuda", target: { mode: "PERSONAL", agents: ["OPS"] }, clientMessageId: "forecast-ops" }));
    const card = (stream.find(event => event.type === "card.upsert") as Extract<ChatEvent, { type: "card.upsert" }>).typedPayload as {
      tool: string; status: string; data: { forecast: { unit: string; status: string }; ingredientNeed: { status: string; advisoryOnly: boolean; lines: { itemId: string; need: number }[] } };
    };
    expect(card).toMatchObject({ tool: "get_demand_forecast", status: "ok", data: { forecast: { unit: "pcs", status: "COMPLETED" }, ingredientNeed: { status: "ok", advisoryOnly: true } } });
    expect(card.data.ingredientNeed.lines.length).toBeGreaterThan(0);
    expect(card.data.ingredientNeed.lines).toEqual(expect.arrayContaining([expect.objectContaining({ itemId: "oat", need: expect.any(Number) })]));
    expect(stream.at(-1)).toMatchObject({ type: "run.finished", status: "COMPLETED" });
  });

  it("MULTI_MENTION drafts a PO without approval, renders a PNG poster and reports missing forecast history", async () => {
    const artifactStore = createPromoArtifactStore();
    const { state, handlers } = setup({ artifactStore, now: () => new Date("2026-12-22T03:00:00Z") });
    const plan = { planId: "plan-multi", planVersion: 1, offerId: "paket-wisuda", priceIdr: 22000 };
    state.tools = {
      OPS: ["prepare_po_draft", { ...plan, targetQty: 50 }],
      CREATIVE: ["generate_promo_poster", { ...plan, promoPeriod: { start: "2026-12-26", end: "2026-12-28" } }],
      FINANCE: ["get_demand_forecast", { offerId: "paket-wisuda", horizon: 7 }],
    };
    const stream = await events(await post(handlers, owner, { message: "Siapkan PO, poster, dan prakiraan", target: { mode: "MULTI_MENTION", agents: ["OPS", "CREATIVE", "FINANCE"] }, clientMessageId: "multi-1" }));
    const cards = stream.filter(event => event.type === "card.upsert").map(event => (event as Extract<ChatEvent, { type: "card.upsert" }>).typedPayload);
    expect(cards).toEqual([
      expect.objectContaining({ tool: "prepare_po_draft", agent: "OPS", status: "ok", data: expect.objectContaining({ draft: expect.objectContaining({ poApproved: false, totalIdr: 240000 }) }) }),
      expect.objectContaining({ tool: "generate_promo_poster", agent: "CREATIVE", status: "ok", data: expect.objectContaining({ poster: expect.objectContaining({ mimeType: "image/png", status: "ACTIVE" }) }) }),
      expect.objectContaining({ tool: "get_demand_forecast", agent: "FINANCE", status: "missing_data" }),
    ]);
    expect(stream.at(-1)).toMatchObject({ type: "run.finished", status: "AWAITING_INPUT" });
    expect(artifactStore.state.poDrafts.map(draft => draft.status)).toEqual(["PENDING_OWNER_APPROVAL"]);

    state.tools = { OPS: ["prepare_po_draft", { ...plan, planVersion: 2, priceIdr: 18000, targetQty: 50 }] };
    const low = await events(await post(handlers, owner, { message: "PO harga Rp18.000", target: { mode: "PERSONAL", agents: ["OPS"] }, clientMessageId: "multi-2" }));
    expect(low.find(event => event.type === "card.upsert")).toMatchObject({ typedPayload: { tool: "prepare_po_draft", status: "blocked" } });
    expect(artifactStore.state.poDrafts).toHaveLength(1);
  });
});
