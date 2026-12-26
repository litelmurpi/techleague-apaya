// Client + view mapping against the real chat handlers; only the language models are mocked.
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { createChatHandlers, type ActorAuth, type ChatDeps as ServerDeps } from "@/lib/ai/chat-service";
import type { AgentRole } from "@/lib/ai/models";
import { createSseParser, loadConversation, sendChat, type ChatBody, type Turn } from "@/lib/chat-client";
import { presetKedaiKopiSenja } from "@/lib/workspace-model";
import { errorText, stepStatus, toCards, toViewMessages } from "./server-chat-model";

const workspace = presetKedaiKopiSenja(0);
const owner: ActorAuth = { actorId: "owner-1", workspaceId: workspace.id, outletId: workspace.id, role: "OWNER" };

function server(actor: ActorAuth | null) {
  const state = { price: 18000 };
  const modelResolver: ServerDeps["modelResolver"] = (role: AgentRole) => {
    const toolName = role === "HQ" ? "delegate_finance" : role === "FINANCE" ? "evaluate_margin" : "check_stock";
    const provider = `mock-${role}`;
    const model = new MockLanguageModelV4({
      provider, modelId: provider,
      doGenerate: async () => ({
        content: [{ type: "tool-call", toolCallId: `${role}-1`, toolName, input: JSON.stringify({ offerId: "paket-wisuda", targetQty: 50, priceIdr: state.price }) }],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } },
        warnings: [],
      }),
    });
    return { role, provider, modelId: provider, quotaDomain: provider, model };
  };
  const handlers = createChatHandlers({ resolveActor: () => actor, readFixture: () => ({ synthetic: true, workspace }), modelResolver });
  const fetch = (async (url: string, init?: RequestInit) => {
    const request = new Request(`http://app.test${url}`, init);
    const [, , , kind, id] = url.split("/");
    if (kind === "conversations") return handlers.getConversationMessages(request, id);
    if (kind === "runs") return handlers.getRun(request, id);
    return handlers.postChat(request);
  }) as typeof globalThis.fetch;
  return { state, fetch };
}

const goal: ChatBody = { conversationId: null, message: "Siapkan promo 50 Paket Wisuda harga Rp18.000", target: { mode: "HQ" }, clientMessageId: "c-1" };

describe("server chat client", () => {
  it("runs the price correction flow and rebuilds the same thread after reload", async () => {
    const { state, fetch } = server(owner);
    const seen: Turn[] = [];
    const first = await sendChat(goal, (t) => seen.push(t), { fetch });
    if (!first.ok) throw new Error(first.error.code);
    expect(first.turn).toMatchObject({ status: "AWAITING_INPUT", finished: true });
    expect(seen.length).toBeGreaterThan(3);
    const pricing = toCards(first.turn.cards, workspace.offers, first.turn.pending).cards[0];
    expect(pricing).toMatchObject({ type: "pricing", offerName: "Paket Wisuda", priceIdr: 18000, actionable: true });

    state.price = 22000;
    const { planId, version } = first.turn.pending!;
    const second = await sendChat({ conversationId: first.turn.conversationId, clientMessageId: "c-2", action: { type: "SELECT_PRICE", planId, version, priceIdr: 22000 } }, () => {}, { fetch });
    if (!second.ok) throw new Error(second.error.code);
    const mapped = toCards(second.turn.cards, workspace.offers, second.turn.pending);
    expect(mapped.cards.map((c) => c.type)).toEqual(["margin", "stock"]);
    expect(mapped.cards[1]).toMatchObject({ type: "stock", offerName: "Paket Wisuda", targetQty: 50, stock: { totalIdr: 240000 } });
    expect(mapped.serverCards.map((c) => c.kind)).toEqual(["PO_DRAFT", "PROMO_POSTER"]);

    const loaded = await loadConversation(first.turn.conversationId, { fetch });
    if (!loaded.ok) throw new Error(loaded.error.code);
    const view = toViewMessages(loaded.history, "HQ", workspace.offers);
    expect(view.map((m) => m.role)).toEqual(["user", "agent", "user", "agent"]);
    expect(view[1].cards?.[0]).toMatchObject({ type: "pricing", actionable: false });
    expect(view[3].serverCards).toEqual(mapped.serverCards);
    expect(view[3].steps?.map((s) => s.tool)).toContain("prepare_po_draft");
  });

  it("offers the price choice again when a waiting thread is reloaded", async () => {
    const { fetch } = server(owner);
    const first = await sendChat(goal, () => {}, { fetch });
    if (!first.ok) throw new Error(first.error.code);
    const loaded = await loadConversation(first.turn.conversationId, { fetch });
    if (!loaded.ok) throw new Error(loaded.error.code);
    expect(toViewMessages(loaded.history, "HQ", workspace.offers)[1].cards?.[0]).toMatchObject({ type: "pricing", actionable: true });
  });

  it("reports an HTTP refusal without a turn", async () => {
    const result = await sendChat(goal, () => {}, { fetch: server(null).fetch });
    expect(result).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    if (!result.ok) expect(errorText(result.error)).toContain("sesi masuk");
  });

  it("keeps the runId when the stream breaks, so the run can be reloaded", async () => {
    const frame = 'event: run.started\ndata: {"type":"run.started","runId":"r1","conversationId":"k1","seq":0,"createdAt":"2026-12-24T00:00:00Z","status":"RUNNING"}\n\n';
    const fetch = (async () => new Response(frame)) as unknown as typeof globalThis.fetch;
    expect(await sendChat(goal, () => {}, { fetch })).toMatchObject({ ok: false, error: { code: "STREAM_INTERRUPTED" }, turn: { runId: "r1", conversationId: "k1" } });
  });

  it("parses frames split at any point", () => {
    const got: unknown[] = [];
    const push = createSseParser((e) => got.push(e));
    for (const ch of 'event: a\ndata: {"n":1}\n\nevent: b\ndata: {"n":2}\n\n') push(ch);
    expect(got).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("maps tool statuses", () => {
    expect(["ok", "blocked", "missing_data", "FAILED"].map(stepStatus)).toEqual(["ok", "wait", "warn", "fail"]);
  });
});
