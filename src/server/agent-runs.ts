import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { agentRuns, chatConversations, chatMessages, outlets } from "@/db/schema";
import type { Database, Tx } from "@/db/types";
import type { ChatEvent, RunStatus } from "@/lib/ai/chat-service";
import { ApiError, notFound } from "./errors";
import { takeQuota } from "./rate-limit";
import type { ActorScope } from "./session";
import { hashRequest, idempotencyConflict, isUuid, requireIdempotencyKey } from "./validate";

// The stored side of `/api/chat` (Ilyas): a run is reserved here before any model is called.

/** Proposed, needs Ilyas: `/api/chat` may take 60 seconds, so a run without a result after two minutes has lost its server. */
export const RUN_LEASE_MS = 2 * 60 * 1000;

type RunRow = typeof agentRuns.$inferSelect;
export type AgentRun = {
  runId: string;
  conversationId: string;
  status: RunStatus;
  events: ChatEvent[];
  createdAt: string;
  finishedAt: string | null;
};

export type BeginRunInput = {
  clientMessageId: unknown;
  /** Null or absent starts a new conversation. */
  conversationId?: unknown;
  /** What the thread shows for the user's turn: the message, or the price that was picked. */
  text: string;
  /** The parsed request. The same id with another payload is refused. */
  payload: unknown;
  /** From `runBuckets`. */
  buckets: string[];
};

const toRun = (row: RunRow): AgentRun => ({
  runId: row.id,
  conversationId: row.conversationId,
  status: row.status as RunStatus,
  events: row.eventsJson as ChatEvent[],
  createdAt: row.createdAt.toISOString(),
  finishedAt: row.finishedAt?.toISOString() ?? null,
});

const lockOutlet = (tx: Tx, actor: ActorScope) => tx.select({ id: outlets.id }).from(outlets).where(eq(outlets.id, actor.outletId)).for("update");

/** Only runs of this person in this role: anything else is the same as absent. */
const ownRun = (actor: ActorScope) => and(eq(agentRuns.outletId, actor.outletId), eq(agentRuns.userId, actor.userId), eq(agentRuns.role, actor.role));

/** A run whose server is gone ends as FAILED, with a reply and events, so a retry or a reload gets an answer. Needs the outlet lock. */
async function settle(tx: Tx, row: RunRow, now: Date): Promise<RunRow> {
  if (row.status !== "RUNNING" || row.leaseUntil > now) return row;
  const messageId = randomUUID();
  const agent = row.role === "STAFF" ? "STAFF" : "HQ";
  const text = "Permintaan ini terhenti sebelum selesai. Tidak ada rencana atau draf yang disimpan. Silakan kirim lagi.";
  const stamp = { runId: row.id, createdAt: now.toISOString() };
  const events: ChatEvent[] = [
    { type: "run.started", conversationId: row.conversationId, status: "RUNNING", ...stamp, seq: 0 },
    { type: "message.delta", messageId, agent, textDelta: text, ...stamp, seq: 1 },
    { type: "run.error", code: "RUN_TIMEOUT", message: "Run stopped before completion.", ...stamp, seq: 2 },
    { type: "run.finished", status: "FAILED", messageId, resultRefs: [], ...stamp, seq: 3 },
  ];
  await tx.insert(chatMessages).values({ id: messageId, conversationId: row.conversationId, runId: row.id, agent, text, status: "FAILED", contentJson: { cards: [], resultRefs: [] }, createdAt: now });
  const [failed] = await tx.update(agentRuns).set({ status: "FAILED", finishedAt: now, eventsJson: events }).where(eq(agentRuns.id, row.id)).returning();
  return failed;
}

async function conversationFor(tx: Tx, actor: ActorScope, id: unknown, now: Date): Promise<string> {
  const thread = { outletId: actor.outletId, userId: actor.userId, route: actor.role === "STAFF" ? "STAFF" : "HQ", source: "AI" };
  if (id === null || id === undefined) {
    const [created] = await tx.insert(chatConversations).values({ ...thread, createdAt: now }).returning({ id: chatConversations.id });
    return created.id;
  }
  const [known] = isUuid(id)
    ? await tx
        .select({ id: chatConversations.id })
        .from(chatConversations)
        .where(and(eq(chatConversations.id, id as string), eq(chatConversations.outletId, thread.outletId), eq(chatConversations.userId, thread.userId), eq(chatConversations.route, thread.route), eq(chatConversations.source, thread.source)))
    : [];
  if (!known) throw notFound("Percakapan");
  return known.id;
}

/**
 * Reserves a run in one short transaction, before any model is called: the id, the user's turn and the quota are stored
 * together or not at all. Only `isNew: true` may call a model. The same id and payload gives the run that exists, at no
 * cost to the quota: still RUNNING, or finished with the events to replay. The same id with another payload is 409.
 */
export async function beginRun(db: Database, actor: ActorScope, input: BeginRunInput, now = new Date()): Promise<{ run: AgentRun; isNew: boolean }> {
  const clientMessageId = requireIdempotencyKey(input.clientMessageId, "clientMessageId");
  const text = input.text.trim();
  if (!text || text.length > 500) throw new ApiError(400, "INVALID_INPUT", "Pesan harus 1 sampai 500 karakter.", { fieldErrors: { message: "1-500 karakter." } });
  const requestHash = hashRequest([actor.role, input.payload]);

  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor);
    const [known] = await tx
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.outletId, actor.outletId), eq(agentRuns.userId, actor.userId), eq(agentRuns.clientMessageId, clientMessageId)));
    if (known) {
      if (known.requestHash !== requestHash) throw idempotencyConflict();
      return { run: toRun(await settle(tx, known, now)), isNew: false };
    }
    const conversationId = await conversationFor(tx, actor, input.conversationId, now);
    await takeQuota(tx, input.buckets, now);
    const [run] = await tx
      .insert(agentRuns)
      .values({
        outletId: actor.outletId,
        conversationId,
        userId: actor.userId,
        role: actor.role,
        clientMessageId,
        requestHash,
        prompt: text,
        leaseUntil: new Date(now.getTime() + RUN_LEASE_MS),
        createdAt: now,
      })
      .returning();
    await tx.insert(chatMessages).values({ conversationId, runId: run.id, text, status: "COMPLETED", contentJson: { cards: [], resultRefs: [] }, createdAt: now });
    return { run: toRun(run), isNew: true };
  });
}

/** One run of this person, for a reconnect or a reload; null when it is not theirs. */
export async function getRun(db: Database, actor: ActorScope, runId: string, now = new Date()): Promise<AgentRun | null> {
  if (!isUuid(runId)) return null;
  const mine = and(eq(agentRuns.id, runId), ownRun(actor));
  const [row] = await db.select().from(agentRuns).where(mine);
  if (!row || row.status !== "RUNNING" || row.leaseUntil > now) return row ? toRun(row) : null;
  return db.transaction(async (tx) => {
    await lockOutlet(tx, actor);
    const [current] = await tx.select().from(agentRuns).where(mine);
    return current ? toRun(await settle(tx, current, now)) : null;
  });
}
