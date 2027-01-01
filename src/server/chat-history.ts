import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { chatConversations, chatMessages } from "@/db/schema";
import type { Database, Tx } from "@/db/types";
import type { ChatMessage, Route } from "@/lib/workspace-model";
import { forbidden } from "./errors";
import type { ActorScope } from "./session";

/** shortcut: the newest messages over all threads. Add paging per thread when an outlet outgrows it. */
const MAX_MESSAGES = 200;

/** The thread of this owner with one agent. Call it under the outlet lock, like every chat turn. */
async function threadOf(tx: Tx, actor: ActorScope, route: Route, now: Date): Promise<string> {
  const thread = { outletId: actor.outletId, userId: actor.userId, route, source: "RULES" };
  const [known] = await tx
    .select({ id: chatConversations.id })
    .from(chatConversations)
    .where(and(eq(chatConversations.outletId, thread.outletId), eq(chatConversations.userId, thread.userId), eq(chatConversations.route, route), eq(chatConversations.source, thread.source)));
  if (known) return known.id;
  const [created] = await tx.insert(chatConversations).values({ ...thread, createdAt: now }).returning({ id: chatConversations.id });
  return created.id;
}

/** Stores one turn (the owner's message and the reply) in the transaction that stores its plan. */
export async function saveTurn(tx: Tx, actor: ActorScope, turn: ChatMessage[], now: Date): Promise<void> {
  if (turn.length === 0) return;
  const conversationId = await threadOf(tx, actor, turn[0].route, now);
  const runId = randomUUID();
  await tx.insert(chatMessages).values(
    turn.map((m) => ({
      id: m.id,
      conversationId,
      runId,
      agent: m.role === "agent" ? m.route : null,
      text: m.text,
      status: m.status ?? null,
      contentJson: { steps: m.steps, cards: m.cards },
      createdAt: new Date(m.at),
    }))
  );
}

/** What this owner and the agents said, oldest first. Nobody else reads it, not even another owner of the outlet. `conversationId` keeps to one thread. */
export async function listChat(db: Database, actor: ActorScope, conversationId?: string): Promise<ChatMessage[]> {
  if (actor.role !== "OWNER") throw forbidden();
  const rows = await db
    .select({ message: chatMessages, route: chatConversations.route })
    .from(chatMessages)
    .innerJoin(chatConversations, eq(chatMessages.conversationId, chatConversations.id))
    .where(and(eq(chatConversations.outletId, actor.outletId), eq(chatConversations.userId, actor.userId), eq(chatConversations.source, "RULES"), conversationId ? eq(chatConversations.id, conversationId) : undefined))
    .orderBy(desc(chatMessages.seq))
    .limit(MAX_MESSAGES);
  return rows.reverse().map(({ message: m, route }) => ({
    id: m.id,
    role: m.agent ? "agent" : "user",
    route: route as Route,
    text: m.text,
    at: m.createdAt.getTime(),
    ...(m.status ? { status: m.status as ChatMessage["status"] } : {}),
    ...(m.contentJson as Pick<ChatMessage, "steps" | "cards">),
  }));
}
