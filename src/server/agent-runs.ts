import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { agentRuns, chatConversations, chatMessages, idempotencyRecords, outlets } from "@/db/schema";
import type { Database, Executor, Tx } from "@/db/types";
import type { ChatEvent, RunStatus, StoredMessage, StoredRun } from "@/lib/ai/chat-service";
import { formatPct, formatRupiah } from "@/lib/umkm-engine";
import type { OpenPlan } from "@/lib/workspace-model";
import { ApiError } from "./errors";
import { findOpenPlan, storeChatPlan, type ChatPlan, type PlanOutcome } from "./plans";
import { takeQuota, userBucket } from "./rate-limit";
import type { Role } from "./session";
import { hashRequest, isUuid, requireIdempotencyKey } from "./validate";

// The stored side of `/api/chat` (Ilyas): a run is reserved here before any model is called, and finished here before
// the client hears of it. The shape is the `ChatStore` of src/lib/ai/chat-service.ts in PR #21.

/** Proposed, needs Ilyas: `/api/chat` may take 60 seconds, so a run without a result after two minutes has lost its server. */
export const RUN_LEASE_MS = 2 * 60 * 1000;
/** shortcut: the newest messages of a thread. Add paging when a conversation outgrows it. */
const MAX_MESSAGES = 200;

type RunRow = typeof agentRuns.$inferSelect;
export type RunScope = { workspaceId: string; outletId: string; actorId: string; actorRole: Role };

/** What a price choice needs to go on after a restart. Only the server sees it; the client gets `pendingAction`. */
export type PendingPlan = {
  id: string;
  version: number;
  sourceHash: string;
  input: { offerId: string; targetQty: number; priceIdr: number };
  options: number[];
  /** Agreed on PR #10: the limit the owner named, and the open plan the owner chose to replace. */
  budgetIdr?: number | null;
  replaces?: { planId: string; version: number } | null;
};

export type BeginRunInput = {
  clientMessageId: string;
  /** Null starts a new conversation. */
  conversationId: string | null;
  /** What the thread shows for the user's turn: the message, or the price that was picked. */
  text: string;
  /** The parsed request. The same id with another payload is refused. */
  payload: unknown;
  now: Date;
  /** Set when the turn picks a price: it must be an option of the question that is still open. */
  selection?: { planId: string; version: number; priceIdr: number };
  /** From `runBuckets`. Without it only the user is counted, and "Reset demo" gives a new quota. */
  buckets?: string[];
};

export type BeginRunResult =
  | { isNew: boolean; run: StoredRun; resumePlan?: PendingPlan }
  | { status: "IDEMPOTENCY_CONFLICT" }
  | { status: "NOT_FOUND" }
  | { status: "STALE_ACTION" }
  | { status: "RATE_LIMITED"; retryAt: string };

type Content = Pick<StoredMessage, "cards" | "resultRefs">;

const deletedScope = (userId: string) => `ai.chat.deleted:${userId}`;

/**
 * Call it before the runs of a conversation are deleted, under the outlet lock. It keeps the id and the hash of each
 * request and nothing that was said, so a late retry cannot call a model and use the quota again.
 */
export async function keepDeletedRuns(tx: Tx, conversationId: string, now: Date): Promise<void> {
  const runs = await tx.select({ outletId: agentRuns.outletId, userId: agentRuns.userId, key: agentRuns.clientMessageId, requestHash: agentRuns.requestHash }).from(agentRuns).where(eq(agentRuns.conversationId, conversationId));
  if (runs.length) await tx.insert(idempotencyRecords).values(runs.map(({ userId, ...run }) => ({ ...run, scope: deletedScope(userId), responseJson: {}, createdAt: now })));
}

const pendingAction = (plan: PendingPlan | null): StoredRun["pendingAction"] =>
  plan && { type: "SELECT_PRICE", planId: plan.id, version: plan.version, options: plan.options };

async function toRun(ex: Executor, row: RunRow): Promise<StoredRun> {
  const replies = await ex
    .select({ content: chatMessages.contentJson })
    .from(chatMessages)
    .where(and(eq(chatMessages.runId, row.id), isNotNull(chatMessages.agent)))
    .orderBy(asc(chatMessages.seq));
  return {
    runId: row.id,
    conversationId: row.conversationId,
    status: row.status as RunStatus,
    pendingAction: pendingAction(row.pendingJson as PendingPlan | null),
    resultRefs: row.resultRefsJson as StoredRun["resultRefs"],
    cards: replies.flatMap((r) => (r.content as Content).cards),
    trace: row.traceJson as StoredRun["trace"],
    events: row.eventsJson as ChatEvent[],
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

const lockOutlet = (tx: Tx, scope: RunScope) => tx.select({ id: outlets.id }).from(outlets).where(eq(outlets.id, scope.outletId)).for("update");

/** Only runs and threads of this person in this role: anything else is the same as absent. */
const ownRun = (scope: RunScope, id: string) => and(eq(agentRuns.id, id), eq(agentRuns.outletId, scope.outletId), eq(agentRuns.userId, scope.actorId), eq(agentRuns.role, scope.actorRole));
/** The agent a new thread belongs to: the one the owner wrote to, else HQ. */
function routeOf(scope: RunScope, payload: unknown): string {
  if (scope.actorRole === "STAFF") return "STAFF";
  const target = (payload as { target?: { mode?: string; agents?: string[] } } | null)?.target;
  return target?.mode === "PERSONAL" && target.agents?.length === 1 ? target.agents[0] : "HQ";
}

async function hasThread(ex: Executor, scope: RunScope, id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const [found] = await ex
    .select({ id: chatConversations.id })
    .from(chatConversations)
    .where(and(eq(chatConversations.id, id), eq(chatConversations.outletId, scope.outletId), eq(chatConversations.userId, scope.actorId), (scope.actorRole === "STAFF" ? eq : ne)(chatConversations.route, "STAFF"), eq(chatConversations.source, "AI")));
  return !!found;
}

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

/**
 * The price question this thread still waits for: the one of its last turn. A newer turn, also a claimed choice, closes
 * it. The turns count in the order they were reserved: a slow run may store its reply after that of a newer one.
 */
async function openQuestion(tx: Tx, scope: RunScope, conversationId: string): Promise<PendingPlan | null> {
  const [last] = await tx.select({ runId: chatMessages.runId }).from(chatMessages).where(and(eq(chatMessages.conversationId, conversationId), isNull(chatMessages.agent))).orderBy(desc(chatMessages.seq)).limit(1);
  if (!last) return null;
  const [run] = await tx.select({ status: agentRuns.status, pending: agentRuns.pendingJson }).from(agentRuns).where(ownRun(scope, last.runId));
  return run?.status === "AWAITING_INPUT" ? (run.pending as PendingPlan | null) : null;
}

const stalePlan = () => new ApiError(409, "STALE_ACTION", "Data usaha berubah selama rencana ini dihitung. Kirim ulang tujuan promonya.");

type StoredPlan = Extract<PlanOutcome, { status: "CREATED" }>;

/** What the owner reads about a stored plan: only figures that are in the database. */
function describePlan(plan: ChatPlan, stored: StoredPlan, hasPoster: boolean): string {
  const { drafts } = stored.stock;
  const { marginPctDisplay, thresholdPct } = stored.margin;
  const held = drafts.filter((d) => d.status === "BLOCKED");
  const waiting = drafts.filter((d) => d.status === "PENDING");
  return [
    `Promo v${stored.version} tersimpan untuk ${plan.targetQty} ${stored.offerName} seharga ${formatRupiah(plan.priceIdr)} per porsi. Margin ${formatPct(marginPctDisplay)} memenuhi batas ${formatPct(thresholdPct, Number.isInteger(thresholdPct) ? 0 : 2)}.`,
    drafts.length === 0 && "Stok bahan cukup, jadi tidak ada draf PO.",
    waiting.length > 0 && `${waiting.length} draf PO senilai ${formatRupiah(waiting.reduce((sum, d) => sum + d.totalIdr, 0))} menunggu persetujuanmu.`,
    held.length > 0 && `${held.length} draf PO tertahan: ${[...new Set(held.flatMap((d) => d.blockReasons))].join(" ")}`,
    hasPoster && "Poster promo siap ditinjau.",
  ].filter(Boolean).join(" ");
}

/**
 * The result with the plan as it was stored. The runtime calculated on a snapshot from before the model ran, with ids
 * of its own, so the cards, the refs and the text get the ids and figures of the rows the owner will approve.
 */
function withStoredPlan(run: StoredRun, reply: StoredMessage, plan: ChatPlan, stored: StoredPlan): { run: StoredRun; reply: StoredMessage } {
  const planRef = { entityType: "promo_plan", id: stored.planId };
  const drafts = stored.stock.drafts.map((d, i): StoredRun["cards"][number] => ({
    cardId: randomUUID(),
    kind: "PO_DRAFT",
    typedPayload: {
      status: d.status === "BLOCKED" ? "blocked" : "ok",
      draftId: stored.draftIds[i],
      version: stored.version,
      draftStatus: d.status === "BLOCKED" ? "BLOCKED" : "PENDING_OWNER_APPROVAL",
      poApproved: false,
      supplierName: d.supplierName,
      totalIdr: d.totalIdr,
      expiresAt: stored.expiresAt.toISOString(),
      sourceRef: { kind: "PROMO_PLAN", planId: stored.planId, planVersion: stored.version },
      items: d.items,
      blockReasons: d.blockReasons,
    },
    sourceRefs: [{ entityType: "po_draft", id: stored.draftIds[i] }],
  }));
  const kept = run.cards.flatMap((c) => {
    if (c.kind === "PO_DRAFT") return [];
    if (c.kind === "pricing") return [{ ...c, typedPayload: { offerId: plan.offerId, targetQty: plan.targetQty, ...stored.margin } }];
    if (c.kind === "stock") return [{ ...c, typedPayload: { status: stored.stock.drafts.some((d) => d.status === "BLOCKED") ? "blocked" : "ok", ...stored.stock, simulationOnly: true } }];
    if (c.kind !== "PROMO_POSTER") return [c];
    return [{ ...c, typedPayload: { ...c.typedPayload, planId: stored.planId, planVersion: stored.version }, sourceRefs: c.sourceRefs.map((r) => (r.entityType === "promo_plan" ? { ...r, id: stored.planId } : r)) }];
  });
  const poster = kept.filter((c) => c.kind === "PROMO_POSTER");
  const cards = [...kept.filter((c) => c.kind !== "PROMO_POSTER"), ...drafts, ...poster];
  const resultRefs = [...new Map([planRef, ...cards.flatMap((c) => c.sourceRefs)].map((r) => [`${r.entityType}:${r.id}`, r])).values()];
  const text = describePlan(plan, stored, poster.length > 0);
  const events = run.events
    .filter((e) => e.type !== "card.upsert")
    .flatMap((e): ChatEvent[] => {
      if (e.type === "run.finished") return [{ ...e, resultRefs }];
      if (e.type !== "message.delta") return [e];
      const { runId, seq, createdAt } = e;
      return [...cards.map((c): ChatEvent => ({ type: "card.upsert", ...c, runId, seq, createdAt })), { ...e, textDelta: text }];
    })
    .map((e, seq) => ({ ...e, seq }));
  return { run: { ...run, cards, resultRefs, events }, reply: { ...reply, text, cards, resultRefs } };
}

/** The `ChatStore` of `/api/chat` on the database. */
export function createRunStore(db: Database) {
  return {
    /** One thread of this person, oldest message first; null when it is not theirs. */
    async getConversation(scope: RunScope, id: string): Promise<{ id: string; messages: StoredMessage[] } | null> {
      if (!(await hasThread(db, scope, id))) return null;
      const rows = await db.select().from(chatMessages).where(eq(chatMessages.conversationId, id)).orderBy(desc(chatMessages.seq)).limit(MAX_MESSAGES);
      return {
        id,
        messages: rows.reverse().map((m) => ({
          id: m.id,
          runId: m.runId,
          agent: m.agent as StoredMessage["agent"],
          text: m.text,
          status: (m.status ?? "COMPLETED") as RunStatus,
          createdAt: m.createdAt.toISOString(),
          ...(m.contentJson as Content),
        })),
      };
    },

    /** One run of this person, for a reconnect or a reload; null when it is not theirs. */
    async getRun(scope: RunScope, runId: string, now = new Date()): Promise<StoredRun | null> {
      if (!isUuid(runId)) return null;
      const [row] = await db.select().from(agentRuns).where(ownRun(scope, runId));
      if (!row || row.status !== "RUNNING" || row.leaseUntil > now) return row ? toRun(db, row) : null;
      return db.transaction(async (tx) => {
        await lockOutlet(tx, scope);
        const [current] = await tx.select().from(agentRuns).where(ownRun(scope, runId));
        return current ? toRun(tx, await settle(tx, current, now)) : null;
      });
    },

    /**
     * Reserves a run in one short transaction, before any model is called: the id, the user's turn and the quota are
     * stored together, and a refusal stores none of them. Only `isNew: true` may call a model. The same id and payload
     * gives the run that exists, at no cost to the quota: still RUNNING, or finished with the events to replay.
     * With `selection` the run also claims the open price question, so of two choices only one goes on.
     */
    async beginRun(scope: RunScope, input: BeginRunInput): Promise<BeginRunResult> {
      const { conversationId, selection, now, text } = input;
      const clientMessageId = requireIdempotencyKey(input.clientMessageId, "clientMessageId");
      const requestHash = hashRequest([scope.actorRole, input.payload]);

      return db.transaction(async (tx): Promise<BeginRunResult> => {
        await lockOutlet(tx, scope);
        const [known] = await tx
          .select()
          .from(agentRuns)
          .where(and(eq(agentRuns.outletId, scope.outletId), eq(agentRuns.userId, scope.actorId), eq(agentRuns.clientMessageId, clientMessageId)));
        if (known) {
          if (known.requestHash !== requestHash) return { status: "IDEMPOTENCY_CONFLICT" };
          return { isNew: false, run: await toRun(tx, await settle(tx, known, now)) };
        }
        const [deleted] = await tx
          .select({ requestHash: idempotencyRecords.requestHash })
          .from(idempotencyRecords)
          .where(and(eq(idempotencyRecords.outletId, scope.outletId), eq(idempotencyRecords.scope, deletedScope(scope.actorId)), eq(idempotencyRecords.key, clientMessageId)));
        if (deleted) return { status: deleted.requestHash === requestHash ? "NOT_FOUND" : "IDEMPOTENCY_CONFLICT" };
        if (conversationId !== null && !(await hasThread(tx, scope, conversationId))) return { status: "NOT_FOUND" };
        let resumePlan: PendingPlan | undefined;
        if (selection) {
          const plan = conversationId === null ? null : await openQuestion(tx, scope, conversationId);
          if (!plan || plan.id !== selection.planId || plan.version !== selection.version || !plan.options.includes(selection.priceIdr)) return { status: "STALE_ACTION" };
          resumePlan = plan;
        }
        const retryAt = await takeQuota(tx, input.buckets ?? [userBucket(scope.actorId)], now);
        if (retryAt) return { status: "RATE_LIMITED", retryAt };

        const thread = conversationId ?? (await tx.insert(chatConversations).values({ outletId: scope.outletId, userId: scope.actorId, route: routeOf(scope, input.payload), source: "AI", createdAt: now }).returning({ id: chatConversations.id }))[0].id;
        const [run] = await tx
          .insert(agentRuns)
          .values({
            outletId: scope.outletId,
            conversationId: thread,
            userId: scope.actorId,
            role: scope.actorRole,
            clientMessageId,
            requestHash,
            prompt: text,
            leaseUntil: new Date(now.getTime() + RUN_LEASE_MS),
            createdAt: now,
          })
          .returning();
        await tx.insert(chatMessages).values({ conversationId: thread, runId: run.id, text, status: "COMPLETED", contentJson: { cards: [], resultRefs: [] }, createdAt: now });
        return { isNew: true, run: await toRun(tx, run), ...(resumePlan ? { resumePlan } : {}) };
      });
    },

    /** The plan of a menu the owner can still decide on, for `getOpenPlan` of the chat handlers. Owners only: it carries a price. */
    async getOpenPlan(scope: { outletId: string; role: Role }, offerId: string): Promise<OpenPlan | null> {
      return scope.role === "OWNER" && isUuid(offerId) ? findOpenPlan(db, scope.outletId, offerId) : null;
    },

    /**
     * Stores the result of a run with its reply and the price question it ends on, all or nothing. Call it before the
     * client gets any card, text or `run.finished`. A run that already ended, also one that ran out of time, is refused
     * and keeps its result.
     *
     * With `plan` it also stores that promo plan and its PO drafts, calculated again from the data of this moment. The
     * drafts wait for the owner in Persetujuan. Then `run` and `reply` are filled with what was stored, so send
     * `run.events` only after this returns. It throws 409 when another plan is open than the one the owner chose to
     * replace (PLAN_CHANGED), or when the plan no longer holds (STALE_ACTION); the run is still RUNNING after that.
     */
    async finishRun(scope: RunScope, run: StoredRun, reply: StoredMessage | null, pendingPlan?: PendingPlan, plan?: ChatPlan | null): Promise<void> {
      if (run.status === "RUNNING" || !run.finishedAt) throw new Error("A finished run needs a status and an end time.");
      if (plan && (run.status !== "COMPLETED" || !reply)) throw new Error("Only a completed run with a reply stores a plan.");
      const finishedAt = new Date(run.finishedAt);
      const result = await db.transaction(async (tx) => {
        await lockOutlet(tx, scope);
        const [current] = await tx.select().from(agentRuns).where(ownRun(scope, run.runId));
        if (!current || current.status !== "RUNNING" || current.leaseUntil <= finishedAt) throw new Error("Run scope or state denied.");
        let shown = { run, reply };
        let promoPlanId: string | null = null;
        if (plan && reply) {
          const actor = { userId: scope.actorId, outletId: scope.outletId, role: scope.actorRole };
          if (!isUuid(plan.offerId)) throw stalePlan();
          const stored = await storeChatPlan(tx, actor, plan, "Chat AI", finishedAt);
          if (stored.status !== "CREATED") throw stalePlan();
          promoPlanId = stored.planId;
          shown = withStoredPlan(run, reply, plan, stored);
        }
        if (shown.reply) {
          const { id, agent, text, status, cards, resultRefs, createdAt } = shown.reply;
          await tx.insert(chatMessages).values({ id, conversationId: current.conversationId, runId: current.id, agent, text, status, contentJson: { cards, resultRefs }, createdAt: new Date(createdAt) });
        }
        await tx
          .update(agentRuns)
          .set({
            status: run.status,
            finishedAt,
            promoPlanId,
            eventsJson: shown.run.events,
            traceJson: run.trace,
            resultRefsJson: shown.run.resultRefs,
            pendingJson: run.status === "AWAITING_INPUT" ? (pendingPlan ?? null) : null,
            modelId: run.trace[0]?.modelId ?? null,
            stepCount: run.trace.length,
            latencyMs: finishedAt.getTime() - current.createdAt.getTime(),
          })
          .where(eq(agentRuns.id, current.id));
        return shown;
      });
      Object.assign(run, result.run); // only now: a refused result must stay as the caller made it
      if (reply) Object.assign(reply, result.reply);
    },
  };
}
