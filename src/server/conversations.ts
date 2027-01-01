import { and, asc, desc, eq, gt, inArray, isNull, max, ne, sql } from "drizzle-orm";
import { agentRuns, chatConversations, chatMessages, idempotencyRecords } from "@/db/schema";
import type { Database, Executor } from "@/db/types";
import type { Conversation, ConversationDetail } from "@/lib/conversation-view";
import { keepDeletedRuns } from "./agent-runs";
import { listAiChat } from "./ai-history";
import { listChat } from "./chat-history";
import { ApiError, notFound } from "./errors";
import type { ActorScope } from "./session";
import { lockOutlet } from "./stock";
import { isUuid } from "./validate";

/** shortcut: the pinned and then the newest ones. Add paging when somebody outgrows it. */
const MAX_CONVERSATIONS = 200;
const MAX_TITLE = 120;

/** Conversations are private: only this person's, and in the staff role never those with owner figures. */
const mine = (actor: ActorScope) =>
  and(
    eq(chatConversations.outletId, actor.outletId),
    eq(chatConversations.userId, actor.userId),
    (actor.role === "STAFF" ? eq : ne)(chatConversations.route, "STAFF")
  );
const one = (actor: ActorScope, id: string) => {
  if (!isUuid(id)) throw notFound("Percakapan");
  return and(mine(actor), eq(chatConversations.id, id));
};

async function read(ex: Executor, where: ReturnType<typeof and>): Promise<Conversation[]> {
  // Both look only at the messages of these conversations, never at those of other outlets.
  const ofThese = inArray(chatMessages.conversationId, ex.select({ id: chatConversations.id }).from(chatConversations).where(where));
  const last = ex.select({ id: chatMessages.conversationId, at: max(chatMessages.createdAt).as("last_at") }).from(chatMessages).where(ofThese).groupBy(chatMessages.conversationId).as("last");
  const first = ex
    .selectDistinctOn([chatMessages.conversationId], { id: chatMessages.conversationId, text: chatMessages.text })
    .from(chatMessages)
    .where(and(ofThese, isNull(chatMessages.agent)))
    .orderBy(chatMessages.conversationId, asc(chatMessages.seq))
    .as("first");
  const rows = await ex
    .select({ thread: chatConversations, lastAt: last.at, firstText: first.text })
    .from(chatConversations)
    .innerJoin(last, eq(last.id, chatConversations.id))
    .leftJoin(first, eq(first.id, chatConversations.id))
    .where(where)
    .orderBy(sql`${chatConversations.pinnedAt} is null`, desc(last.at), chatConversations.id)
    .limit(MAX_CONVERSATIONS);
  return rows.map(({ thread, lastAt, firstText }) => ({
    id: thread.id,
    route: thread.route as Conversation["route"],
    source: thread.source as Conversation["source"],
    title: thread.title ?? (firstText ?? "Percakapan").slice(0, MAX_TITLE),
    isRenamed: thread.title !== null,
    isPinned: thread.pinnedAt !== null,
    lastMessageAt: (lastAt ?? thread.createdAt).toISOString(),
  }));
}

/** The conversations of this person in this role: pinned first, then by their last message. */
export const listConversations = (db: Database, actor: ActorScope) => read(db, mine(actor));

/** One conversation with its newest messages, in the shape of `GET /api/plans/chat`, however old it is. */
export async function getConversation(db: Database, actor: ActorScope, id: string, now = new Date()): Promise<ConversationDetail> {
  const [conversation] = await read(db, one(actor, id));
  if (!conversation) throw notFound("Percakapan");
  return { ...conversation, messages: conversation.source === "AI" ? await listAiChat(db, actor, now, id) : await listChat(db, actor, id) };
}

/** Pins or renames. Only the fields that were sent change; an empty title brings the first message back. */
export async function updateConversation(db: Database, actor: ActorScope, id: string, input: { title?: unknown; pinned?: unknown }, now = new Date()): Promise<Conversation> {
  const invalid = (field: string, message: string) => new ApiError(400, "INVALID_INPUT", message, { fieldErrors: { [field]: message } });
  const { title, pinned } = input;
  if (title === undefined && pinned === undefined) throw invalid("title", "Kirim nama atau sematan.");
  if (title !== undefined && title !== null && typeof title !== "string") throw invalid("title", "Nama harus berupa teks.");
  if (pinned !== undefined && typeof pinned !== "boolean") throw invalid("pinned", "Sematan harus true atau false.");
  const name = title?.trim() || null;
  if (name && name.length > MAX_TITLE) throw invalid("title", `Nama paling panjang ${MAX_TITLE} karakter.`);

  const where = one(actor, id);
  const changed = await db
    .update(chatConversations)
    .set({ ...(title !== undefined ? { title: name } : {}), ...(pinned !== undefined ? { pinnedAt: pinned ? now : null } : {}) })
    .where(where)
    .returning({ id: chatConversations.id });
  if (changed.length === 0) throw notFound("Percakapan");
  const [conversation] = await read(db, where);
  if (!conversation) throw notFound("Percakapan"); // deleted in between
  return conversation;
}

/**
 * Deletes what was said, with the runs behind it; only the id and hash of each request stay, against a late retry. Plans, drafts, purchases, stock, the audit log and the used quota
 * stay. Refused while the agents are still answering, because that run could not store its result any more.
 */
export async function deleteConversation(db: Database, actor: ActorScope, id: string, now = new Date()): Promise<void> {
  const where = one(actor, id);
  await db.transaction(async (tx) => {
    await lockOutlet(tx, actor.outletId); // every chat turn takes it too, so none starts or ends halfway
    const [thread] = await tx.select().from(chatConversations).where(where);
    if (!thread) throw notFound("Percakapan");
    const running = and(eq(agentRuns.conversationId, id), eq(agentRuns.status, "RUNNING"), gt(agentRuns.leaseUntil, now));
    if (await tx.$count(agentRuns, running)) throw new ApiError(409, "RUN_ACTIVE", "Asisten masih menjawab di percakapan ini. Tunggu sebentar, lalu hapus lagi.");
    if (thread.source === "RULES") {
      // The answers kept for a retry hold the same text. The record itself stays, so a retry cannot store a plan twice.
      await tx
        .update(idempotencyRecords)
        .set({ responseJson: sql`jsonb_set(${idempotencyRecords.responseJson}, '{messages}', '[]'::jsonb)` })
        .where(
          and(
            eq(idempotencyRecords.outletId, actor.outletId),
            eq(idempotencyRecords.scope, `hq.chat:${actor.userId}`),
            sql`${idempotencyRecords.responseJson} #>> '{messages,0,route}' = ${thread.route}`
          )
        );
    }
    await keepDeletedRuns(tx, id, now);
    await tx.delete(chatConversations).where(eq(chatConversations.id, id));
  });
}
