import { and, desc, eq, inArray, lte } from "drizzle-orm";
import { agentRuns, catalogOffers, chatConversations, chatMessages, promoPlans } from "@/db/schema";
import type { Database } from "@/db/types";
import type { RunStatus, StoredMessage, StoredRun } from "@/lib/ai/chat-service";
import { toViewMessage, type OpenQuestion } from "@/lib/ai-chat-view";
import type { ChatMessage, Route } from "@/lib/workspace-model";
import { createRunStore, type PendingPlan } from "./agent-runs";
import type { ActorScope } from "./session";

/** shortcut: the newest messages over all threads, like the rule-based chat. */
const MAX_MESSAGES = 200;

/** The AI threads of this person in this role, oldest message first, as the Chat HQ page shows them. `conversationId` keeps to one thread. */
export async function listAiChat(db: Database, actor: ActorScope, now = new Date(), conversationId?: string): Promise<ChatMessage[]> {
  const mine = and(eq(agentRuns.outletId, actor.outletId), eq(agentRuns.userId, actor.userId), eq(agentRuns.role, actor.role));
  // A run whose server is gone gets its answer first, so no message stays without one.
  const lost = await db.select({ id: agentRuns.id }).from(agentRuns).where(and(mine, eq(agentRuns.status, "RUNNING"), lte(agentRuns.leaseUntil, now)));
  const scope = { workspaceId: actor.workspaceId, outletId: actor.outletId, actorId: actor.userId, actorRole: actor.role };
  for (const { id } of lost) await createRunStore(db).getRun(scope, id, now);

  const rows = await db
    .select({ message: chatMessages, route: chatConversations.route, runStatus: agentRuns.status, trace: agentRuns.traceJson, pending: agentRuns.pendingJson })
    .from(chatMessages)
    .innerJoin(agentRuns, eq(agentRuns.id, chatMessages.runId))
    .innerJoin(chatConversations, eq(chatConversations.id, chatMessages.conversationId))
    .where(and(mine, conversationId ? eq(chatMessages.conversationId, conversationId) : undefined))
    .orderBy(desc(chatMessages.seq))
    .limit(MAX_MESSAGES);
  if (rows.length === 0) return [];

  const offers = await db.select({ id: catalogOffers.id, name: catalogOffers.name }).from(catalogOffers).where(eq(catalogOffers.outletId, actor.outletId));
  // The newest turn of a thread is the one that was asked last: an older run may have stored its reply after it.
  const newest = new Map<string, string>();
  for (const { message: m } of rows) if (m.agent === null && !newest.has(m.conversationId)) newest.set(m.conversationId, m.runId);
  const answers = rows.map((row) => {
    const isLast = newest.get(row.message.conversationId) === row.message.runId;
    return { ...row, asks: row.message.agent !== null && row.runStatus === "AWAITING_INPUT" ? (row.pending as PendingPlan | null) : null, isLast };
  });
  // A price retry can reopen a question without a new pricing card. Reuse the card from that question.
  const pricingByPlan = new Map<string, StoredMessage["cards"]>();
  for (const { message, asks } of answers) {
    if (!asks) continue;
    const key = `${message.conversationId}:${asks.id}`;
    if (pricingByPlan.has(key)) continue;
    const cards = (message.contentJson as Pick<StoredMessage, "cards">).cards.filter((card) => card.kind === "pricing");
    if (cards.length) pricingByPlan.set(key, cards);
  }
  const openIds = answers.flatMap((a) => (a.isLast && a.asks?.replaces ? [a.asks.replaces.planId] : []));
  const plans = openIds.length
    ? await db
        .select({ planId: promoPlans.id, version: promoPlans.version, targetQty: promoPlans.targetQty, priceIdr: promoPlans.proposedPriceIdr })
        .from(promoPlans)
        .where(and(eq(promoPlans.outletId, actor.outletId), inArray(promoPlans.id, openIds)))
    : [];

  return answers.reverse().map(({ message: m, route, trace, asks, isLast }) => {
    const question: OpenQuestion | null =
      asks && isLast
        ? {
            conversationId: m.conversationId,
            planId: asks.id,
            version: asks.version,
            options: asks.options,
            budgetIdr: asks.budgetIdr ?? null,
            replaces: plans.find((p) => p.planId === asks.replaces?.planId && p.version === asks.replaces.version) ?? null,
          }
        : null;
    const stored = { ...(m.contentJson as Pick<StoredMessage, "cards" | "resultRefs">), id: m.id, runId: m.runId, agent: m.agent as StoredMessage["agent"], text: m.text, status: (m.status ?? "COMPLETED") as RunStatus, createdAt: m.createdAt.toISOString() };
    if (question && !stored.cards.some((card) => card.kind === "pricing")) {
      stored.cards = [...stored.cards, ...(pricingByPlan.get(`${m.conversationId}:${question.planId}`) ?? [])];
    }
    return toViewMessage(stored, {
      conversationId: m.conversationId,
      route: route === "STAFF" ? "HQ" : (route as Route), // staff have one thread
      trace: trace as StoredRun["trace"],
      offers,
      question,
      closed: !!asks && !isLast,
    });
  });
}
