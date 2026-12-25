import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { agentRuns, chatConversations, chatMessages, memberships, rateLimits, users } from "@/db/schema";
import type { Database } from "@/db/types";
import { beginRun, getRun, RUN_LEASE_MS } from "./agent-runs";
import { listChat } from "./chat-history";
import { createDemoSession, purgeExpiredDemos, resetDemo, switchDemoRole } from "./demo";
import { fail } from "./http";
import { RUN_LIMIT, RUN_WINDOW_MS, runBuckets } from "./rate-limit";
import type { ActorScope } from "./session";

let db: Database;
beforeAll(async () => {
  db = await createPgliteDb();
});

const NOW = new Date("2026-12-25T03:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const owner = async () => (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor;
const from = (address?: string) => new Request("http://test/api/chat", { headers: address ? { "x-forwarded-for": address } : {} });
const begin = (actor: ActorScope, id: string, message = "Cek stok susu", more: { conversationId?: unknown; at?: Date; address?: string } = {}) =>
  beginRun(db, actor, { clientMessageId: id, conversationId: more.conversationId, text: message, payload: { message, conversationId: more.conversationId ?? null }, buckets: runBuckets(actor, from(more.address)) }, more.at ?? NOW);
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
    await expect(begin(actor, "1", "Pesan lain")).rejects.toMatchObject({ status: 409, code: "IDEMPOTENCY_CONFLICT" });
    expect(await runsOf(actor)).toHaveLength(1);
    expect(await hits(`ai.run:user:${actor.userId}`)).toBe(1);
  });

  it("replays the stored events of a finished run", async () => {
    const actor = await owner();
    const { run } = await begin(actor, "1");
    const events = [{ type: "run.finished", status: "COMPLETED", messageId: "m", resultRefs: [], runId: run.runId, seq: 0, createdAt: NOW.toISOString() }];
    await db.update(agentRuns).set({ status: "COMPLETED", eventsJson: events, finishedAt: later(9) }).where(eq(agentRuns.id, run.runId));
    const again = await begin(actor, "1", "Cek stok susu", { at: later(RUN_LEASE_MS * 5) });
    expect(again).toMatchObject({ isNew: false, run: { status: "COMPLETED", events } });
  });

  it("ends a run whose server is gone as FAILED, once, with an answer in the thread", async () => {
    const actor = await owner();
    const { run } = await begin(actor, "1");
    expect(await getRun(db, actor, run.runId, later(RUN_LEASE_MS - 1))).toMatchObject({ status: "RUNNING" });
    const failed = await begin(actor, "1", "Cek stok susu", { at: later(RUN_LEASE_MS) });
    expect(failed).toMatchObject({ isNew: false, run: { status: "FAILED", finishedAt: later(RUN_LEASE_MS).toISOString() } });
    expect(failed.run.events.map((e) => [e.seq, e.type])).toEqual([[0, "run.started"], [1, "message.delta"], [2, "run.error"], [3, "run.finished"]]);
    expect(await getRun(db, actor, run.runId, later(RUN_LEASE_MS * 2))).toEqual(failed.run);
    expect((await messagesOf(run.conversationId)).map((m) => [m.agent, m.status])).toEqual([[null, "COMPLETED"], ["HQ", "FAILED"]]);

    // A reload finds it too, without a retry.
    const other = await begin(actor, "2");
    expect(await getRun(db, actor, other.run.runId, later(RUN_LEASE_MS))).toMatchObject({ status: "FAILED" });
  });

  it("refuses an empty or too long message and stores nothing", async () => {
    const actor = await owner();
    for (const text of ["  ", "a".repeat(501)]) await expect(begin(actor, "1", text)).rejects.toMatchObject({ status: 400 });
    await expect(begin(actor, "")).rejects.toMatchObject({ status: 400 });
    expect(await runsOf(actor)).toEqual([]);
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
      expect(await getRun(db, other, run.runId, NOW)).toBeNull();
      await expect(begin(other, "2", "Lanjut", { conversationId: run.conversationId })).rejects.toMatchObject({ status: 404 });
      expect(await hits(`ai.run:user:${other.userId}`)).toBe(0); // a refused message costs nothing
      const own = await begin(other, "1"); // the same id is another message here
      expect(own.isNew).toBe(true);
      expect(own.run.conversationId).not.toBe(run.conversationId);
    }
    const threads = await db.select().from(chatConversations).where(eq(chatConversations.userId, staff.userId));
    expect(threads.map((t) => [t.route, t.source])).toEqual([["STAFF", "AI"]]);
    expect(await getRun(db, actor, "not-an-id", NOW)).toBeNull();
    await expect(begin(actor, "3", "Lanjut", { conversationId: "not-an-id" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("quota of AI runs", () => {
  it("allows 15 in any hour, says when the next one is possible, and stores nothing of a refused one", async () => {
    const actor = await owner();
    for (let i = 0; i < RUN_LIMIT; i++) await begin(actor, `m-${i}`, "Cek stok susu", { at: later(i * 60_000) });
    const refused = await begin(actor, "late", "Cek stok susu", { at: later(20 * 60_000) }).catch((e: unknown) => e);
    const response = fail(refused, "rid");
    expect(response.status).toBe(429);
    expect((await response.json()).error).toMatchObject({ code: "RATE_LIMITED", retryAt: later(RUN_WINDOW_MS).toISOString() });
    expect(await runsOf(actor)).toHaveLength(RUN_LIMIT);
    expect(await db.select().from(chatConversations).where(eq(chatConversations.outletId, actor.outletId))).toHaveLength(RUN_LIMIT);
    // A repeat of an accepted message still gets its run; the first place comes free after exactly one hour.
    expect((await begin(actor, "m-3", "Cek stok susu", { at: later(21 * 60_000) })).isNew).toBe(false);
    await expect(begin(actor, "late", "Cek stok susu", { at: later(RUN_WINDOW_MS - 1) })).rejects.toMatchObject({ status: 429 });
    expect((await begin(actor, "late", "Cek stok susu", { at: later(RUN_WINDOW_MS) })).isNew).toBe(true);
  });

  it("does not start again after Reset demo or a change of role, and leaves other addresses alone", async () => {
    let actor = await owner();
    const address = "203.0.113.7";
    for (let i = 0; i < RUN_LIMIT; i++) await begin(actor, `m-${i}`, "Cek stok susu", { address });
    const staff = (await switchDemoRole(db, actor, "STAFF")).actor;
    await expect(begin(staff, "x", "Cek stok susu", { address })).rejects.toMatchObject({ status: 429 });
    actor = (await resetDemo(db, actor, NOW)).actor;
    await expect(begin(actor, "x", "Cek stok susu", { address })).rejects.toMatchObject({ status: 429 });
    expect(await hits(`ai.run:user:${actor.userId}`)).toBe(0); // the refusal of the address rolls the person back as well
    expect((await begin(actor, "x", "Cek stok susu", { address: "203.0.113.8" })).isNew).toBe(true);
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
