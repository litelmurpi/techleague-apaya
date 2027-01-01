import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { formatPct, formatQty, formatRupiah, type BaseUnit } from "../umkm-engine";
import { presetKedaiKopiSenja, type Role } from "../workspace-model";
import { createFixtureContext, parseScopedFixture } from "./context";
import { createForecastRunner } from "./forecast";
import type { Progress } from "./progress";
import { canonicalId, createMemoryStore, createTrustedScope, type MemoryStore } from "./memory";
import { createModelResolver } from "./models";
import { createPromoArtifactStore, type PoDraftRecord, type PosterRecord, type PromoArtifactStore } from "./promo-tools";
import { runReadOnlyAgent, type ForecastRunner, type ModelResolver, type SpecialistRole } from "./read-only";
import { createPromoSession, priceAction, validatePromoSelection, type CompletedPromoPlan, type OpenPromoPlan, type PromoPlan } from "./runtime";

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
type IdempotentRun = { runId: string; payloadHash: string };
type BeginRunInput = {
  conversationId: string | null; clientMessageId: string; payload: MessageRequest | ActionRequest;
  text: string; now: Date; limit: number; windowMs: number;
  selection?: ActionRequest["action"];
  buckets?: string[];
};
type BeginRunResult =
  | { isNew: boolean; run: StoredRun; resumePlan?: PromoPlan }
  | { status: "IDEMPOTENCY_CONFLICT" }
  | { status: "RATE_LIMITED"; retryAt: string }
  | { status: "NOT_FOUND" }
  | { status: "STALE_ACTION" };

type StoreState = {
  conversations: Record<string, { id: string; scope: Scope; createdAt: string; messages: StoredMessage[] }>;
  runs: Record<string, StoredRun & { scope: Scope; pendingPlan?: PromoPlan; plan?: CompletedPromoPlan }>;
  idempotency: Record<string, IdempotentRun>;
  rateLimit: Record<string, string[]>;
};

const sameScope = (a: Scope, b: Scope) =>
  a.workspaceId === b.workspaceId && a.outletId === b.outletId && a.actorId === b.actorId && a.actorRole === b.actorRole;

const RUN_LEASE_MS = 120_000;

/** Serializable chat persistence. Every read is scoped to one actor; anything outside that scope is indistinguishable from absent. */
export function createChatStore(snapshot?: string) {
  const state: StoreState = snapshot ? JSON.parse(snapshot) : { conversations: {}, runs: {}, idempotency: {}, rateLimit: {} };
  const clone = <T>(value: T): T => structuredClone(value);
  // Old local snapshots keyed replay by conversation. Keep the first reservation for an already used ID.
  for (const [key, prior] of Object.entries(state.idempotency)) {
    const segments = key.split(":");
    if (segments.length !== 5) continue;
    const [workspace, outlet, actor, , id] = segments;
    state.idempotency[[workspace, outlet, actor, id].join(":")] ??= prior;
    delete state.idempotency[key];
  }

  function getRun(scope: Scope, runId: string, now = new Date()): StoredRun | null {
    const run = state.runs[runId];
    if (!run || !sameScope(run.scope, scope)) return null;
    if (run.status === "RUNNING" && now.getTime() >= Date.parse(run.createdAt) + RUN_LEASE_MS) {
      const conversation = state.conversations[run.conversationId];
      if (!conversation || !sameScope(conversation.scope, scope)) return null;
      const messageId = randomUUID();
      const createdAt = now.toISOString();
      const agent = scope.actorRole === "STAFF" ? "STAFF" : "HQ";
      const text = "Permintaan ini terhenti sebelum selesai. Silakan kirim pesan baru.";
      run.events = [
        { type: "run.started", conversationId: run.conversationId, status: "RUNNING", runId, createdAt, seq: 0 },
        { type: "message.delta", messageId, agent, textDelta: text, runId, createdAt, seq: 1 },
        { type: "run.error", code: "RUN_TIMEOUT", message: "Run stopped before completion.", runId, createdAt, seq: 2 },
        { type: "run.finished", status: "FAILED", messageId, resultRefs: [], runId, createdAt, seq: 3 },
      ];
      run.status = "FAILED";
      run.finishedAt = createdAt;
      conversation.messages.push({ id: messageId, runId, agent, text, status: "FAILED", createdAt, cards: [], resultRefs: [] });
    }
    const data: Partial<typeof run> = clone(run);
    delete data.scope;
    delete data.pendingPlan;
    delete data.plan;
    return data as StoredRun;
  }

  return {
    snapshot: () => JSON.stringify(state),
    getConversation(scope: Scope, id: string) {
      const conversation = state.conversations[id];
      return conversation && sameScope(conversation.scope, scope) ? clone({ id, messages: conversation.messages }) : null;
    },
    getRun,
    // Reserve the turn atomically with quota, replay, and the latest price selection check.
    beginRun(scope: Scope, input: BeginRunInput): BeginRunResult {
      const existing = input.conversationId ? state.conversations[input.conversationId] : null;
      if (input.conversationId && (!existing || !sameScope(existing.scope, scope))) return { status: "NOT_FOUND" };
      const key = [scope.workspaceId, scope.outletId, scope.actorId, input.clientMessageId].join(":");
      const payloadHash = createHash("sha256").update(JSON.stringify({ ...input.payload, role: scope.actorRole })).digest("hex");
      const prior = state.idempotency[key];
      if (prior) {
        if (prior.payloadHash !== payloadHash) return { status: "IDEMPOTENCY_CONFLICT" };
        const run = getRun(scope, prior.runId, input.now);
        return run ? { isNew: false, run } : { status: "NOT_FOUND" };
      }
      let resumePlan: PromoPlan | undefined;
      if (input.selection) {
        const last = existing?.messages.at(-1);
        const previous = last ? state.runs[last.runId] : undefined;
        const plan = previous?.pendingPlan;
        const { planId, version, priceIdr } = input.selection;
        if (!previous || !sameScope(previous.scope, scope) || previous.conversationId !== input.conversationId ||
          previous.status !== "AWAITING_INPUT" || !plan || plan.id !== planId || plan.version !== version ||
          !plan.options.includes(priceIdr)) return { status: "STALE_ACTION" };
        resumePlan = clone(plan);
      }
      const buckets = new Set(input.buckets ?? [`${scope.workspaceId}:${scope.actorId}`]);
      const nowMs = input.now.getTime();
      const recentByBucket = [...buckets].map(bucket => [bucket,
        (state.rateLimit[bucket] ?? []).filter(at => Date.parse(at) > nowMs - input.windowMs)] as const);
      const blockedUntil = recentByBucket.flatMap(([, recent]) => recent.length >= input.limit
        ? [Date.parse(recent[recent.length - input.limit]) + input.windowMs] : []);
      if (blockedUntil.length) {
        return { status: "RATE_LIMITED", retryAt: new Date(Math.max(...blockedUntil)).toISOString() };
      }
      const createdAt = input.now.toISOString();
      const conversation = existing ?? { id: randomUUID(), scope: { ...scope }, createdAt, messages: [] };
      const run: StoredRun = {
        runId: randomUUID(), conversationId: conversation.id, status: "RUNNING", pendingAction: null,
        resultRefs: [], cards: [], trace: [], events: [], createdAt, finishedAt: null,
      };
      conversation.messages.push({
        id: randomUUID(), runId: run.runId, agent: null, text: input.text, status: "COMPLETED",
        createdAt, resultRefs: [], cards: [],
      });
      state.conversations[conversation.id] = conversation;
      state.runs[run.runId] = clone({ ...run, scope });
      state.idempotency[key] = { runId: run.runId, payloadHash };
      for (const [bucket, recent] of recentByBucket) state.rateLimit[bucket] = [...recent, createdAt];
      return { isNew: true, run, resumePlan };
    },
    // Persist the terminal run and its reply together before exposing run.finished to the client.
    finishRun(scope: Scope, run: StoredRun, message: StoredMessage | null, pendingPlan?: PromoPlan, plan?: CompletedPromoPlan) {
      const existing = run.finishedAt ? getRun(scope, run.runId, new Date(run.finishedAt)) : null;
      const conversation = state.conversations[run.conversationId];
      if (!existing || existing.status !== "RUNNING" || existing.conversationId !== run.conversationId ||
        !conversation || !sameScope(conversation.scope, scope)) {
        throw new Error("Run scope or state denied.");
      }
      const stored = clone({ ...run, scope, pendingPlan, plan });
      if (message) conversation.messages.push(clone(message));
      state.runs[run.runId] = stored;
    },
  };
}

type StoreOperations = Omit<ReturnType<typeof createChatStore>, "snapshot">;
export type ChatStore = {
  [K in keyof StoreOperations]: (...args: Parameters<StoreOperations[K]>) =>
    ReturnType<StoreOperations[K]> | Promise<ReturnType<StoreOperations[K]>>;
};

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
  plan?: CompletedPromoPlan; finance?: unknown; stock?: unknown; poDraft?: unknown; poster?: unknown; pendingAction?: PendingAction;
  results?: { tool: string; result: unknown }[]; replies?: { agent: string; results?: { tool: string; result: unknown }[] }[];
};

const dayFormat = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "UTC" });
const dayYearFormat = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** "21 Des sampai 27 Des"; the year is written only when the period crosses one. */
function periodText(start: string, last: string) {
  const format = start.slice(0, 4) === last.slice(0, 4) ? dayFormat : dayYearFormat;
  const day = (date: string) => format.format(Date.parse(date));
  return start === last ? day(last) : `${day(start)} sampai ${day(last)}`;
}
/** 35 is written "35%", 43.18 stays "43,18%". */
const percentText = (value: number) => formatPct(value).replace(",00%", "%");

type ToolResult = { status?: string; data?: unknown; offerName?: string; itemName?: string; issues?: { name: string }[] };

/** One sentence per tool result, from its typed payload. Empty when the card says it all. */
function toolAnswer(tool: string, { status, data, offerName, itemName, issues }: ToolResult, role: Role) {
  if (tool === "get_inventory_status" || tool === "get_operational_stock") {
    if (status === "not_found") return "Bahan itu belum ditemukan di outlet ini.";
    const stock = data as { name: string; available: number | null; unit: BaseUnit } | null;
    if (stock?.available === null) return `Stok ${stock.name} belum dicatat.`;
    if (status === "ok" && stock) return `Stok ${stock.name} tersisa ${formatQty(stock.available, stock.unit)}.`;
  }
  if (status === "ok" && Array.isArray(data)) {
    if (tool === "get_my_tasks") {
      const open = data.filter(task => task.status === "OPEN").length;
      return open ? `Ada ${open} tugas yang belum selesai.` : "Tidak ada tugas yang belum selesai.";
    }
    if (tool === "get_active_promotions") {
      return data.length ? `Ada ${data.length} promo aktif.` : "Belum ada promo aktif.";
    }
  }
  if (role !== "OWNER") return "";
  if (tool === "evaluate_margin" || tool === "get_offer_cost") {
    if (status === "not_found") return "Menu yang ditanyakan belum ditemukan di daftar menu aktif.";
    if (status === "missing_data" && offerName) {
      return `HPP ${offerName} belum bisa dihitung. Data ${(issues ?? []).map(issue => issue.name).join(", ") || "resep"} belum lengkap.`;
    }
  }
  if (tool === "evaluate_margin" && status === "ok" && data) {
    const margin = data as { offerName: string; marginPctDisplay: number; thresholdPct: number; passes: boolean };
    return `Margin ${margin.offerName} ${percentText(margin.marginPctDisplay)} ${margin.passes ? "memenuhi" : "di bawah"} batas ${percentText(margin.thresholdPct)}.`;
  }
  if (tool === "get_offer_cost" && status === "ok" && data) {
    const cost = data as { offerName: string; hppIdr: number };
    return `HPP ${cost.offerName} ${formatRupiah(cost.hppIdr)} per porsi.`;
  }
  if (tool === "compare_supplier_quotes") {
    if (status === "not_found") return "Bahan untuk dibandingkan suppliernya belum ditemukan.";
    if (status === "missing_data") return `Belum ada penawaran supplier aktif untuk ${itemName ?? "bahan itu"}.`;
    const [best] = (data ?? []) as { supplierName: string; totalIdr: number; leadTimeDays: number }[];
    if (status === "ok" && best) return `Supplier ${itemName ?? "bahan itu"} yang disarankan ${best.supplierName}, ${formatRupiah(best.totalIdr)}, dikirim ${best.leadTimeDays} hari.`;
  }
  if (tool === "get_sales_summary") {
    if (status === "missing_data") return "Catatan penjualan untuk periode itu belum lengkap.";
    const sales = data as { start: string; endExclusive: string; units: number; revenueIdr: number; grossProfitIdr: number } | null;
    if (status === "ok" && sales) {
      const last = new Date(Date.parse(sales.endExclusive) - 86_400_000).toISOString().slice(0, 10);
      return `Pada ${periodText(sales.start, last)}, terjual ${sales.units} porsi dengan omzet ${formatRupiah(sales.revenueIdr)} dan laba kotor ${formatRupiah(sales.grossProfitIdr)}.`;
    }
  }
  if (tool === "get_demand_pattern") {
    if (status === "missing_data") return "Pola penjualan akhir pekan dan hari kerja belum tersedia.";
    const pattern = (data as { value?: { weekendMean: number; weekdayMean: number } } | null)?.value;
    if (status === "ok" && pattern) {
      const daily = (n: number) => n.toFixed(1).replace(".", ",");
      return `Rata-rata penjualan outlet per hari mencapai ${daily(pattern.weekendMean)} porsi pada akhir pekan dan ${daily(pattern.weekdayMean)} porsi pada hari kerja.`;
    }
  }
  return "";
}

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
  const answers: string[] = [];
  for (const read of reads) {
    const outcome = (read.result ?? {}) as ToolResult;
    const { status, data } = outcome;
    const answer = toolAnswer(read.tool, outcome, role);
    if (answer && !answers.includes(answer)) answers.push(answer);
    cards.push({ cardId: randomUUID(), kind: "tool_result", typedPayload: { tool: read.tool, agent: read.agent, status, data: data ?? null }, sourceRefs: refsOf(read.result) });
  }

  const totalIdr = stock?.data && typeof stock.data.totalIdr === "number" ? stock.data.totalIdr : null;
  const held = [
    ...new Set(((stock?.data?.drafts ?? []) as { blockReasons?: string[] }[]).flatMap(d => d.blockReasons ?? [])),
    ...((stock?.data?.missingStock ?? []) as { name: string }[]).map(item => `Stok ${item.name} belum dicatat.`),
  ];
  const margin = finance?.result?.data;
  const text = result.pendingAction && result.reason === "PRICE_CONTEXT_UNAVAILABLE"
    ? "Data usaha sementara tidak dapat dibaca. Pilihan harga masih terbuka. Silakan pilih lagi."
    : result.pendingAction && result.reason === "OPEN_PLAN_EXISTS"
    ? `Harga ${formatRupiah(result.pendingAction.options[0])} lolos margin, tetapi rencana lain untuk menu ini masih terbuka. Gantikan rencana itu, atau putuskan dulu di Persetujuan.`
    : result.pendingAction && margin?.passes === false && typeof margin.marginPctDisplay === "number" && typeof margin.thresholdPct === "number"
      ? `Margin ${percentText(margin.marginPctDisplay)} di bawah batas ${percentText(margin.thresholdPct)}. Pilih harga untuk melanjutkan: ${result.pendingAction.options.map(formatRupiah).join(", ")}.`
    : result.pendingAction ? `Pilih harga untuk melanjutkan: ${result.pendingAction.options.map(formatRupiah).join(", ")}.`
    : result.status === "FAILED" ? "Permintaan belum dapat diproses. Silakan coba lagi."
    : result.status === "AWAITING_INPUT" && held.length ? `Harga lolos margin, tetapi rencana belum disimpan. ${held.join(" ")}`
    : result.reason === "NO_PROMO_MENU" ? "Tambahkan menu di Data Usaha sebelum membuat promo."
    : result.reason === "PROMO_MENU_UNKNOWN" ? "Menu promo belum ditemukan. Sebutkan nama menu aktif yang ingin dipromosikan."
    : result.reason === "PROMO_INPUT_UNCLEAR" ? "Sebutkan nama menu, jumlah, dan harga jual per porsi untuk promo ini."
    : result.reason === "ONE_MENU_PER_PLAN" ? "Satu rencana promo hanya untuk satu menu. Sebut satu menu dengan satu jumlah, lalu kirim menu lain di permintaan terpisah."
    : answers.length ? answers.join(" ")
    : result.status === "AWAITING_INPUT" ? "Butuh klarifikasi atau data tambahan sebelum melanjutkan."
    : role === "OWNER" && totalIdr !== null ? `Rencana lolos margin. Estimasi pembelian bahan ${formatRupiah(totalIdr)} (simulasi; tidak ada PO yang disetujui).`
      + (draft ? ` Draft PO v${draft.version} menunggu persetujuan owner.` : "") + (poster ? " Poster promo PNG siap ditinjau." : "")
    : "Selesai. Lihat kartu hasil.";
  return { cards, text };
}

type PromoChat = ReturnType<typeof createPromoSession>;
type LiveSession = { promoBusy?: boolean; history: Map<SpecialistRole, string[]>; busy: boolean };

/** `recentRequests`: the last messages of this user in the thread, for a server that has not seen the thread before. */
type OutletMemory = { store: MemoryStore; readFixture: () => unknown; recentRequests?: string[] };
export type ChatMemoryLoader = (
  scope: Pick<ActorAuth, "workspaceId" | "outletId">,
  thread: { actor: ActorAuth; threadId: string },
) => Promise<OutletMemory | null>;

export type ChatDeps = ChatSessionResolver & (
  | { readFixture: (actor: ActorAuth) => unknown; loadMemory?: never }
  | { loadMemory: ChatMemoryLoader; readFixture?: never }
) & {
  modelResolver: ModelResolver;
  chatStore?: ChatStore;
  memoryStore?: MemoryStore;
  artifactStore?: PromoArtifactStore;
  forecastRunner?: ForecastRunner;
  clock?: () => Date;
  rateLimit?: { limit: number; windowMs: number };
  runBuckets?: (actor: ActorAuth, request: Request) => string[];
  getOpenPlan?: (actor: ActorAuth, offerId: string) => Promise<OpenPromoPlan | null>;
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
  const sessions = new Map<string, LiveSession>();

  async function authenticate(request: Request): Promise<{ actor: ActorAuth; scope: Scope } | null> {
    const parsed = actorSchema.safeParse(await deps.resolveActor(request));
    if (!parsed.success) return null;
    const actor = parsed.data;
    return { actor, scope: { workspaceId: actor.workspaceId, outletId: actor.outletId, actorId: actor.actorId, actorRole: actor.role } };
  }

  function promoFor(actor: ActorAuth, memory: OutletMemory, progress: Progress) {
    return createPromoSession(memory.readFixture, actor.workspaceId, deps.modelResolver, {
      memoryStore: memory.store, outletId: actor.outletId, artifactStore, clock: clockMs, progress,
      getOpenPlan: deps.getOpenPlan ? offerId => deps.getOpenPlan!(actor, offerId) : undefined,
    });
  }

  function sessionFor(conversationId: string, actor: ActorAuth): LiveSession {
    const key = JSON.stringify([actor.workspaceId, actor.outletId, actor.actorId, actor.role, conversationId]);
    const existing = sessions.get(key);
    if (existing) return existing;
    const created: LiveSession = { history: new Map(), busy: false };
    sessions.set(key, created);
    return created;
  }

  /** Staff, PERSONAL and MULTI_MENTION routes: read-only specialists with role-scoped business tools from the shared artifact store. */
  async function runSpecialists(session: LiveSession, actor: ActorAuth, message: string, target: MessageRequest["target"], runId: string, memory: OutletMemory, progress: Progress): Promise<RawResult> {
    if (session.busy) return { status: "FAILED", reason: "SESSION_BUSY", trace: [] };
    session.busy = true;
    try {
      const fixture = memory.readFixture();
      const { workspaceId, outletId, actorId, role } = actor;
      const agents: SpecialistRole[] = role === "STAFF" ? ["STAFF"] : target?.agents ?? [];
      const signal = AbortSignal.timeout(45_000);
      const replies = [];
      for (const agent of agents) {
        const context = createFixtureContext(fixture, { workspaceId, outletId, actorRole: role, agent });
        const history = session.history.get(agent) ?? memory.recentRequests ?? [];
        const result = await runReadOnlyAgent(agent, context, deps.modelResolver, message, signal, history, {
          fixture, workspaceId, outletId, actorId, artifactStore, memoryStore: memory.store, forecastRunner, clock: clockMs,
          ...(agent === "FINANCE" ? { trustedScope: createTrustedScope({ workspaceId, outletId, agentRole: "FINANCE", runId }) } : {}),
        }, progress);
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
      if (deps.readFixture) parseScopedFixture(deps.readFixture(actor), { workspaceId: actor.workspaceId, outletId: actor.outletId });
    } catch {
      return fail(403, requestId, "FORBIDDEN", "Outlet context unavailable for this session.");
    }

    const text = "action" in input ? `Pilih harga ${formatRupiah(input.action.priceIdr)}` : input.message;
    const started = await chatStore.beginRun(scope, {
      conversationId: input.conversationId ?? null, clientMessageId: input.clientMessageId, payload: input,
      text, now: clock(), limit, windowMs, buckets: deps.runBuckets?.(actor, request), selection: "action" in input ? input.action : undefined,
    });
    if ("status" in started) {
      switch (started.status) {
        case "NOT_FOUND": return fail(404, requestId, "NOT_FOUND", "Conversation or run not found.");
        case "STALE_ACTION": return fail(409, requestId, "STALE_ACTION", "Price selection is stale; reload the conversation.");
        case "IDEMPOTENCY_CONFLICT": return fail(409, requestId, "IDEMPOTENCY_CONFLICT", "clientMessageId was already used with a different payload.");
        case "RATE_LIMITED": return fail(429, requestId, "RATE_LIMITED", "Too many chat runs; try again later.", { retryAt: started.retryAt });
      }
    }
    const { run, resumePlan } = started;
    if (!started.isNew) {
      if (run.status === "RUNNING") return fail(409, requestId, "RUN_IN_PROGRESS", "Run is still in progress; reload it from /api/chat/runs.");
      const refusal = run.events.find(event => event.type === "run.error" && (event.code === "PLAN_CHANGED" || event.code === "STALE_ACTION"));
      if (refusal?.type === "run.error") return fail(409, requestId, refusal.code, refusal.message);
      return replay(run);
    }
    const { runId, conversationId: thread } = run;

    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    const record = (body: EventBody) => {
      const event = { ...(actor.role === "STAFF" ? sanitizeForStaff(body) as EventBody : body), runId, seq: run.events.length, createdAt: clock().toISOString() } as ChatEvent;
      run.events.push(event);
      return event;
    };
    const send = (event: ChatEvent) => {
      try {
        controller?.enqueue(frame(event));
      } catch {
        controller = null; // Client left; the run still completes and persists for reload.
      }
    };
    const emit = (body: EventBody) => send(record(body));
    const agent: Agent = actor.role === "STAFF" ? "STAFF" : "HQ";

    async function finish(reply: StoredMessage, pendingPlan?: PromoPlan, resultEvents: EventBody[] = [], plan?: CompletedPromoPlan) {
      const before = run.events.length;
      for (const event of resultEvents) record(event);
      run.status = reply.status;
      run.finishedAt = clock().toISOString();
      if (reply.status === "RUNNING") throw new Error("Expected a terminal reply.");
      record({ type: "run.finished", status: reply.status, messageId: reply.id, resultRefs: run.resultRefs });
      try {
        await chatStore.finishRun(scope, run, reply, pendingPlan, plan);
      } catch (error) {
        run.events.length = before;
        throw error;
      }
      for (const event of run.events.slice(before)) send(event);
    }

    function failedReply(messageId: string, text: string): StoredMessage {
      run.pendingAction = null;
      run.cards = [];
      run.resultRefs = [];
      return { id: messageId, runId, agent, text, status: "FAILED", createdAt: clock().toISOString(), resultRefs: [], cards: [] };
    }

    async function loadRunMemory(): Promise<OutletMemory> {
      if (deps.loadMemory) {
        const loaded = await deps.loadMemory({ workspaceId: scope.workspaceId, outletId: scope.outletId }, { actor, threadId: thread });
        if (!loaded) throw new Error("Outlet memory unavailable.");
        const fixture = loaded.readFixture();
        parseScopedFixture(fixture, scope);
        return { store: loaded.store, readFixture: () => fixture, recentRequests: loaded.recentRequests };
      }
      const readFixture = deps.readFixture;
      const fixture = readFixture(actor);
      return { store: memoryStore, readFixture: () => fixture };
    }

    const memoryForRun = loadRunMemory();
    let selectionCheckFailed = false;
    if ("action" in input && resumePlan) {
      let stale;
      try {
        const memory = await memoryForRun;
        const open = deps.getOpenPlan && await deps.getOpenPlan(actor, resumePlan.input.offerId);
        stale = validatePromoSelection(memory.readFixture(), scope, resumePlan, input.action.priceIdr, open);
      } catch {
        selectionCheckFailed = true;
      }
      if (stale) {
        const message = "Pilihan harga sudah tidak berlaku. Muat ulang percakapan.";
        const reply = failedReply(randomUUID(), message);
        try {
          await finish(reply, undefined, [
            { type: "run.started", conversationId: thread, status: "RUNNING" },
            { type: "message.delta", messageId: reply.id, agent, textDelta: message },
            { type: "run.error", code: stale, message },
          ]);
        } catch {
          return fail(503, requestId, "RUN_FAILED", "Gagal menyimpan status run.");
        }
        return fail(409, requestId, stale, message);
      }
    }

    // The steps go out while the agents work. Cards and text wait for the commit in `finish`.
    let currentAgent: string | null = null;
    let stepsOpen = true; // a tool that outlives its run must not write behind the result
    const progress: Progress = {
      agent(name, modelId) {
        if (!stepsOpen || name === currentAgent) return;
        currentAgent = name;
        emit({ type: "agent.started", subRunId: randomUUID(), agent: name as Agent, modelId });
      },
      tool({ agent: name, modelId, tool }) {
        progress.agent(name, modelId);
        const traceId = randomUUID();
        const by = name as Agent;
        if (stepsOpen) emit({ type: "tool.started", traceId, agent: by, tool, status: "running" });
        return (status, durationMs) => {
          if (!stepsOpen) return;
          run.trace.push({ traceId, agent: by, modelId, tool, status, durationMs });
          emit({ type: "tool.completed", traceId, resultRef: { entityType: "trace", id: traceId }, safeSummary: `${tool}: ${status}`, durationMs: Math.max(0, Math.round(durationMs)), status });
        };
      },
    };

    async function execute() {
      const messageId = randomUUID();
      try {
        emit({ type: "run.started", conversationId: thread, status: "RUNNING" });
        const session = sessionFor(thread, actor);
        let result: RawResult;
        let promo: PromoChat | undefined;
        try {
          const memory = await memoryForRun;
          if (selectionCheckFailed) throw new Error("Price selection context unavailable.");

          if ("action" in input || (actor.role === "OWNER" && (input.target?.mode ?? "HQ") === "HQ")) {
            if (session.promoBusy) throw new Error("Promo session busy.");
            session.promoBusy = true;
            try {
              promo = promoFor(actor, memory, progress);
              result = "action" in input
                ? await promo.selectPrice(input.action, resumePlan) as RawResult
                : await promo.start(input.message) as RawResult;
            } finally {
              session.promoBusy = false;
            }
          } else {
            result = await runSpecialists(session, actor, input.message, actor.role === "OWNER" ? input.target : undefined, runId, memory, progress);
          }
        } catch {
          result = selectionCheckFailed && resumePlan
            ? { status: "AWAITING_INPUT", reason: "PRICE_CONTEXT_UNAVAILABLE", pendingAction: priceAction(resumePlan) }
            : { status: "FAILED", reason: "RUN_FAILED", trace: [] };
        }

        stepsOpen = false;
        const { cards, text } = projectResult(result, actor.role);
        const visibleCards = actor.role === "STAFF" ? cards.map(card => ({ ...card, typedPayload: sanitizeForStaff(card.typedPayload) as Record<string, unknown> })) : cards;
        const resultEvents: EventBody[] = visibleCards.map(card => ({ type: "card.upsert", ...card }));
        resultEvents.push({ type: "message.delta", messageId, agent, textDelta: text });
        if (result.status === "FAILED") resultEvents.push({ type: "run.error", code: "RUN_FAILED", message: "Run failed before completion." });
        const pendingAction = result.status === "AWAITING_INPUT" && result.pendingAction ? result.pendingAction : null;
        if (pendingAction) resultEvents.push({ type: "run.updated", status: "AWAITING_INPUT", pendingAction });
        run.cards = visibleCards;
        run.pendingAction = pendingAction;
        run.resultRefs = [...new Map(visibleCards.flatMap(card => card.sourceRefs).map(ref => [`${ref.entityType}:${ref.id}`, ref])).values()];
        await finish({
          id: messageId, runId, agent, text, status: result.status, createdAt: clock().toISOString(),
          resultRefs: run.resultRefs, cards: visibleCards,
        }, pendingAction ? promo?.getPendingPlan() ?? resumePlan : undefined, resultEvents, result.plan);
      } catch {
        const message = "Permintaan belum dapat disimpan. Silakan coba lagi.";
        await finish(failedReply(messageId, message), undefined, [
          { type: "message.delta", messageId, agent, textDelta: message },
          { type: "run.error", code: "RUN_FAILED", message },
        ]);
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
    const conversation = await chatStore.getConversation(auth.scope, conversationId);
    if (!conversation) return fail(404, requestId, "NOT_FOUND", "Conversation not found.");
    return json(200, { data: { items: conversation.messages, nextCursor: null }, requestId });
  }

  async function getRun(request: Request, runId: string): Promise<Response> {
    const requestId = randomUUID();
    const auth = await authenticate(request);
    if (!auth) return fail(401, requestId, "UNAUTHENTICATED", "Sign in to continue.");
    if (!canonicalId.safeParse(runId).success) return fail(400, requestId, "INVALID_INPUT", "Invalid run id.");
    const run = await chatStore.getRun(auth.scope, runId, clock());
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
