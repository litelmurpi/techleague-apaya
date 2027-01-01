import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { agentRuns, chatConversations, chatMessages, idempotencyRecords, rateLimits } from "@/db/schema";
import type { Database } from "@/db/types";
import { createRunStore, RUN_LEASE_MS } from "./agent-runs";
import { listDrafts } from "./approvals";
import { listAiChat } from "./ai-history";
import { listChat } from "./chat-history";
import { deleteConversation, getConversation, listConversations, updateConversation } from "./conversations";
import { createDemoSession, switchDemoRole } from "./demo";
import { createHandlers } from "./handlers";
import { runHqChat } from "./hq-chat";
import { userBucket } from "./rate-limit";
import { sessionCookieHeader, signSession, type ActorScope } from "./session";

const NOW = new Date("2026-12-30T03:00:00.000Z");
const later = (s: number) => new Date(NOW.getTime() + s * 1000);
let db: Database;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  db = await createPgliteDb();
});

const owner = async () => (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor;
const scopeOf = (a: ActorScope) => ({ workspaceId: a.workspaceId, outletId: a.outletId, actorId: a.userId, actorRole: a.role });
/** One AI turn, finished unless `running`. */
async function ask(actor: ActorScope, text: string, at = NOW, more: { conversationId?: string; running?: boolean } = {}) {
  const store = createRunStore(db);
  const conversationId = more.conversationId ?? null;
  const begun = await store.beginRun(scopeOf(actor), { clientMessageId: text, conversationId, text, payload: { text, conversationId }, now: at });
  if (!("run" in begun)) throw new Error(begun.status);
  const { run } = begun;
  if (!more.running) {
    const end = new Date(at.getTime() + 1000).toISOString();
    await store.finishRun(scopeOf(actor), { ...run, status: "COMPLETED", finishedAt: end }, { id: crypto.randomUUID(), runId: run.runId, agent: actor.role === "STAFF" ? "STAFF" : "HQ", text: "Jawaban", status: "COMPLETED", createdAt: end, cards: [], resultRefs: [] });
  }
  return run.conversationId;
}
const say = (actor: ActorScope, key: string, message: string, route = "HQ", at = NOW) => runHqChat(db, actor, { clientMessageId: key, message, route }, at);
const titles = async (actor: ActorScope) => (await listConversations(db, actor)).map((c) => c.title);

describe("chat conversations", () => {
  it("lists AI and rule-based threads by last message, named after the first one", async () => {
    const actor = await owner();
    expect(await listConversations(db, actor)).toEqual([]);
    const first = await ask(actor, "Cek stok susu");
    await say(actor, "1", "Berapa stok untuk 50 Paket Wisuda harga Rp22.000?", "OPS", later(10));
    expect(await listConversations(db, actor)).toMatchObject([
      { source: "RULES", route: "OPS", title: "Berapa stok untuk 50 Paket Wisuda harga Rp22.000?" },
      { id: first, source: "AI", route: "HQ", title: "Cek stok susu", isRenamed: false, isPinned: false, lastMessageAt: later(1).toISOString() },
    ]);
    await ask(actor, "Lalu susu oat?", later(20), { conversationId: first });
    expect(await titles(actor)).toEqual(["Cek stok susu", "Berapa stok untuk 50 Paket Wisuda harga Rp22.000?"]);
  });

  it("opens an old conversation that the page no longer loads, AI or not", async () => {
    const actor = await owner();
    const ai = await ask(actor, "Percakapan lama");
    await ask(actor, "Lanjutannya", later(5), { conversationId: ai });
    await say(actor, "1", "Berapa stok untuk 50 Paket Wisuda harga Rp22.000?", "OPS", later(10));
    const rules = (await listConversations(db, actor)).find((c) => c.source === "RULES")!;
    // 200 newer messages of each kind push both out of what the page loads.
    const newer = async (source: string, route: string, runId: string) => {
      const [thread] = await db.insert(chatConversations).values({ outletId: actor.outletId, userId: actor.userId, route, source }).returning();
      await db.insert(chatMessages).values(Array.from({ length: 200 }, (_, i) => ({ conversationId: thread.id, runId, agent: null, text: `Baru ${i}`, contentJson: {}, createdAt: later(60) })));
    };
    const [run] = await db.select().from(agentRuns).where(eq(agentRuns.conversationId, ai));
    await newer("AI", "HQ", run.id);
    await newer("RULES", "FINANCE", crypto.randomUUID());
    expect((await listAiChat(db, actor, later(61))).some((m) => m.ai?.conversationId === ai)).toBe(false);
    expect((await listChat(db, actor)).some((m) => m.route === "OPS")).toBe(false);

    const opened = await getConversation(db, actor, ai, later(61));
    expect(opened).toMatchObject({ id: ai, source: "AI", title: "Percakapan lama" });
    expect(opened.messages.map((m) => m.text)).toEqual(["Percakapan lama", "Jawaban", "Lanjutannya", "Jawaban"]);
    expect(opened.messages.every((m) => m.ai?.conversationId === ai)).toBe(true);
    const ops = await getConversation(db, actor, rules.id, later(61));
    expect(ops.messages.map((m) => [m.role, m.route])).toEqual([["user", "OPS"], ["agent", "OPS"]]);
  });

  it("pins and renames separately, and an empty name brings the first message back", async () => {
    const actor = await owner();
    const old = await ask(actor, "Lama");
    await ask(actor, "Baru", later(10));
    expect(await updateConversation(db, actor, old, { pinned: true })).toMatchObject({ isPinned: true, title: "Lama" });
    expect(await updateConversation(db, actor, old, { title: "  Modal wisuda " })).toMatchObject({ isPinned: true, isRenamed: true, title: "Modal wisuda", lastMessageAt: later(1).toISOString() });
    expect(await titles(actor)).toEqual(["Modal wisuda", "Baru"]);
    expect(await updateConversation(db, actor, old, { title: " " })).toMatchObject({ isPinned: true, isRenamed: false, title: "Lama" });
    await updateConversation(db, actor, old, { pinned: false });
    expect(await titles(actor)).toEqual(["Baru", "Lama"]);
    for (const bad of [{}, { title: 5 }, { title: "a".repeat(121) }, { pinned: "ya" }]) await expect(updateConversation(db, actor, old, bad)).rejects.toMatchObject({ status: 400 });
  });

  it("deletes the messages and runs, and gives no quota back", async () => {
    const actor = await owner();
    const id = await ask(actor, "Hapus aku");
    await ask(actor, "Simpan aku", later(5));
    await deleteConversation(db, actor, id, later(10));
    expect(await titles(actor)).toEqual(["Simpan aku"]);
    expect(await db.$count(chatMessages, eq(chatMessages.conversationId, id))).toBe(0);
    expect(await db.$count(agentRuns, eq(agentRuns.conversationId, id))).toBe(0);
    const [quota] = await db.select().from(rateLimits).where(eq(rateLimits.bucket, userBucket(actor.userId)));
    expect(quota.hitsJson).toHaveLength(2);
    await expect(deleteConversation(db, actor, id, later(11))).rejects.toMatchObject({ status: 404 });
  });

  it("starts no new run for a late retry of a deleted conversation", async () => {
    const actor = await owner(), other = await owner(), store = createRunStore(db);
    const id = await ask(actor, "rahasia");
    await ask(actor, "lanjutan", later(5), { conversationId: id });
    await deleteConversation(db, actor, id, later(10));
    const retry = (who: ActorScope, clientMessageId: string, text: string, conversationId: string | null = null) =>
      store.beginRun(scopeOf(who), { clientMessageId, conversationId, text, payload: { text, conversationId }, now: later(20) });

    expect(await retry(actor, "rahasia", "rahasia")).toEqual({ status: "NOT_FOUND" });
    expect(await retry(actor, "lanjutan", "lanjutan", id)).toEqual({ status: "NOT_FOUND" });
    expect(await retry(actor, "rahasia", "isi lain")).toEqual({ status: "IDEMPOTENCY_CONFLICT" });
    expect(await listConversations(db, actor)).toEqual([]);
    expect(await db.$count(agentRuns, eq(agentRuns.outletId, actor.outletId))).toBe(0);
    const [quota] = await db.select().from(rateLimits).where(eq(rateLimits.bucket, userBucket(actor.userId)));
    expect(quota.hitsJson).toHaveLength(2); // the two first attempts only

    const kept = await db.select().from(idempotencyRecords).where(and(eq(idempotencyRecords.outletId, actor.outletId), eq(idempotencyRecords.scope, `ai.chat.deleted:${actor.userId}`)));
    expect(kept.map((r) => r.responseJson)).toEqual([{}, {}]); // nothing that was said
    expect(await retry(actor, "baru", "rahasia")).toMatchObject({ isNew: true }); // asking it again on purpose works
    expect(await retry(other, "rahasia", "rahasia")).toMatchObject({ isNew: true });
  });

  it("waits for a run that is still answering, but not for one whose server is gone", async () => {
    const actor = await owner();
    const id = await ask(actor, "Masih jalan", NOW, { running: true });
    await expect(deleteConversation(db, actor, id, later(1))).rejects.toMatchObject({ status: 409, code: "RUN_ACTIVE" });
    expect(await titles(actor)).toEqual(["Masih jalan"]);
    await deleteConversation(db, actor, id, new Date(NOW.getTime() + RUN_LEASE_MS));
    expect(await titles(actor)).toEqual([]);
  });

  it("keeps the drafts of a deleted rule-based thread, and a retry neither shows the text nor stores a plan again", async () => {
    const actor = await owner();
    const promo = "Siapkan 50 Paket Wisuda harga Rp22.000.";
    await say(actor, "1", promo);
    await say(actor, "2", "Berapa stok untuk 50 Paket Wisuda harga Rp22.000?", "OPS", later(5));
    const drafts = await listDrafts(db, actor, {}, NOW);
    expect(drafts.length).toBeGreaterThan(0);
    const hq = (await listConversations(db, actor)).find((c) => c.route === "HQ")!;
    await deleteConversation(db, actor, hq.id, later(10));

    expect((await listChat(db, actor)).map((m) => m.route)).toEqual(["OPS", "OPS"]);
    expect(await listDrafts(db, actor, {}, NOW)).toEqual(drafts);
    const kept = await db.select().from(idempotencyRecords).where(and(eq(idempotencyRecords.outletId, actor.outletId), eq(idempotencyRecords.scope, `hq.chat:${actor.userId}`)));
    expect(kept.map((r) => (r.responseJson as { messages: unknown[] }).messages.length).sort()).toEqual([0, 2]);
    expect(await say(actor, "1", promo, "HQ", later(11))).toMatchObject({ replayed: true, messages: [] });
    expect(await listDrafts(db, actor, {}, NOW)).toEqual(drafts);
    await say(actor, "3", promo, "HQ", later(12)); // the agent starts a new thread
    expect(await listConversations(db, actor)).toHaveLength(2);
  });

  it("is private per person, role and outlet", async () => {
    const actor = await owner();
    const id = await ask(actor, "Rahasia");
    const staff = (await switchDemoRole(db, actor, "STAFF")).actor;
    const staffThread = await ask(staff, "Tugasku apa?", later(2));
    const colleague: ActorScope = { ...actor, userId: crypto.randomUUID() };

    expect(await titles(staff)).toEqual(["Tugasku apa?"]);
    for (const other of [staff, colleague, await owner()]) {
      if (other !== staff) expect(await listConversations(db, other)).toEqual([]);
      await expect(getConversation(db, other, id, later(5))).rejects.toMatchObject({ status: 404 });
      await expect(updateConversation(db, other, id, { pinned: true })).rejects.toMatchObject({ status: 404 });
      await expect(deleteConversation(db, other, id, later(5))).rejects.toMatchObject({ status: 404 });
    }
    await expect(deleteConversation(db, { ...staff, role: "OWNER" }, staffThread, later(5))).rejects.toMatchObject({ status: 404 });
    expect(await db.$count(chatConversations, eq(chatConversations.id, id))).toBe(1);
  });

  it("answers over HTTP, and refuses no session, a bad id and another site", async () => {
    const actor = await owner();
    const id = await ask(actor, "Lewat HTTP");
    const h = createHandlers(async () => db);
    const cookie = sessionCookieHeader(await signSession({ uid: actor.userId, wid: actor.workspaceId, oid: actor.outletId })).split(";")[0];
    const call = (method: string, body?: unknown, headers: Record<string, string> = { cookie }) =>
      new Request("http://localhost/api/chat/conversations", { method, headers: { "content-type": "application/json", origin: "http://localhost", host: "localhost", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    expect((await h.conversationsList(call("GET", undefined, {}))).status).toBe(401);
    expect((await h.conversationRead(call("GET", undefined, {}), { id })).status).toBe(401);
    expect((await h.conversationRead(call("GET"), { id: "bukan-uuid" })).status).toBe(404);
    expect((await (await h.conversationRead(call("GET"), { id })).json()).data).toMatchObject({ id, messages: [{ role: "user", text: "Lewat HTTP" }, { role: "agent" }] });
    expect((await h.conversationUpdate(call("PATCH", { pinned: true }), { id: "bukan-uuid" })).status).toBe(404);
    expect((await h.conversationDelete(call("DELETE", undefined, { cookie, origin: "https://jahat.test" }), { id })).status).toBe(403);
    expect((await (await h.conversationUpdate(call("PATCH", { title: "Baru" }), { id })).json()).data).toMatchObject({ id, title: "Baru" });
    expect((await (await h.conversationsList(call("GET"))).json()).data).toMatchObject({ items: [{ id, title: "Baru" }], nextCursor: null });
    expect((await (await h.conversationDelete(call("DELETE"), { id })).json()).data).toEqual({ id, deleted: true });
  });
});
