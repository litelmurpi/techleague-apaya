import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { agentRuns, auditEvents, catalogOffers, chatConversations, chatMessages, inventoryItems, memberships, poDrafts, promoPlans, rateLimits, users } from "@/db/schema";
import type { Database } from "@/db/types";
import type { StoredMessage, StoredRun } from "@/lib/ai/chat-service";
import { createRunStore, RUN_LEASE_MS, type BeginRunInput, type PendingPlan, type RunScope } from "./agent-runs";
import { approveDraft, listDrafts } from "./approvals";
import { listChat } from "./chat-history";
import { createDemoSession, purgeExpiredDemos, resetDemo, switchDemoRole } from "./demo";
import type { ChatPlan } from "./plans";
import { RUN_LIMIT, RUN_WINDOW_MS, runBuckets } from "./rate-limit";
import type { ActorScope } from "./session";

let db: Database;
let store: ReturnType<typeof createRunStore>;
beforeAll(async () => {
  db = await createPgliteDb();
  store = createRunStore(db);
});

const NOW = new Date("2026-12-25T03:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const owner = async () => (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor;
const from = (address?: string) => new Request("http://test/api/chat", { headers: address ? { "x-forwarded-for": address } : {} });
const scopeOf = (actor: ActorScope): RunScope => ({ workspaceId: actor.workspaceId, outletId: actor.outletId, actorId: actor.userId, actorRole: actor.role });
type More = { conversationId?: string; at?: Date; address?: string; selection?: BeginRunInput["selection"] };
const tryBegin = (actor: ActorScope, id: string, message = "Cek stok susu", { conversationId, at = NOW, address, selection }: More = {}) =>
  store.beginRun(scopeOf(actor), {
    clientMessageId: id,
    conversationId: conversationId ?? null,
    text: message,
    payload: selection ?? { message, conversationId: conversationId ?? null },
    now: at,
    selection,
    buckets: runBuckets(actor, from(address)),
  });
const begin = async (...args: Parameters<typeof tryBegin>) => {
  const result = await tryBegin(...args);
  if (!("run" in result)) throw new Error(`Refused: ${result.status}`);
  return result;
};
const getRun = (actor: ActorScope, runId: string, at: Date) => store.getRun(scopeOf(actor), runId, at);
const replyTo = (run: StoredRun, more: Partial<StoredMessage> = {}): StoredMessage => ({
  id: crypto.randomUUID(), runId: run.runId, agent: "HQ", text: "Pilih harga.", status: run.status, createdAt: later(9000).toISOString(), cards: [], resultRefs: [], ...more,
});
const ended = (run: StoredRun, status: StoredRun["status"], more: Partial<StoredRun> = {}): StoredRun => ({ ...run, status, finishedAt: later(9000).toISOString(), ...more });
const PLAN: PendingPlan = { id: "plan-1", version: 1, sourceHash: "abc", input: { offerId: "paket", targetQty: 50, priceIdr: 18_000 }, options: [20_000, 22_000], budgetIdr: 200_000, replaces: { planId: "old", version: 2 } };
/** A thread that waits for the owner to pick a price. */
async function asked(actor: ActorScope) {
  const { run } = await begin(actor, "ask", "Promo 50 paket harga 18000");
  await store.finishRun(scopeOf(actor), ended(run, "AWAITING_INPUT"), replyTo(run, { status: "AWAITING_INPUT" }), PLAN);
  return run.conversationId;
}
const pick = { planId: "plan-1", version: 1, priceIdr: 22_000 };
const runsOf = (actor: ActorScope) => db.select().from(agentRuns).where(eq(agentRuns.outletId, actor.outletId));
const messagesOf = (id: string) => db.select().from(chatMessages).where(eq(chatMessages.conversationId, id)).orderBy(chatMessages.seq);
const hits = async (bucket: string) => (await db.select().from(rateLimits).where(eq(rateLimits.bucket, bucket)))[0]?.hitsJson.length ?? 0;

describe("reserving an AI run", () => {
  it("stores the run, its thread and the user's turn before a model is called", async () => {
    const actor = await owner();
    const { run, isNew } = await begin(actor, "1");
    expect(isNew).toBe(true);
    expect(run).toMatchObject({ status: "RUNNING", events: [], finishedAt: null });
    expect(await messagesOf(run.conversationId)).toMatchObject([{ runId: run.runId, agent: null, text: "Cek stok susu" }]);
    const second = await begin(actor, "2", "Lalu susu oat?", { conversationId: run.conversationId, at: later(1000) });
    expect(second.run.conversationId).toBe(run.conversationId);
    expect(await messagesOf(run.conversationId)).toHaveLength(2);
    expect(await listChat(db, actor)).toEqual([]); // the rule-based chat does not show it
  });

  it("gives a repeated message the same run at no cost, and refuses the id for another payload", async () => {
    const actor = await owner();
    const first = await begin(actor, "1");
    const again = await begin(actor, "1", "Cek stok susu", { at: later(5000) });
    expect(again).toEqual({ run: first.run, isNew: false });
    expect(await tryBegin(actor, "1", "Pesan lain")).toEqual({ status: "IDEMPOTENCY_CONFLICT" });
    expect(await runsOf(actor)).toHaveLength(1);
    expect(await hits(`ai.run:user:${actor.userId}`)).toBe(1);
  });

  it("replays a finished run with its events, cards, trace and refs", async () => {
    const actor = await owner();
    const { run } = await begin(actor, "1");
    const ref = { entityType: "promo_plan", id: "p" };
    const card = { cardId: "c", kind: "PO_DRAFT", typedPayload: { totalIdr: 280_000 }, sourceRefs: [ref] };
    const result = ended(run, "COMPLETED", {
      cards: [card],
      resultRefs: [ref],
      trace: [{ traceId: "t", agent: "OPS", modelId: "mock", tool: "check_stock", status: "ok", durationMs: 4 }],
      events: [{ type: "run.finished", status: "COMPLETED", messageId: "m", resultRefs: [ref], runId: run.runId, seq: 0, createdAt: NOW.toISOString() }],
    });
    const reply = replyTo(result, { cards: [card], resultRefs: [ref] });
    await store.finishRun(scopeOf(actor), result, reply);
    expect(await begin(actor, "1", "Cek stok susu", { at: later(RUN_LEASE_MS * 5) })).toEqual({ isNew: false, run: result });
    expect(await getRun(actor, run.runId, later(RUN_LEASE_MS * 5))).toEqual(result);
    const thread = await store.getConversation(scopeOf(actor), run.conversationId);
    expect(thread!.messages).toEqual([expect.objectContaining({ runId: run.runId, agent: null, text: "Cek stok susu", cards: [], resultRefs: [] }), reply]);
    expect(await runsOf(actor)).toMatchObject([{ modelId: "mock", stepCount: 1, latencyMs: 9000 }]);
  });

  it("keeps the first result of a run, and stores no result after its time ran out", async () => {
    const actor = await owner();
    const { run } = await begin(actor, "1");
    const done = ended(run, "COMPLETED");
    await expect(store.finishRun(scopeOf(actor), run, null)).rejects.toThrow(); // still RUNNING
    await store.finishRun(scopeOf(actor), done, replyTo(done));
    await expect(store.finishRun(scopeOf(actor), ended(run, "FAILED"), replyTo(run))).rejects.toThrow();
    expect(await getRun(actor, run.runId, NOW)).toMatchObject({ status: "COMPLETED" });

    const late = (await begin(actor, "2", "Lanjut", { conversationId: run.conversationId })).run;
    const result = ended(late, "COMPLETED", { finishedAt: later(RUN_LEASE_MS).toISOString() });
    await expect(store.finishRun(scopeOf(actor), result, replyTo(result))).rejects.toThrow();
    expect(await messagesOf(run.conversationId)).toHaveLength(3);
    expect(await getRun(actor, late.runId, later(RUN_LEASE_MS))).toMatchObject({ status: "FAILED" });
  });

  it("stores the reply and the result together or not at all", async () => {
    const actor = await owner();
    const { run } = await begin(actor, "1");
    const [turn] = await messagesOf(run.conversationId);
    const result = ended(run, "COMPLETED");
    await expect(store.finishRun(scopeOf(actor), result, replyTo(result, { id: turn.id }))).rejects.toThrow(); // the id is taken
    expect(await getRun(actor, run.runId, NOW)).toMatchObject({ status: "RUNNING" });
    await store.finishRun(scopeOf(actor), result, replyTo(result)); // so it can be tried again
    expect(await getRun(actor, run.runId, NOW)).toMatchObject({ status: "COMPLETED" });
  });

  it("ends a run whose server is gone as FAILED, once, with an answer in the thread", async () => {
    const actor = await owner();
    const { run } = await begin(actor, "1");
    expect(await getRun(actor, run.runId, later(RUN_LEASE_MS - 1))).toMatchObject({ status: "RUNNING" });
    const failed = await begin(actor, "1", "Cek stok susu", { at: later(RUN_LEASE_MS) });
    expect(failed).toMatchObject({ isNew: false, run: { status: "FAILED", finishedAt: later(RUN_LEASE_MS).toISOString() } });
    expect(failed.run.events.map((e) => [e.seq, e.type])).toEqual([[0, "run.started"], [1, "message.delta"], [2, "run.error"], [3, "run.finished"]]);
    expect(await getRun(actor, run.runId, later(RUN_LEASE_MS * 2))).toEqual(failed.run);
    expect((await messagesOf(run.conversationId)).map((m) => [m.agent, m.status])).toEqual([[null, "COMPLETED"], ["HQ", "FAILED"]]);

    // A reload finds it too, without a retry.
    const other = await begin(actor, "2");
    expect(await getRun(actor, other.run.runId, later(RUN_LEASE_MS))).toMatchObject({ status: "FAILED" });
  });

  it("refuses a message without an id and stores nothing", async () => {
    const actor = await owner();
    await expect(tryBegin(actor, "")).rejects.toMatchObject({ status: 400 });
    expect(await runsOf(actor)).toEqual([]);
  });
});

describe("picking a price", () => {
  it("goes on with the stored plan, also after a restart, and shows the client only the choice", async () => {
    const actor = await owner();
    const conversationId = await asked(actor);
    const [row] = await runsOf(actor);
    const shown = await getRun(actor, row.id, NOW);
    expect(shown!.pendingAction).toEqual({ type: "SELECT_PRICE", planId: "plan-1", version: 1, options: [20_000, 22_000] });
    expect(JSON.stringify([shown, await store.getConversation(scopeOf(actor), conversationId)])).not.toMatch(/sourceHash|budgetIdr|replaces/);
    const picked = await createRunStore(db).beginRun(scopeOf(actor), { clientMessageId: "pick", conversationId, text: "Pilih harga Rp22.000", payload: pick, now: later(10_000), selection: pick });
    expect(picked).toMatchObject({ isNew: true, resumePlan: PLAN, run: { status: "RUNNING", conversationId } });
    expect((await messagesOf(conversationId)).at(-1)).toMatchObject({ agent: null, text: "Pilih harga Rp22.000" });
  });

  it("accepts one choice per question, and repeats that one at no cost", async () => {
    const actor = await owner();
    const conversationId = await asked(actor);
    const { run } = await begin(actor, "pick", "Pilih", { conversationId, selection: pick });
    const again = await begin(actor, "pick", "Pilih", { conversationId, selection: pick });
    expect(again).toEqual({ isNew: false, run }); // no plan: a repeat must not calculate again
    expect(await tryBegin(actor, "pick-2", "Pilih", { conversationId, selection: { ...pick, priceIdr: 20_000 } })).toEqual({ status: "STALE_ACTION" });
    expect(await hits(`ai.run:user:${actor.userId}`)).toBe(2);
  });

  it("refuses another plan, version or price, a thread without a question, and a question the owner talked past", async () => {
    const actor = await owner();
    const conversationId = await asked(actor);
    const wrong = [{ ...pick, planId: "x" }, { ...pick, version: 2 }, { ...pick, priceIdr: 18_000 }];
    for (const selection of wrong) expect(await tryBegin(actor, "p", "Pilih", { conversationId, selection })).toEqual({ status: "STALE_ACTION" });
    expect(await tryBegin(actor, "p", "Pilih", { selection: pick })).toEqual({ status: "STALE_ACTION" });
    expect(await messagesOf(conversationId)).toHaveLength(2);
    expect(await hits(`ai.run:user:${actor.userId}`)).toBe(1); // a refused choice costs nothing
    expect(await tryBegin(await owner(), "p", "Pilih", { conversationId, selection: pick })).toEqual({ status: "NOT_FOUND" });

    const { run } = await begin(actor, "next", "Cek stok susu", { conversationId });
    await store.finishRun(scopeOf(actor), ended(run, "COMPLETED"), replyTo(run, { status: "COMPLETED" }));
    expect(await tryBegin(actor, "p", "Pilih", { conversationId, selection: pick })).toEqual({ status: "STALE_ACTION" });
  });

  it("asks for the price of the newest turn, also when an older run stores its reply last", async () => {
    const actor = await owner();
    const first = (await begin(actor, "1", "Promo 50 paket harga 18000")).run;
    const { conversationId } = first;
    const second = (await begin(actor, "2", "Promo 20 latte harga 15000", { conversationId })).run;
    const wait = (run: StoredRun, plan: PendingPlan) => store.finishRun(scopeOf(actor), ended(run, "AWAITING_INPUT"), replyTo(run, { status: "AWAITING_INPUT" }), plan);
    const newer = { ...PLAN, id: "plan-2" };
    await wait(second, newer);
    await wait(first, PLAN);
    expect(await tryBegin(actor, "p", "Pilih", { conversationId, selection: pick })).toEqual({ status: "STALE_ACTION" });
    expect(await tryBegin(actor, "p", "Pilih", { conversationId, selection: { ...pick, planId: "plan-2" } })).toMatchObject({ isNew: true, resumePlan: newer });
  });

  it("does not take a price while a newer turn is still running", async () => {
    const actor = await owner();
    const first = (await begin(actor, "1", "Promo 50 paket harga 18000")).run;
    const { conversationId } = first;
    await begin(actor, "2", "Promo 20 latte harga 15000", { conversationId });
    await store.finishRun(scopeOf(actor), ended(first, "AWAITING_INPUT"), replyTo(first, { status: "AWAITING_INPUT" }), PLAN);
    expect(await tryBegin(actor, "p", "Pilih", { conversationId, selection: pick })).toEqual({ status: "STALE_ACTION" });
  });

  it("keeps no question on a run that did not end on one", async () => {
    const actor = await owner();
    const { run } = await begin(actor, "1");
    await store.finishRun(scopeOf(actor), ended(run, "FAILED"), replyTo(run, { status: "FAILED" }), PLAN);
    expect(await getRun(actor, run.runId, NOW)).toMatchObject({ status: "FAILED", pendingAction: null });
    expect(await tryBegin(actor, "p", "Pilih", { conversationId: run.conversationId, selection: pick })).toEqual({ status: "STALE_ACTION" });
  });
});

describe("storing the plan of a run", () => {
  const wisuda = async (actor: ActorScope) =>
    (await db.select().from(catalogOffers).where(and(eq(catalogOffers.outletId, actor.outletId), eq(catalogOffers.name, "Paket Wisuda"))))[0].id;
  const plansOf = (actor: ActorScope) => db.select().from(promoPlans).where(eq(promoPlans.outletId, actor.outletId)).orderBy(promoPlans.version);
  /** A finished promo run as the runtime gives it: figures of an older snapshot, and ids that exist only in memory. */
  async function result(actor: ActorScope, id: string) {
    const { run } = await begin(actor, id, "Promo 50 Paket Wisuda harga 22000");
    const stamp = { runId: run.runId, createdAt: NOW.toISOString() };
    const old = [{ entityType: "po_draft", id: "po_memory" }, { entityType: "promo_plan", id: "plan-memory" }];
    const cards: StoredRun["cards"] = [
      { cardId: "a", kind: "pricing", typedPayload: { hppIdr: 1 }, sourceRefs: [] },
      { cardId: "b", kind: "stock", typedPayload: { totalIdr: 1 }, sourceRefs: [] },
      { cardId: "c", kind: "PO_DRAFT", typedPayload: { draftId: "po_memory", totalIdr: 1 }, sourceRefs: [old[0]] },
      { cardId: "d", kind: "PROMO_POSTER", typedPayload: { posterId: "p", planId: "plan-memory", planVersion: 2 }, sourceRefs: [old[1]] },
    ];
    const reply = replyTo(run, { status: "COMPLETED", text: "Estimasi Rp1", cards, resultRefs: old });
    const events: StoredRun["events"] = [
      { type: "run.started", conversationId: run.conversationId, status: "RUNNING", ...stamp, seq: 0 },
      ...cards.map((c, i) => ({ type: "card.upsert" as const, ...c, ...stamp, seq: i + 1 })),
      { type: "message.delta", messageId: reply.id, agent: "HQ", textDelta: reply.text, ...stamp, seq: 5 },
      { type: "run.finished", status: "COMPLETED", messageId: reply.id, resultRefs: old, ...stamp, seq: 6 },
    ];
    return { run: ended(run, "COMPLETED", { cards, resultRefs: old, events }), reply };
  }
  const plan = (offerId: string, more: Partial<ChatPlan> = {}): ChatPlan => ({ offerId, targetQty: 50, priceIdr: 22_000, budgetIdr: null, replaces: null, ...more });
  const finish = (actor: ActorScope, r: Awaited<ReturnType<typeof result>>, p: ChatPlan) => store.finishRun(scopeOf(actor), r.run, r.reply, undefined, p);

  it("stores plan, drafts and reply together, and shows the ids and figures of those rows", async () => {
    const actor = await owner();
    const r = await result(actor, "1");
    await finish(actor, r, plan(await wisuda(actor)));
    const [stored] = await plansOf(actor);
    const [draft, ...none] = await listDrafts(db, actor, {}, NOW);
    expect(none).toEqual([]);
    expect(stored).toMatchObject({ version: 1, status: "DRAFT", targetQty: 50, proposedPriceIdr: 22_000 });
    expect(draft).toMatchObject({ status: "PENDING", totalIdr: 240_000 });
    expect((await runsOf(actor))[0]).toMatchObject({ status: "COMPLETED", promoPlanId: stored.id });

    expect(r.run.cards.map((c) => c.kind)).toEqual(["pricing", "stock", "PO_DRAFT", "PROMO_POSTER"]);
    expect(r.run.cards.map((c) => c.typedPayload)).toMatchObject([
      { hppIdr: 12_500, priceIdr: 22_000, passes: true },
      { status: "ok", totalIdr: 240_000, simulationOnly: true },
      { draftId: draft.id, version: 1, totalIdr: 240_000, poApproved: false, sourceRef: { planId: stored.id, planVersion: 1 } },
      { posterId: "p", planId: stored.id, planVersion: 1 },
    ]);
    expect(r.reply.text).toBe("Promo v1 tersimpan untuk 50 Paket Wisuda seharga Rp22.000 per porsi. Margin 43,18% memenuhi batas 35%. 1 draf PO senilai Rp240.000 menunggu persetujuanmu. Poster promo siap ditinjau.");
    expect(r.run.events.map((e) => e.seq)).toEqual(r.run.events.map((_, i) => i));
    expect(JSON.stringify(r)).not.toMatch(/memory|Rp1"/);
    // What the client gets now is what a replay, a reload and the thread give later.
    expect((await begin(actor, "1", "Promo 50 Paket Wisuda harga 22000")).run).toEqual(r.run);
    expect((await store.getConversation(scopeOf(actor), r.run.conversationId))!.messages.at(-1)).toEqual(r.reply);

    const audit = await db.select().from(auditEvents).where(and(eq(auditEvents.outletId, actor.outletId), eq(auditEvents.action, "PLAN_CREATED")));
    expect(audit).toMatchObject([{ entityId: stored.id, actorId: actor.userId, payloadJson: { source: "Chat AI", drafts: 1 } }]);
    await expect(finish(actor, r, plan(stored.offerId!))).rejects.toThrow(); // a repeat stores nothing
    expect(await plansOf(actor)).toHaveLength(1);
  });

  it("replaces only the open plan the owner chose, and stores nothing when another one is open", async () => {
    const actor = await owner();
    const offerId = await wisuda(actor);
    expect(await store.getOpenPlan(actor, offerId)).toBeNull();
    await finish(actor, await result(actor, "1"), plan(offerId));
    const open = await store.getOpenPlan(actor, offerId);
    expect(open).toMatchObject({ version: 1, targetQty: 50, priceIdr: 22_000 });

    for (const replaces of [null, { ...open!, version: 9 }, { planId: crypto.randomUUID(), version: 1 }]) {
      const r = await result(actor, `x-${JSON.stringify(replaces)}`.slice(0, 40));
      const before = structuredClone(r);
      await expect(finish(actor, r, plan(offerId, { targetQty: 40, replaces }))).rejects.toMatchObject({ status: 409, code: "PLAN_CHANGED" });
      expect(r).toEqual(before); // so the runtime can still store its failure
      expect(await getRun(actor, r.run.runId, NOW)).toMatchObject({ status: "RUNNING" });
      await store.finishRun(scopeOf(actor), ended(r.run, "FAILED", { cards: [], events: [] }), replyTo(r.run, { status: "FAILED" }));
    }
    expect(await plansOf(actor)).toHaveLength(1);

    await finish(actor, await result(actor, "2"), plan(offerId, { targetQty: 40, replaces: open }));
    expect((await plansOf(actor)).map((p) => [p.version, p.status])).toEqual([[1, "SUPERSEDED"], [2, "DRAFT"]]);
    const drafts = await db.select().from(poDrafts).where(eq(poDrafts.outletId, actor.outletId));
    expect(drafts.map((d) => d.status).sort()).toEqual(["PENDING", "SUPERSEDED"]);

    const pending = drafts.find((d) => d.status === "PENDING")!;
    await approveDraft(db, actor, pending.id, { idempotencyKey: "approve-1", version: pending.planVersion }, NOW);
    expect(await store.getOpenPlan(actor, offerId)).toBeNull(); // an ordered plan is not open
    await finish(actor, await result(actor, "3"), plan(offerId));
    expect((await plansOf(actor)).map((p) => [p.version, p.status])).toEqual([[1, "SUPERSEDED"], [2, "EXECUTED"], [3, "DRAFT"]]);
  });

  it("calculates again: a plan that no longer holds is refused, a budget holds the draft", async () => {
    const actor = await owner();
    const offerId = await wisuda(actor);
    const oat = and(eq(inventoryItems.outletId, actor.outletId), eq(inventoryItems.name, "Susu Oat"));
    const [{ unitCostIdr }] = await db.select().from(inventoryItems).where(oat);
    await db.update(inventoryItems).set({ unitCostIdr: "900" }).where(oat);
    await expect(finish(actor, await result(actor, "1"), plan(offerId))).rejects.toMatchObject({ status: 409, code: "STALE_ACTION" });
    await db.update(inventoryItems).set({ unitCostIdr }).where(oat);
    await db.update(catalogOffers).set({ isActive: false }).where(eq(catalogOffers.id, offerId));
    await expect(finish(actor, await result(actor, "2"), plan(offerId))).rejects.toMatchObject({ status: 409 });
    await db.update(catalogOffers).set({ isActive: true }).where(eq(catalogOffers.id, offerId));
    expect(await plansOf(actor)).toEqual([]);

    const r = await result(actor, "3");
    await finish(actor, r, plan(offerId, { budgetIdr: 100_000 }));
    expect(await listDrafts(db, actor, {}, NOW)).toMatchObject([{ status: "BLOCKED" }]);
    expect(r.run.cards[2].typedPayload).toMatchObject({ status: "blocked", draftStatus: "BLOCKED" });
    expect(r.reply.text).toContain("1 draf PO tertahan: Total belanja Rp240.000 melebihi batas Rp100.000.");
  });

  it("stores no draft when the stock is enough", async () => {
    const actor = await owner();
    const r = await result(actor, "1");
    await finish(actor, r, plan(await wisuda(actor), { targetQty: 1 }));
    expect(await plansOf(actor)).toMatchObject([{ status: "READY" }]);
    expect(await listDrafts(db, actor, {}, NOW)).toEqual([]);
    expect(r.run.cards.map((c) => c.kind)).toEqual(["pricing", "stock", "PROMO_POSTER"]);
    expect(r.reply.text).toContain("tidak ada draf PO");
  });

  it("stores no plan when the reply cannot be stored", async () => {
    const actor = await owner();
    const r = await result(actor, "1");
    const [turn] = await messagesOf(r.run.conversationId);
    await expect(finish(actor, { ...r, reply: { ...r.reply, id: turn.id } }, plan(await wisuda(actor)))).rejects.toThrow(); // the id is taken
    expect(await plansOf(actor)).toEqual([]);
    expect(await listDrafts(db, actor, {}, NOW)).toEqual([]);
    await finish(actor, r, plan(await wisuda(actor)));
    expect(await plansOf(actor)).toHaveLength(1);
  });

  it("is for owners and for menus of their own outlet", async () => {
    const actor = await owner();
    const offerId = await wisuda(actor);
    const foreign = await wisuda(await owner());
    await expect(finish(actor, await result(actor, "1"), plan(foreign))).rejects.toMatchObject({ status: 404 });
    await expect(finish(actor, await result(actor, "2"), plan("paket-wisuda"))).rejects.toMatchObject({ status: 409 });
    await finish(actor, await result(actor, "3"), plan(offerId));
    const staff = (await switchDemoRole(db, actor, "STAFF")).actor;
    await expect(finish(staff, await result(staff, "4"), plan(offerId))).rejects.toThrow();
    expect(await store.getOpenPlan(staff, offerId)).toBeNull();
    expect(await store.getOpenPlan(await owner(), offerId)).toBeNull();
    expect(await store.getOpenPlan(actor, "paket-wisuda")).toBeNull();
    expect(await plansOf(actor)).toHaveLength(1);
  });
});

describe("who can use a run or a thread", () => {
  it("keeps staff, a second owner and other outlets out of a run, its thread and its id", async () => {
    const actor = await owner();
    const { run } = await begin(actor, "1");
    const staff = (await switchDemoRole(db, actor, "STAFF")).actor;
    const [user] = await db.insert(users).values({ email: `second-${actor.outletId}@demo.invalid`, name: "Pemilik kedua", passwordHash: "!" }).returning();
    await db.insert(memberships).values({ userId: user.id, workspaceId: actor.workspaceId, outletId: actor.outletId, role: "OWNER" });
    for (const other of [staff, { ...actor, userId: user.id }, await owner()]) {
      expect(await getRun(other, run.runId, NOW)).toBeNull();
      expect(await store.getConversation(scopeOf(other), run.conversationId)).toBeNull();
      await expect(store.finishRun(scopeOf(other), ended(run, "COMPLETED"), null)).rejects.toThrow();
      expect(await tryBegin(other, "2", "Lanjut", { conversationId: run.conversationId })).toEqual({ status: "NOT_FOUND" });
      expect(await hits(`ai.run:user:${other.userId}`)).toBe(0); // a refused message costs nothing
      const own = await begin(other, "1"); // the same id is another message here
      expect(own.isNew).toBe(true);
      expect(own.run.conversationId).not.toBe(run.conversationId);
    }
    const threads = await db.select().from(chatConversations).where(eq(chatConversations.userId, staff.userId));
    expect(threads.map((t) => [t.route, t.source])).toEqual([["STAFF", "AI"]]);
    expect(await getRun(actor, "not-an-id", NOW)).toBeNull();
    expect(await store.getConversation(scopeOf(actor), "not-an-id")).toBeNull();
    expect(await tryBegin(actor, "3", "Lanjut", { conversationId: "not-an-id" })).toEqual({ status: "NOT_FOUND" });
  });
});

describe("quota of AI runs", () => {
  it("allows 15 in any hour, says when the next one is possible, and stores nothing of a refused one", async () => {
    const actor = await owner();
    for (let i = 0; i < RUN_LIMIT; i++) await begin(actor, `m-${i}`, "Cek stok susu", { at: later(i * 60_000) });
    const limited = { status: "RATE_LIMITED", retryAt: later(RUN_WINDOW_MS).toISOString() };
    expect(await tryBegin(actor, "late", "Cek stok susu", { at: later(20 * 60_000) })).toEqual(limited);
    expect(await runsOf(actor)).toHaveLength(RUN_LIMIT);
    expect(await db.select().from(chatConversations).where(eq(chatConversations.outletId, actor.outletId))).toHaveLength(RUN_LIMIT);
    // A repeat of an accepted message still gets its run; the first place comes free after exactly one hour.
    expect((await begin(actor, "m-3", "Cek stok susu", { at: later(21 * 60_000) })).isNew).toBe(false);
    expect(await tryBegin(actor, "late", "Cek stok susu", { at: later(RUN_WINDOW_MS - 1) })).toEqual(limited);
    expect((await begin(actor, "late", "Cek stok susu", { at: later(RUN_WINDOW_MS) })).isNew).toBe(true);
  });

  it("does not start again after Reset demo or a change of role, and leaves other addresses alone", async () => {
    let actor = await owner();
    const address = "203.0.113.7";
    for (let i = 0; i < RUN_LIMIT; i++) await begin(actor, `m-${i}`, "Cek stok susu", { address });
    const staff = (await switchDemoRole(db, actor, "STAFF")).actor;
    expect(await tryBegin(staff, "x", "Cek stok susu", { address })).toMatchObject({ status: "RATE_LIMITED" });
    actor = (await resetDemo(db, actor, NOW)).actor;
    expect(await tryBegin(actor, "x", "Cek stok susu", { address })).toMatchObject({ status: "RATE_LIMITED" });
    expect(await hits(`ai.run:user:${actor.userId}`)).toBe(0); // refused for the address, so not counted for the person
    expect((await begin(actor, "x", "Cek stok susu", { address: "203.0.113.8" })).isNew).toBe(true);
  });

  it("waits for the last of two full limits, and counts the user when no buckets are given", async () => {
    const actor = await owner();
    const address = "203.0.113.9";
    const other = await owner();
    for (let i = 0; i < RUN_LIMIT; i++) {
      await begin(other, `o-${i}`, "Cek stok susu", { address, at: later(60_000) });
      await store.beginRun(scopeOf(actor), { clientMessageId: `m-${i}`, conversationId: null, text: "Cek", payload: i, now: NOW });
    }
    expect(await tryBegin(actor, "x", "Cek stok susu", { address, at: later(120_000) })).toEqual({ status: "RATE_LIMITED", retryAt: later(RUN_WINDOW_MS + 60_000).toISOString() });
    expect(await tryBegin(actor, "x", "Cek stok susu", { at: later(120_000) })).toEqual({ status: "RATE_LIMITED", retryAt: later(RUN_WINDOW_MS).toISOString() });
  });

  it("stores an address only as a hash, counts a real account per person, and is cleaned up after an hour", async () => {
    const actor = await owner();
    const buckets = runBuckets(actor, from("198.51.100.4, 10.0.0.1"));
    expect(buckets).toEqual([`ai.run:user:${actor.userId}`, expect.stringMatching(/^ai\.run:ip:[0-9a-f]{64}$/)]);
    expect(runBuckets(actor, from("198.51.100.4"))).toEqual(buckets);
    expect(runBuckets({ ...actor, isDemo: false }, from("198.51.100.4"))).toHaveLength(1);
    await begin(actor, "1");
    await purgeExpiredDemos(db, later(RUN_WINDOW_MS - 1));
    expect(await hits(`ai.run:user:${actor.userId}`)).toBe(1);
    await purgeExpiredDemos(db, later(RUN_WINDOW_MS));
    expect(await hits(`ai.run:user:${actor.userId}`)).toBe(0);
  });
});
