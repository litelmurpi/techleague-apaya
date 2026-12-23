import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { formatRupiah } from "../umkm-engine";
import { presetKedaiKopiSenja, type Role } from "../workspace-model";
import { createFixtureContext, parseScopedFixture } from "./context";
import { createForecastRunner } from "./forecast";
import { canonicalId, createMemoryStore, createTrustedScope, type MemoryStore } from "./memory";
import { createModelResolver } from "./models";
import { createPromoArtifactStore, type PoDraftRecord, type PosterRecord, type PromoArtifactStore } from "./promo-tools";
import { runReadOnlyAgent, type ForecastRunner, type ModelResolver, type SpecialistRole } from "./read-only";
import { createPromoSession } from "./runtime";

export type ActorAuth = { actorId: string; workspaceId: string; outletId: string; role: Role };
/** Sandy's signed HTTP-only cookie session plugs in here. Returning null means unauthenticated; the body never carries authority. */
export type ChatSessionResolver = { resolveActor(request: Request): Promise<ActorAuth | null> | ActorAuth | null };

const actorSchema = z.strictObject({ actorId: canonicalId, workspaceId: canonicalId, outletId: canonicalId, role: z.enum(["OWNER", "STAFF"]) });
const specialist = z.enum(["FINANCE", "OPS", "CREATIVE"]);
const targetSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("HQ"), agents: z.array(specialist).max(0).optional() }),
  z.strictObject({ mode: z.literal("PERSONAL"), agents: z.array(specialist).length(1) }),
  z.strictObject({ mode: z.literal("MULTI_MENTION"), agents: z.array(specialist).min(2).max(3).refine(values => new Set(values).size === values.length, "Agents must be distinct.") }),
]);
const messageRequestSchema = z.strictObject({
  conversationId: canonicalId.nullable().optional(),
  message: z.string().min(1).max(500).refine(value => value.trim().length > 0, "Message must not be blank."),
  target: targetSchema.optional(),
  planRef: canonicalId.nullable().optional(),
  clientMessageId: canonicalId,
});
const actionRequestSchema = z.strictObject({
  conversationId: canonicalId,
  action: z.strictObject({ type: z.literal("SELECT_PRICE"), planId: canonicalId, version: z.number().int().positive(), priceIdr: z.number().int().positive().safe() }),
  clientMessageId: canonicalId,
});
type MessageRequest = z.infer<typeof messageRequestSchema>;
type ActionRequest = z.infer<typeof actionRequestSchema>;

export type RunStatus = "RUNNING" | "AWAITING_INPUT" | "COMPLETED" | "FAILED";
type Agent = "HQ" | "FINANCE" | "OPS" | "CREATIVE" | "STAFF";
type SourceRef = { entityType: string; id: string; sourceKind?: string };
type PendingAction = { type: "SELECT_PRICE"; planId: string; version: number; options: number[] };
type Card = { cardId: string; kind: string; typedPayload: Record<string, unknown>; sourceRefs: SourceRef[] };
type TraceEntry = { traceId: string; agent: Agent; modelId: string; tool: string; status: string; durationMs: number };
type EventBody =
  | { type: "run.started"; conversationId: string; status: "RUNNING" }
  | { type: "agent.started"; subRunId: string; agent: Agent; modelId: string }
  | { type: "tool.started"; traceId: string; agent: Agent; tool: string; status: "running" }
  | { type: "tool.completed"; traceId: string; resultRef: SourceRef; safeSummary: string; durationMs: number; status: string }
  | ({ type: "card.upsert" } & Card)
  | { type: "message.delta"; messageId: string; agent: Agent; textDelta: string }
  | { type: "run.updated"; status: RunStatus; pendingAction: PendingAction | null }
  | { type: "run.finished"; status: Exclude<RunStatus, "RUNNING">; messageId: string; resultRefs: SourceRef[] }
  | { type: "run.error"; code: string; message: string };
export type ChatEvent = EventBody & { runId: string; seq: number; createdAt: string };

type Scope = { workspaceId: string; outletId: string; actorId: string; actorRole: Role };
export type StoredMessage = { id: string; runId: string; agent: Agent | null; text: string; status: RunStatus; createdAt: string; resultRefs: SourceRef[]; cards: Card[] };
export type StoredRun = {
  runId: string; conversationId: string; status: RunStatus; pendingAction: PendingAction | null;
  resultRefs: SourceRef[]; cards: Card[]; trace: TraceEntry[]; events: ChatEvent[]; createdAt: string; finishedAt: string | null;
};
type StoreState = {
  conversations: Record<string, { id: string; scope: Scope; createdAt: string; messages: StoredMessage[] }>;
  runs: Record<string, StoredRun & { scope: Scope }>;
  idempotency: Record<string, { runId: string; payloadHash: string }>;
  rateLimit: Record<string, string[]>;
};

const sameScope = (a: Scope, b: Scope) =>
  a.workspaceId === b.workspaceId && a.outletId === b.outletId && a.actorId === b.actorId && a.actorRole === b.actorRole;

/** Serializable chat persistence. Every read is scoped to one actor; anything outside that scope is indistinguishable from absent. */
export function createChatStore(snapshot?: string) {
  const state: StoreState = snapshot ? JSON.parse(snapshot) : { conversations: {}, runs: {}, idempotency: {}, rateLimit: {} };
  const clone = <T>(value: T): T => structuredClone(value);
  return {
    snapshot: () => JSON.stringify(state),
    getConversation(scope: Scope, id: string) {
      const conversation = state.conversations[id];
      return conversation && sameScope(conversation.scope, scope) ? clone({ id, messages: conversation.messages }) : null;
    },
    createConversation(scope: Scope, createdAt: string) {
      const id = randomUUID();
      state.conversations[id] = { id, scope: { ...scope }, createdAt, messages: [] };
      return id;
    },
    appendMessage(scope: Scope, conversationId: string, message: StoredMessage) {
      const conversation = state.conversations[conversationId];
      if (!conversation || !sameScope(conversation.scope, scope)) throw new Error("Conversation scope denied.");
      conversation.messages.push(clone(message));
    },
    getRun(scope: Scope, runId: string): StoredRun | null {
      const run = state.runs[runId];
      if (!run || !sameScope(run.scope, scope)) return null;
      const data: Partial<typeof run> = clone(run);
      delete data.scope;
      return data as StoredRun;
    },
    latestRun(scope: Scope, conversationId: string): StoredRun | null {
      const messages = state.conversations[conversationId]?.messages ?? [];
      const last = messages.at(-1);
      return last ? this.getRun(scope, last.runId) : null;
    },
    saveRun(scope: Scope, run: StoredRun) {
      const existing = state.runs[run.runId];
      if (existing && !sameScope(existing.scope, scope)) throw new Error("Run scope denied.");
      state.runs[run.runId] = clone({ ...run, scope: { ...scope } });
    },
    getIdempotency: (key: string) => state.idempotency[key] ?? null,
    setIdempotency(key: string, value: { runId: string; payloadHash: string }) {
      state.idempotency[key] = { ...value };
    },
    /** Sliding window. Returns retryAt when the window is full; otherwise records the attempt. */
    takeRateLimit(key: string, now: Date, limit: number, windowMs: number): string | null {
      const since = now.getTime() - windowMs;
      const recent = (state.rateLimit[key] ?? []).filter(at => Date.parse(at) > since);
      if (recent.length >= limit) {
        state.rateLimit[key] = recent;
        return new Date(Date.parse(recent[0]) + windowMs).toISOString();
      }
      state.rateLimit[key] = [...recent, now.toISOString()];
      return null;
    },
  };
}
export type ChatStore = ReturnType<typeof createChatStore>;

const STAFF_FORBIDDEN_KEY = /cost|hpp|margin|supplier|quote|price|cogs|revenue|profit|policy|budget|spending|total|limit|draft|pack/i;

/** An active promotion row (get_active_promotions): its selling price is public to staff (AT-21). */
const isActivePromotion = (value: object) => "posterStatus" in value && value.posterStatus === "ACTIVE" && "offerId" in value;

/** Staff projection removes every financial or owner-private field, at any depth; only an active promo's selling price survives. */
function sanitizeForStaff(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeForStaff);
  if (!value || typeof value !== "object") return value;
  const promo = isActivePromotion(value);
  return Object.fromEntries(Object.entries(value)
    .filter(([key, entry]) => !STAFF_FORBIDDEN_KEY.test(key) || (promo && key === "priceIdr" && typeof entry === "number"))
    .map(([key, entry]) => [key, sanitizeForStaff(entry)]));
}

const toRef = (ref: unknown): SourceRef | null => {
  const parsed = z.object({ entityType: z.string(), id: z.string(), sourceKind: z.string().optional() }).safeParse(ref);
  return parsed.success ? { entityType: parsed.data.entityType, id: parsed.data.id, ...(parsed.data.sourceKind ? { sourceKind: parsed.data.sourceKind } : {}) } : null;
};
const refsOf = (value: unknown): SourceRef[] =>
  value && typeof value === "object" && "sourceRefs" in value && Array.isArray(value.sourceRefs)
    ? value.sourceRefs.map(toRef).filter((ref): ref is SourceRef => ref !== null) : [];

type RawTrace = { agent: string; modelId?: string; tool: string; status: string; durationMs: number };
type RawResult = {
  status: "AWAITING_INPUT" | "COMPLETED" | "FAILED"; reason?: string; trace?: RawTrace[];
  finance?: unknown; stock?: unknown; poDraft?: unknown; poster?: unknown; pendingAction?: PendingAction;
  results?: { tool: string; result: unknown }[]; replies?: { agent: string; results?: { tool: string; result: unknown }[] }[];
};

/** Adapts runtime results (which run to completion) into typed cards and a deterministic reply. */
function projectResult(result: RawResult, role: Role) {
  const cards: Card[] = [];
  const finance = result.finance as { result?: { status?: string; data?: Record<string, unknown> } & object } | undefined;
  if (role === "OWNER" && finance?.result?.status === "ok" && finance.result.data) {
    cards.push({ cardId: randomUUID(), kind: "pricing", typedPayload: finance.result.data, sourceRefs: refsOf(finance.result) });
  }
  const stock = result.stock as { status?: string; data?: Record<string, unknown> } | undefined;
  if (role === "OWNER" && stock?.data) {
    cards.push({ cardId: randomUUID(), kind: "stock", typedPayload: { status: stock.status, ...stock.data, simulationOnly: true }, sourceRefs: refsOf(stock) });
  }
  const poDraft = result.poDraft as { status?: string; data?: { draft?: PoDraftRecord | null } } | undefined;
  const draft = role === "OWNER" ? poDraft?.data?.draft : null;
  if (draft) {
    cards.push({ cardId: randomUUID(), kind: "PO_DRAFT", typedPayload: {
      status: poDraft!.status, draftId: draft.id, version: draft.version, draftStatus: draft.status, poApproved: false,
      totalIdr: draft.totalIdr, expiresAt: draft.expiresAt, sourceRef: draft.sourceRef, items: draft.items,
    }, sourceRefs: [{ entityType: "po_draft", id: draft.id }] });
  }
  const posterResult = result.poster as { status?: string; data?: { poster?: PosterRecord; outdatedPosterIds?: string[] } } | undefined;
  const poster = role === "OWNER" ? posterResult?.data?.poster : null;
  if (poster) {
    // Explicit allowlist: the poster card never carries cost, margin or supplier fields.
    cards.push({ cardId: randomUUID(), kind: "PROMO_POSTER", typedPayload: {
      posterId: poster.id, status: poster.status, mimeType: poster.mimeType, pngBase64: poster.pngBase64, width: poster.width, height: poster.height,
      planId: poster.planId, planVersion: poster.planVersion, offerId: poster.offerId, priceIdr: poster.priceIdr, copy: poster.copy,
      outdatedPosterIds: posterResult!.data!.outdatedPosterIds ?? [],
    }, sourceRefs: refsOf(posterResult) });
  }
  const reads = [...(result.results ?? []).map(entry => ({ agent: null as string | null, ...entry })),
    ...(result.replies ?? []).flatMap(reply => (reply.results ?? []).map(entry => ({ agent: reply.agent, ...entry })))];
  for (const read of reads) {
    const { status, data } = (read.result ?? {}) as { status?: string; data?: unknown };
    cards.push({ cardId: randomUUID(), kind: "tool_result", typedPayload: { tool: read.tool, agent: read.agent, status, data: data ?? null }, sourceRefs: refsOf(read.result) });
  }

  const totalIdr = stock?.data && typeof stock.data.totalIdr === "number" ? stock.data.totalIdr : null;
  const text = result.pendingAction
    ? `Margin belum memenuhi kebijakan. Pilih harga: ${result.pendingAction.options.map(formatRupiah).join(", ")}.`
    : result.status === "FAILED" ? "Permintaan belum dapat diproses. Silakan coba lagi."
    : result.status === "AWAITING_INPUT" ? "Butuh klarifikasi atau data tambahan sebelum melanjutkan."
    : role === "OWNER" && totalIdr !== null ? `Rencana lolos margin. Estimasi pembelian bahan ${formatRupiah(totalIdr)} (simulasi; tidak ada PO yang disetujui).`
      + (draft ? ` Draft PO v${draft.version} menunggu persetujuan owner.` : "") + (poster ? " Poster promo PNG siap ditinjau." : "")
    : "Selesai. Lihat kartu hasil.";
  return { cards, text };
}

type PromoChat = ReturnType<typeof createPromoSession>;
type LiveSession = { promo?: PromoChat; history: Map<SpecialistRole, string[]>; busy: boolean };

export type ChatDeps = ChatSessionResolver & {
  readFixture: (actor: ActorAuth) => unknown;
  modelResolver: ModelResolver;
  chatStore?: ChatStore;
  memoryStore?: MemoryStore;
  artifactStore?: PromoArtifactStore;
  forecastRunner?: ForecastRunner;
  clock?: () => Date;
  rateLimit?: { limit: number; windowMs: number };
};

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const fail = (status: number, requestId: string, code: string, message: string, extra: { fieldErrors?: Record<string, string[] | undefined>; retryAt?: string } = {}) =>
  json(status, { error: { code, message, ...extra }, requestId });
const encoder = new TextEncoder();
const frame = (event: ChatEvent) => encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
const sseHeaders = { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" };

/** Cookie-authenticated writes: a present Origin must match Host; browsers flagged cross-site are refused. */
function crossOrigin(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const host = request.headers.get("x-forwarded-host")?.split(",")[0].trim() || request.headers.get("host") || new URL(request.url).host;
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}

export function createChatHandlers(deps: ChatDeps) {
  const chatStore = deps.chatStore ?? createChatStore();
  const memoryStore = deps.memoryStore ?? createMemoryStore();
  const artifactStore = deps.artifactStore ?? createPromoArtifactStore();
  const forecastRunner = deps.forecastRunner ?? createForecastRunner();
  const clock = deps.clock ?? (() => new Date());
  const clockMs = () => clock().getTime();
  const { limit, windowMs } = deps.rateLimit ?? { limit: 15, windowMs: 60 * 60 * 1000 };
  // ponytail: live sessions (pending price plans) are process-local; after restart SELECT_PRICE returns 409 and the owner restarts the plan. Persist plans with Sandy's store when it lands.
  const sessions = new Map<string, LiveSession>();

  async function authenticate(request: Request): Promise<{ actor: ActorAuth; scope: Scope } | null> {
    const parsed = actorSchema.safeParse(await deps.resolveActor(request));
    if (!parsed.success) return null;
    const actor = parsed.data;
    return { actor, scope: { workspaceId: actor.workspaceId, outletId: actor.outletId, actorId: actor.actorId, actorRole: actor.role } };
  }

  function sessionFor(conversationId: string, actor: ActorAuth): LiveSession {
    const existing = sessions.get(conversationId);
    if (existing) return existing;
    const readFixture = () => deps.readFixture(actor);
    const created: LiveSession = {
      promo: actor.role === "OWNER"
        ? createPromoSession(readFixture, actor.workspaceId, deps.modelResolver, { memoryStore, outletId: actor.outletId, artifactStore, clock: clockMs })
        : undefined,
      history: new Map(), busy: false,
    };
    sessions.set(conversationId, created);
    return created;
  }

  /** Staff, PERSONAL and MULTI_MENTION routes: read-only specialists with role-scoped business tools from the shared artifact store. */
  async function runSpecialists(session: LiveSession, actor: ActorAuth, message: string, target: MessageRequest["target"], runId: string): Promise<RawResult> {
    if (session.busy) return { status: "FAILED", reason: "SESSION_BUSY", trace: [] };
    session.busy = true;
    try {
      const fixture = deps.readFixture(actor);
      const { workspaceId, outletId, actorId, role } = actor;
      const agents: SpecialistRole[] = role === "STAFF" ? ["STAFF"] : target?.agents ?? [];
      const signal = AbortSignal.timeout(45_000);
      const replies = [];
      for (const agent of agents) {
        const context = createFixtureContext(fixture, { workspaceId, outletId, actorRole: role, agent });
        const history = session.history.get(agent) ?? [];
        const result = await runReadOnlyAgent(agent, context, deps.modelResolver, message, signal, history, {
          fixture, workspaceId, outletId, actorId, artifactStore, memoryStore, forecastRunner, clock: clockMs,
          ...(agent === "FINANCE" ? { trustedScope: createTrustedScope({ workspaceId, outletId, agentRole: "FINANCE", runId }) } : {}),
        });
        if (result.status !== "FAILED") session.history.set(agent, [...history, message].slice(-3));
        replies.push({ agent, ...result });
        if (signal.aborted) break;
      }
      const status = replies.length !== agents.length || replies.some(reply => reply.status === "FAILED") ? "FAILED" as const
        : replies.some(reply => reply.status === "AWAITING_INPUT") ? "AWAITING_INPUT" as const : "COMPLETED" as const;
      return { status, replies, trace: replies.flatMap(reply => reply.trace) };
    } finally {
      session.busy = false;
    }
  }

  function replay(run: StoredRun) {
    return new Response(new ReadableStream({
      start(controller) {
        for (const event of run.events) controller.enqueue(frame(event));
        controller.close();
      },
    }), { status: 200, headers: sseHeaders });
  }

  async function postChat(request: Request): Promise<Response> {
    const requestId = randomUUID();
    if (crossOrigin(request)) return fail(403, requestId, "FORBIDDEN", "Cross-origin request rejected.");
    const auth = await authenticate(request);
    if (!auth) return fail(401, requestId, "UNAUTHENTICATED", "Sign in to continue.");
    const { actor, scope } = auth;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return fail(400, requestId, "INVALID_INPUT", "Request body must be JSON.");
    }
    const isAction = !!body && typeof body === "object" && "action" in body;
    const parsed = (isAction ? actionRequestSchema : messageRequestSchema).safeParse(body);
    if (!parsed.success) return fail(400, requestId, "INVALID_INPUT", "Invalid chat request.", { fieldErrors: z.flattenError(parsed.error as z.ZodError).fieldErrors });
    const input = parsed.data as MessageRequest | ActionRequest;

    if (actor.role === "STAFF" && ("action" in input || ("target" in input && input.target !== undefined) || ("planRef" in input && input.planRef))) {
      return fail(403, requestId, "FORBIDDEN", "This action is not available for your role.");
    }
    try {
      parseScopedFixture(deps.readFixture(actor), { workspaceId: actor.workspaceId, outletId: actor.outletId });
    } catch {
      return fail(403, requestId, "FORBIDDEN", "Outlet context unavailable for this session.");
    }

    const conversationId = input.conversationId ?? null;
    if (conversationId && !chatStore.getConversation(scope, conversationId)) return fail(404, requestId, "NOT_FOUND", "Conversation not found.");

    const idempotencyKey = [scope.workspaceId, scope.outletId, scope.actorId, conversationId ?? "-", input.clientMessageId].join(":");
    const payloadHash = createHash("sha256").update(JSON.stringify({ ...input, role: actor.role })).digest("hex");
    const prior = chatStore.getIdempotency(idempotencyKey);
    if (prior) {
      if (prior.payloadHash !== payloadHash) return fail(409, requestId, "CONFLICT", "clientMessageId was already used with a different payload.");
      const run = chatStore.getRun(scope, prior.runId);
      if (!run) return fail(404, requestId, "NOT_FOUND", "Run not found.");
      if (run.status === "RUNNING") return fail(409, requestId, "RUN_IN_PROGRESS", "Run is still in progress; reload it from /api/chat/runs.");
      return replay(run);
    }

    if ("action" in input) {
      const pending = chatStore.latestRun(scope, input.conversationId)?.pendingAction;
      const { planId, version, priceIdr } = input.action;
      if (!pending || pending.planId !== planId || pending.version !== version || !pending.options.includes(priceIdr)) {
        return fail(409, requestId, "STALE_ACTION", "Price selection is stale; reload the conversation.");
      }
      if (!sessions.has(input.conversationId)) return fail(409, requestId, "SESSION_EXPIRED", "Plan session expired; restart the request.");
    }

    const now = clock();
    const retryAt = chatStore.takeRateLimit(`${scope.workspaceId}:${scope.actorId}`, now, limit, windowMs);
    if (retryAt) return fail(429, requestId, "RATE_LIMITED", "Too many chat runs; try again later.", { retryAt });

    const thread = conversationId ?? chatStore.createConversation(scope, now.toISOString());
    const runId = randomUUID();
    const run: StoredRun = { runId, conversationId: thread, status: "RUNNING", pendingAction: null, resultRefs: [], cards: [], trace: [], events: [], createdAt: now.toISOString(), finishedAt: null };
    const userText = "action" in input ? `Pilih harga ${formatRupiah(input.action.priceIdr)}` : input.message;
    chatStore.appendMessage(scope, thread, { id: randomUUID(), runId, agent: null, text: userText, status: "COMPLETED", createdAt: now.toISOString(), resultRefs: [], cards: [] });
    chatStore.saveRun(scope, run);
    chatStore.setIdempotency(idempotencyKey, { runId, payloadHash });

    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    const emit = (body: EventBody) => {
      const event = { ...(actor.role === "STAFF" ? sanitizeForStaff(body) as EventBody : body), runId, seq: run.events.length, createdAt: clock().toISOString() } as ChatEvent;
      run.events.push(event);
      try {
        controller?.enqueue(frame(event));
      } catch {
        controller = null; // Client left; the run still completes and persists for reload.
      }
    };

    async function execute() {
      const messageId = randomUUID();
      let finished = false;
      try {
        emit({ type: "run.started", conversationId: thread, status: "RUNNING" });
        const session = sessionFor(thread, actor);
        let result: RawResult;
        try {
          if ("action" in input) result = await session.promo!.selectPrice(input.action) as RawResult;
          else if (actor.role === "OWNER" && (input.target?.mode ?? "HQ") === "HQ") result = await session.promo!.start(input.message) as RawResult;
          else result = await runSpecialists(session, actor, input.message, actor.role === "OWNER" ? input.target : undefined, runId);
        } catch {
          result = { status: "FAILED", reason: "RUN_FAILED", trace: [] };
        }

        let currentAgent: string | null = null;
        for (const step of result.trace ?? []) {
          const agent = step.agent as Agent;
          if (agent !== currentAgent) {
            currentAgent = agent;
            emit({ type: "agent.started", subRunId: randomUUID(), agent, modelId: step.modelId ?? "unknown" });
          }
          const traceId = randomUUID();
          run.trace.push({ traceId, agent, modelId: step.modelId ?? "unknown", tool: step.tool, status: step.status, durationMs: step.durationMs });
          emit({ type: "tool.started", traceId, agent, tool: step.tool, status: "running" });
          emit({ type: "tool.completed", traceId, resultRef: { entityType: "trace", id: traceId }, safeSummary: `${step.tool}: ${step.status}`, durationMs: Math.max(0, Math.round(step.durationMs)), status: step.status });
        }
        const { cards, text } = projectResult(result, actor.role);
        const visibleCards = actor.role === "STAFF" ? cards.map(card => ({ ...card, typedPayload: sanitizeForStaff(card.typedPayload) as Record<string, unknown> })) : cards;
        for (const card of visibleCards) emit({ type: "card.upsert", ...card });
        const agent: Agent = actor.role === "STAFF" ? "STAFF" : "HQ";
        emit({ type: "message.delta", messageId, agent, textDelta: text });
        if (result.status === "FAILED") emit({ type: "run.error", code: "RUN_FAILED", message: "Run failed before completion." });
        const pendingAction = result.status === "AWAITING_INPUT" && result.pendingAction ? result.pendingAction : null;
        if (pendingAction) emit({ type: "run.updated", status: "AWAITING_INPUT", pendingAction });
        run.cards = visibleCards;
        run.pendingAction = pendingAction;
        run.resultRefs = [...new Map(visibleCards.flatMap(card => card.sourceRefs).map(ref => [`${ref.entityType}:${ref.id}`, ref])).values()];
        // Persist the reply before the terminal event so a reload after run.finished always finds it.
        chatStore.appendMessage(scope, thread, { id: messageId, runId, agent, text, status: result.status, createdAt: clock().toISOString(), resultRefs: run.resultRefs, cards: visibleCards });
        run.status = result.status;
        finished = true;
        emit({ type: "run.finished", status: result.status, messageId, resultRefs: run.resultRefs });
      } catch {
        if (!finished) {
          run.status = "FAILED";
          run.pendingAction = null;
          run.cards = [];
          run.resultRefs = [];
          emit({ type: "run.error", code: "RUN_FAILED", message: "Run failed before completion." });
          emit({ type: "run.finished", status: "FAILED", messageId, resultRefs: [] });
        }
      } finally {
        run.finishedAt = clock().toISOString();
        chatStore.saveRun(scope, run);
      }
    }

    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        controller = streamController;
        void execute().catch(() => undefined).finally(() => {
          try {
            controller?.close();
          } catch {
            // already closed by a disconnecting client
          }
        });
      },
      cancel() {
        controller = null;
      },
    });
    return new Response(stream, { status: 200, headers: sseHeaders });
  }

  async function getConversationMessages(request: Request, conversationId: string): Promise<Response> {
    const requestId = randomUUID();
    const auth = await authenticate(request);
    if (!auth) return fail(401, requestId, "UNAUTHENTICATED", "Sign in to continue.");
    if (!canonicalId.safeParse(conversationId).success) return fail(400, requestId, "INVALID_INPUT", "Invalid conversation id.");
    const conversation = chatStore.getConversation(auth.scope, conversationId);
    if (!conversation) return fail(404, requestId, "NOT_FOUND", "Conversation not found.");
    return json(200, { data: { conversationId, messages: conversation.messages }, requestId });
  }

  async function getRun(request: Request, runId: string): Promise<Response> {
    const requestId = randomUUID();
    const auth = await authenticate(request);
    if (!auth) return fail(401, requestId, "UNAUTHENTICATED", "Sign in to continue.");
    if (!canonicalId.safeParse(runId).success) return fail(400, requestId, "INVALID_INPUT", "Invalid run id.");
    const run = chatStore.getRun(auth.scope, runId);
    if (!run) return fail(404, requestId, "NOT_FOUND", "Run not found.");
    return json(200, { data: run, requestId });
  }

  return { postChat, getConversationMessages, getRun };
}

const senjaFixture = { synthetic: true as const, workspace: presetKedaiKopiSenja(0) };
let defaultHandlers: ReturnType<typeof createChatHandlers> | undefined;

/** Route wiring: server-env models, synthetic Senja fixture only, and no session resolver yet, so every request is 401 until Sandy's cookie session lands. */
export function getDefaultChatHandlers() {
  defaultHandlers ??= createChatHandlers({
    resolveActor: () => null,
    readFixture: () => senjaFixture,
    modelResolver: createModelResolver(),
  });
  return defaultHandlers;
}
