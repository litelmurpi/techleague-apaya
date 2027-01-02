import { and, desc, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { agentRuns, chatMessages } from "@/db/schema";
import type { Database } from "@/db/types";
import { createChatHandlers } from "@/lib/ai/chat-service";
import { createModelResolver } from "@/lib/ai/models";
import { createPromoArtifactStore, type PosterRecord } from "@/lib/ai/promo-tools";
import type { ModelResolver } from "@/lib/ai/read-only";
import { formatRupiah } from "@/lib/umkm-engine";
import { createRunStore, type BeginRunInput, type RunScope } from "./agent-runs";
import { listAiChat } from "./ai-history";
import { createServerModels, type ChatCredits, type ChatTurn } from "./ai-models";
import { listChat } from "./chat-history";
import { ApiError } from "./errors";
import { assertSameOrigin, fail, ok, requestId } from "./http";
import { loadMemory } from "./memory";
import { listPromos } from "./pos";
import { runBuckets } from "./rate-limit";
import { resolveActor, type ActorScope } from "./session";
import { listTasks } from "./tasks";

// `/api/chat`: the AI runtime (src/lib/ai, Ilyas) on the session, the data and the storage of this server.

/** These write into memory only, so the chat would report work that no page shows. Offer them once they reach a service. */
const NOT_STORED_YET = ["complete_staff_task", "prepare_po_draft"];

/** The agents that answer a message: one for staff, the chosen ones for an owner, or HQ with the two it always asks. Only chosen agents have a fallback model. */
function turnOf(role: string, payload?: unknown): ChatTurn {
  if (role === "STAFF") return { roles: ["STAFF"], hasFallback: true };
  const target = (payload as { target?: { mode: string; agents?: ChatTurn["roles"] } } | undefined)?.target;
  return target?.agents && target.mode !== "HQ" ? { roles: target.agents, hasFallback: true } : { roles: ["HQ", "FINANCE", "OPS"], hasFallback: false };
}

/** Everyone this person can send a message to: the page is on while one of them still has credits. */
const turnsOf = (role: string): ChatTurn[] => (role === "STAFF" ? [turnOf(role)] : [turnOf(role), ...(["FINANCE", "OPS"] as const).map((agent) => turnOf(role, { target: { mode: "PERSONAL", agents: [agent] } }))]);

/** The user's messages before this turn, oldest first. The turn itself is already stored when a run loads its data. */
async function recentRequests(db: Database, threadId: string): Promise<string[]> {
  const rows = await db
    .select({ text: chatMessages.text })
    .from(chatMessages)
    .where(and(eq(chatMessages.conversationId, threadId), isNull(chatMessages.agent)))
    .orderBy(desc(chatMessages.seq))
    .limit(4);
  return rows.slice(1).reverse().map((r) => r.text);
}

/** What the staff tools read: the promos the till can sell and the tasks of the outlet, as the pages show them. */
async function staffArtifacts(db: Database, actor: ActorScope) {
  const { workspaceId, outletId } = actor;
  const [promos, tasks] = await Promise.all([listPromos(db, actor), listTasks(db, actor)]);
  return {
    posters: promos.items.map((p): PosterRecord => ({
      id: p.planId,
      workspaceId,
      outletId,
      planId: p.planId,
      planVersion: p.version,
      offerId: p.offerId,
      priceIdr: p.priceIdr,
      status: "ACTIVE",
      copy: { headline: `Promo ${p.offerName}`, priceLabel: formatRupiah(p.priceIdr), offerName: p.offerName, promoPeriod: "Tanpa tanggal selesai" },
      svg: "",
      pngBase64: "",
      mimeType: "image/png",
      width: 0,
      height: 0,
      sourceRefs: [],
      createdAt: "",
    })),
    tasks: tasks.map((t) => ({
      id: t.id,
      workspaceId,
      outletId,
      assigneeId: actor.userId, // a task is for everyone of the outlet
      title: t.title,
      ...(t.item ? { itemId: t.item.itemId } : {}),
      status: t.status,
      createdAt: t.createdAt,
    })),
  };
}

const unavailable = (message: string) => new ApiError(503, "AI_UNAVAILABLE", message);

/** Why the models of this role cannot be used, or null. */
function modelProblem(actor: ActorScope, resolve: ModelResolver): string | null {
  try {
    for (const role of actor.role === "STAFF" ? (["STAFF"] as const) : (["HQ", "FINANCE", "OPS"] as const)) resolve(role);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Refused before a run is reserved, so it costs no quota. */
function assertAvailable(actor: ActorScope, resolve: ModelResolver) {
  if (!actor.isDemo) throw unavailable("Chat AI baru tersedia untuk sesi demo."); // the context reader accepts synthetic data only
  const problem = modelProblem(actor, resolve);
  if (!problem) return;
  console.error("AI chat has no model:", problem);
  throw unavailable("Chat AI belum diaktifkan di server ini.");
}

export function createAiChat(
  getDatabase: () => Promise<Database> = getDb,
  modelResolver: ModelResolver = createModelResolver(),
  clock = () => new Date(),
  /** The budget of a paid provider; left out when the models have none. */
  credits?: ChatCredits
) {
  const hasCredits = async (turn: ChatTurn) => !credits || credits.hasRoom(turn);

  /** Refuses a new turn without credits, before it costs a run. A message that already has a run is let through: it calls no model. */
  async function assertCredits(db: Database, scope: RunScope, { clientMessageId, payload }: BeginRunInput) {
    if (await hasCredits(turnOf(scope.actorRole, payload))) return;
    const [known] = await db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(and(eq(agentRuns.outletId, scope.outletId), eq(agentRuns.userId, scope.actorId), eq(agentRuns.clientMessageId, clientMessageId)));
    // Not AI_UNAVAILABLE: the pages answer that one with the rules and say nothing, and this one the owner should see.
    if (!known) throw new ApiError(503, "AI_BUDGET_EXCEEDED", "Jatah AI untuk saat ini sudah habis.");
  }

  /** One set of handlers per request: nothing of a conversation or an outlet stays in this process. */
  function handlersFor(db: Database, actor: ActorScope) {
    const artifactStore = createPromoArtifactStore(undefined, NOT_STORED_YET);
    const store = createRunStore(db);
    return createChatHandlers({
      resolveActor: () => ({ actorId: actor.userId, workspaceId: actor.workspaceId, outletId: actor.outletId, role: actor.role }),
      chatStore: {
        ...store,
        async beginRun(scope: RunScope, input: BeginRunInput) {
          await assertCredits(db, scope, input);
          return store.beginRun(scope, input);
        },
      },
      artifactStore,
      modelResolver,
      clock,
      runBuckets: (_, request) => runBuckets(actor, request),
      getOpenPlan: store.getOpenPlan,
      async loadMemory(scope, { threadId }) {
        if (actor.role === "STAFF") Object.assign(artifactStore.state, await staffArtifacts(db, actor));
        const memory = await loadMemory(db, scope, { actor, threadId }, clock());
        return memory && { ...memory, recentRequests: await recentRequests(db, threadId) };
      },
    });
  }

  async function handle(request: Request, run: (chat: ReturnType<typeof handlersFor>, actor: ActorScope, db: Database) => Promise<Response>): Promise<Response> {
    try {
      if (request.method !== "GET") assertSameOrigin(request);
      const db = await getDatabase();
      const actor = await resolveActor(db, request, clock());
      return await run(handlersFor(db, actor), actor, db);
    } catch (error) {
      return fail(error, requestId(request));
    }
  }

  return {
    post: (request: Request) =>
      handle(request, async (chat, actor) => {
        assertAvailable(actor, modelResolver);
        return chat.postChat(request);
      }),
    /** The Chat HQ page: everything this person and the agents said, and whether the next message goes to the AI. */
    history: (request: Request) =>
      handle(request, async (_, actor, db) => {
        const [rules, ai] = await Promise.all([actor.role === "OWNER" ? listChat(db, actor) : [], listAiChat(db, actor, clock())]);
        const items = [...rules, ...ai].sort((a, b) => a.at - b.at); // stable: both messages of a turn may have the same time
        const on = actor.isDemo && !modelProblem(actor, modelResolver) && (await Promise.all(turnsOf(actor.role).map(hasCredits))).includes(true);
        return ok({ items, nextCursor: null, ai: on }, requestId(request));
      }),
    run: (request: Request, id: string) => handle(request, (chat) => chat.getRun(request, id)),
    messages: (request: Request, id: string) => handle(request, (chat) => chat.getConversationMessages(request, id)),
  };
}

const models = createServerModels();
export const aiChat = createAiChat(getDb, models.resolve, undefined, models.chatCredits);
