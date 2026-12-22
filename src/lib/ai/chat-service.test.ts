import { describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { presetKedaiKopiSenja } from "../workspace-model";
import { createChatHandlers, createChatStore, getDefaultChatHandlers, type ActorAuth, type ChatEvent } from "./chat-service";
import type { AgentRole, ResolvedAgentModel } from "./models";

const fixture = { synthetic: true, workspace: presetKedaiKopiSenja(0) };
const owner: ActorAuth = { actorId: "owner-1", workspaceId: "ws-kopi-senja", outletId: "ws-kopi-senja", role: "OWNER" };
const otherOwner: ActorAuth = { ...owner, actorId: "owner-2" };
const staff: ActorAuth = { ...owner, actorId: "staff-1", role: "STAFF" };
const otherTenant: ActorAuth = { ...owner, workspaceId: "ws-other", outletId: "ws-other" };

function mockToolModel(role: AgentRole, toolName: string, input: unknown, calls: AgentRole[]): ResolvedAgentModel {
  const provider = `mock-${role.toLowerCase()}`;
  const modelId = `${role.toLowerCase()}-test`;
  const model = new MockLanguageModelV4({
    provider, modelId,
    doGenerate: async () => {
      calls.push(role);
      return {
        content: [{ type: "tool-call", toolCallId: `${role}-1`, toolName, input: JSON.stringify(input) }],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } },
        warnings: [],
      };
    },
  });
  return { role, provider, modelId, quotaDomain: provider, model };
}

function setup(options: { now?: () => Date } = {}) {
  const state = { price: 18000, calls: [] as AgentRole[], failHq: false };
  const chatStore = createChatStore();
  const handlers = createChatHandlers({
    resolveActor: request => {
      const raw = request.headers.get("x-test-actor");
      return raw ? JSON.parse(raw) : null;
    },
    readFixture: () => fixture,
    chatStore,
    clock: options.now,
    modelResolver: role => {
      if (role === "HQ" && state.failHq) {
        return { ...mockToolModel(role, "noop", {}, state.calls), model: new MockLanguageModelV4({ doGenerate: async () => { throw new Error("secret-key-123 upstream"); } }) };
      }
      const input = { offerId: "paket-wisuda", targetQty: 50, priceIdr: state.price };
      if (role === "HQ") return mockToolModel(role, "delegate_finance", input, state.calls);
      if (role === "FINANCE") return mockToolModel(role, "evaluate_margin", input, state.calls);
      if (role === "OPS") return mockToolModel(role, "check_stock", input, state.calls);
      return mockToolModel(role, "get_operational_stock", { itemId: "oat" }, state.calls);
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
const promoBody = { conversationId: null, message: "Siapkan promo 50 Paket Wisuda harga Rp18.000", target: { mode: "HQ", agents: [] }, planRef: null, clientMessageId: "msg-001" };

describe("POST /api/chat owner HQ promo stream", () => {
  it("streams pricing, waits for SELECT_PRICE, then completes with an Ops estimate and no PO approval; reload is actor-scoped", async () => {
    const { state, handlers } = setup();
    const first = await events(await post(handlers, owner, promoBody));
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
    expect(state.calls).toEqual(["HQ", "FINANCE", "FINANCE", "OPS"]);

    const messages = await handlers.getConversationMessages(get(owner), conversationId);
    expect(messages.status).toBe(200);
    const { data } = await messages.json();
    expect(data.conversationId).toBe(conversationId);
    expect(data.messages.map((message: { status: string; agent: string | null }) => [message.agent, message.status])).toEqual([[null, "COMPLETED"], ["HQ", "AWAITING_INPUT"], [null, "COMPLETED"], ["HQ", "COMPLETED"]]);
    expect(data.messages[3].cards.map((card: { kind: string }) => card.kind)).toEqual(["pricing", "stock"]);

    const runResponse = await handlers.getRun(get(owner), second[0].runId);
    const run = (await runResponse.json()).data;
    expect(run).toMatchObject({ conversationId, status: "COMPLETED", pendingAction: null, finishedAt: expect.any(String) });
    expect(run.trace.map((step: { agent: string; tool: string }) => `${step.agent}:${step.tool}`)).toEqual(["FINANCE:evaluate_margin", "OPS:check_stock"]);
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
    expect((await errorOf(conflict)).error.code).toBe("CONFLICT");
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
