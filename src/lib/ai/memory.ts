import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { calculateOfferHpp, evaluateCampaign, normalizeQty } from "../umkm-engine";
import type { Role } from "../workspace-model";
import { parseScopedFixture, type ScopedFixture } from "./context";
import type { AgentRole } from "./models";

// ---------------------------------------------------------------------------
// Shared schemas
// ---------------------------------------------------------------------------

const isoDate = z.iso.date();
const isoDateTime = z.iso.datetime();
const count = z.number().int().nonnegative();
const sourceKindSchema = z.enum(["actual", "forecast", "synthetic"]);
const observedSourceKind = z.enum(["actual", "synthetic"]);
const baseUnitSchema = z.enum(["g", "ml", "pcs"]);
const ENTITY_TYPES = [
  "workspace", "outlet", "offer", "item", "sales_history", "stock_event", "pos_correction", "receipt",
  "plan", "campaign_evaluation", "promo_outcome", "stock_shortage_episode", "insight", "supplier_quote",
  "stock_movement", "staff_task", "po_draft", "promo_plan",
] as const;
/** Committed correction refs allowed per insight kind; stock corrections stay operational (never finance/supplier refs). */
const CORRECTION_TYPES: Record<"WEEKDAY_WEEKEND_DEMAND" | "PROMO_OUTCOME" | "STOCK_SHORTAGE_EPISODE", readonly string[]> = {
  WEEKDAY_WEEKEND_DEMAND: ["pos_correction"],
  PROMO_OUTCOME: ["pos_correction", "campaign_evaluation"],
  STOCK_SHORTAGE_EPISODE: ["item", "stock_movement", "staff_task", "stock_event", "receipt"],
};
/** Evidence a stock episode/insight may cite; never supplier or finance refs. */
const STOCK_REF_TYPES: readonly string[] = ["item", "stock_event", "stock_movement", "staff_task", "po_draft", "receipt"];
/** Refs Staff may see in any projection. */
const STAFF_REF_TYPES: readonly string[] = ["workspace", "outlet", "offer", "item", "stock_event", "stock_movement", "staff_task", "receipt"];
/** Canonical business IDs that may enter prompts. */
export const canonicalId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const typedRefSchema = z.object({
  entityType: z.enum(ENTITY_TYPES),
  id: z.string().min(1).max(200),
  version: z.union([z.number().int().positive(), z.string().min(1).max(80)]).optional(),
  asOf: isoDateTime.optional(),
  sourceKind: sourceKindSchema,
  sourceHash: z.string().min(1).max(128).optional(),
});
const periodSchema = z.object({ start: isoDate, endExclusive: isoDate }).refine(p => p.start < p.endExclusive, "Period must be non-empty.");

export type SourceKind = z.infer<typeof sourceKindSchema>;
export type TypedRef = z.infer<typeof typedRefSchema>;
export type ServiceStatus = "ok" | "missing_data" | "forbidden" | "not_found" | "invalid_input" | "stale" | "conflict" | "blocked" | "upstream_error";
export type ServiceIssue = { code: string; message?: string; field?: string };
export type ServiceEnvelope<T = unknown> = { status: ServiceStatus; data?: T; sourceRefs?: TypedRef[]; issues?: ServiceIssue[] };

const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;

const demandValueSchema = z.object({
  periodStart: isoDate, periodEndExclusive: isoDate,
  closedDays: z.number().int().positive(), weekendDays: z.number().int().positive(), weekdayDays: z.number().int().positive(),
  weekendUnits: count, weekdayUnits: count, totalUnits: count,
  weekendMean: z.number().nonnegative(), weekdayMean: z.number().nonnegative(), relativeLiftPct: z.number().nullable(),
  coverage: z.number().min(0).max(1), sourceKind: observedSourceKind,
}).refine(v => v.closedDays === v.weekendDays + v.weekdayDays && v.totalUnits === v.weekendUnits + v.weekdayUnits
  && close(v.weekendMean, v.weekendUnits / v.weekendDays) && close(v.weekdayMean, v.weekdayUnits / v.weekdayDays)
  && (v.weekdayMean === 0 ? v.relativeLiftPct === null
    : v.relativeLiftPct !== null && close(v.relativeLiftPct, ((v.weekendMean - v.weekdayMean) / v.weekdayMean) * 100)),
"Demand arithmetic mismatch.");

const promoFields = z.object({
  offerId: canonicalId, planId: canonicalId, planVersion: z.number().int().positive(),
  targetQty: z.number().int().positive(), actualUnitsSold: count,
  priceIdr: z.number().int().positive().safe(), hppIdr: count,
  targetRevenueIdr: count, actualRevenueIdr: count, actualCogsIdr: count,
  actualGrossProfitIdr: z.number().int(), achievementPct: z.number().nonnegative(),
  /** The units the till recorded, with the HPP stored on those sales. Only the rest costs the HPP of the plan. */
  posUnits: count.optional(), posCogsIdr: count.optional(),
});
function matchesCampaign(v: z.infer<typeof promoFields>) {
  try {
    const e = evaluateCampaign(v.targetQty, v.actualUnitsSold, v.priceIdr, v.hppIdr, { units: v.posUnits ?? 0, cogsIdr: v.posCogsIdr ?? 0 });
    return e.targetRevenueIdr === v.targetRevenueIdr && e.actualRevenueIdr === v.actualRevenueIdr
      && e.actualCogsIdr === v.actualCogsIdr && e.actualGrossProfitIdr === v.actualGrossProfitIdr && close(e.achievementPct, v.achievementPct);
  } catch {
    return false;
  }
}
const CAMPAIGN_MISMATCH = "Campaign arithmetic does not match evaluateCampaign.";
const promoValueSchema = promoFields.refine(matchesCampaign, CAMPAIGN_MISMATCH);

const episodeSummarySchema = z.object({ itemId: z.string().min(1), unit: baseUnitSchema, episodeCount: count, openEpisodeCount: count })
  .refine(v => v.openEpisodeCount <= v.episodeCount, "openEpisodeCount exceeds episodeCount.");

const insightCommon = {
  subjectRef: typedRefSchema, periodStart: isoDate, periodEndExclusive: isoDate, asOf: isoDateTime,
  metricVersion: z.string().min(1).max(40), method: z.string().min(1).max(80), unit: z.string().min(1).max(40),
  sampleCount: count, coverage: z.number().min(0).max(1), sourceKind: observedSourceKind,
  sourceRefs: z.array(typedRefSchema).min(1).max(20), sourceHash: z.string().min(8).max(128),
};
const SUBJECT_TYPES = { WEEKDAY_WEEKEND_DEMAND: ["workspace", "offer"], PROMO_OUTCOME: ["offer"], STOCK_SHORTAGE_EPISODE: ["item"] } as const;

export const insightInputSchema = z.discriminatedUnion("kind", [
  z.object({ ...insightCommon, kind: z.literal("WEEKDAY_WEEKEND_DEMAND"), value: demandValueSchema.nullable() }),
  z.object({ ...insightCommon, kind: z.literal("PROMO_OUTCOME"), value: promoValueSchema.nullable() }),
  z.object({ ...insightCommon, kind: z.literal("STOCK_SHORTAGE_EPISODE"), value: episodeSummarySchema.nullable() }),
]).superRefine((input, ctx) => {
  const fail = (message: string, path: string) => ctx.addIssue({ code: "custom", message, path: [path] });
  if (input.periodStart >= input.periodEndExclusive) fail("Period must be non-empty.", "periodEndExclusive");
  if (!(SUBJECT_TYPES[input.kind] as readonly string[]).includes(input.subjectRef.entityType)) fail("Subject type not allowed for kind.", "subjectRef");
  if ([input.subjectRef, ...input.sourceRefs].some(ref => ref.sourceKind !== input.sourceKind)) fail("Refs must share the insight sourceKind.", "sourceRefs");
  if (input.kind === "STOCK_SHORTAGE_EPISODE" && input.sourceRefs.some(ref => !STOCK_REF_TYPES.includes(ref.entityType))) fail("Stock insight may cite stock evidence only.", "sourceRefs");
  if (input.kind === "WEEKDAY_WEEKEND_DEMAND" && input.sampleCount > (Date.parse(input.periodEndExclusive) - Date.parse(input.periodStart)) / 86_400_000) {
    fail("sampleCount exceeds calendar days in period.", "sampleCount");
  }
  if (!input.value) return;
  if (input.kind === "WEEKDAY_WEEKEND_DEMAND") {
    const v = input.value;
    if (v.periodStart !== input.periodStart || v.periodEndExclusive !== input.periodEndExclusive) fail("Value period differs from insight period.", "value");
    if (v.sourceKind !== input.sourceKind || v.closedDays !== input.sampleCount || !close(v.coverage, input.coverage)) fail("Value evidence differs from insight metadata.", "value");
  }
  if (input.kind === "PROMO_OUTCOME" && input.value.offerId !== input.subjectRef.id) fail("Outcome offer differs from subject.", "value");
  if (input.kind === "STOCK_SHORTAGE_EPISODE" && input.value.itemId !== input.subjectRef.id) fail("Episode item differs from subject.", "value");
});
export type InsightInput = z.input<typeof insightInputSchema>;
export type InsightKind = InsightInput["kind"];

const insightMetaSchema = z.object({
  id: z.string().min(1), workspaceId: z.string().min(1), outletId: z.string().min(1),
  status: z.enum(["CURRENT", "STALE", "SUPERSEDED", "INSUFFICIENT_DATA"]), revision: z.number().int().positive(),
  producerRunId: z.string().min(1), createdAt: isoDateTime, supersedesId: z.string().optional(), staleBy: typedRefSchema.optional(),
});
const insightRecordSchema = z.intersection(insightInputSchema, insightMetaSchema);
export type BusinessInsight = z.infer<typeof insightRecordSchema>;
const insightIdentity = (i: Pick<BusinessInsight, "kind" | "subjectRef" | "periodStart" | "periodEndExclusive" | "metricVersion">) =>
  [i.kind, `${i.subjectRef.entityType}:${i.subjectRef.id}`, i.periodStart, i.periodEndExclusive, i.metricVersion].join("|");

const promoOutcomeInputSchema = promoFields.extend({
  asOf: isoDateTime, sourceKind: observedSourceKind, sourceRefs: z.array(typedRefSchema).min(1).max(20),
  recommendationSummary: z.string().max(500).optional(),
  ownerDecision: z.enum(["APPROVED", "REJECTED", "MODIFIED", "PENDING"]).optional(),
}).refine(matchesCampaign, CAMPAIGN_MISMATCH)
  .refine(o => o.sourceRefs.every(ref => ref.sourceKind === o.sourceKind), "Refs must share the outcome sourceKind.");
export type PromoOutcomeInput = z.input<typeof promoOutcomeInputSchema>;
const promoOutcomeRecordSchema = z.intersection(promoOutcomeInputSchema, z.object({
  id: z.string().min(1), workspaceId: z.string().min(1), outletId: z.string().min(1),
  payloadHash: z.string().min(1), producerRunId: z.string().min(1), createdAt: isoDateTime,
}));
export type PromoOutcomeRecord = z.infer<typeof promoOutcomeRecordSchema>;
export type PromoOutcomeSummary = {
  outcomeId: string; planId: string; planVersion: number; offerId: string; actualUnits: number; targetUnits: number;
  sourceKind: SourceKind; asOf: string; ownerDecision: PromoOutcomeRecord["ownerDecision"] | null;
};

const stockRefSchema = typedRefSchema.refine(ref => STOCK_REF_TYPES.includes(ref.entityType), "Stock evidence ref required.");
export const stockEventSchema = z.object({
  eventId: z.string().min(1), itemId: z.string().min(1), available: z.number().nonnegative(), threshold: z.number().positive(),
  unit: baseUnitSchema, asOf: isoDateTime, sourceKind: observedSourceKind, outcomeRef: stockRefSchema.optional(),
});
export type StockEventInput = z.input<typeof stockEventSchema>;
const episodeSchema = z.object({
  id: z.string().min(1), workspaceId: z.string().min(1), outletId: z.string().min(1),
  itemId: z.string().min(1), episodeId: z.string().min(1), status: z.enum(["OPEN", "CLOSED"]),
  unit: baseUnitSchema, threshold: z.number().positive(), availableAtOpen: z.number().nonnegative(), openedAt: isoDateTime,
  /** The line at recovery, when it moved with the recent use; otherwise it is `threshold`. */
  thresholdAtClose: z.number().nonnegative().optional(),
  availableAtClose: z.number().nonnegative().optional(), closedAt: isoDateTime.optional(),
  eventIds: z.array(z.string().min(1)).min(1), sourceKind: observedSourceKind, sourceRefs: z.array(stockRefSchema).min(1),
  outcomeRef: stockRefSchema.optional(), updatedAt: isoDateTime,
}).superRefine((e, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: "custom", message });
  if (!(e.availableAtOpen < e.threshold)) fail("Episode must open below threshold.");
  if (e.status === "OPEN" && (e.closedAt !== undefined || e.availableAtClose !== undefined)) fail("Open episode cannot carry close facts.");
  if (e.status === "CLOSED" && (e.closedAt === undefined || e.availableAtClose === undefined || e.availableAtClose < (e.thresholdAtClose ?? e.threshold)
    || Date.parse(e.closedAt) < Date.parse(e.openedAt))) fail("Closed episode needs closedAt >= openedAt and availableAtClose >= threshold.");
});
export type StockShortageEpisode = z.infer<typeof episodeSchema>;

const threadEntrySchema = z.object({
  id: z.string().min(1), workspaceId: z.string().min(1), outletId: z.string().min(1), threadId: z.string().min(1),
  actorId: z.string().min(1), actorRole: z.enum(["OWNER", "STAFF"]), agentRole: z.enum(["HQ", "FINANCE", "OPS", "CREATIVE", "STAFF"]),
  content: z.string().min(1).max(4000), planRef: typedRefSchema.optional(), createdAt: isoDateTime,
});
export type ThreadEntry = z.infer<typeof threadEntrySchema>;

const snapshotSchema = z.object({
  version: z.literal(2),
  insights: z.array(insightRecordSchema),
  promoOutcomes: z.array(promoOutcomeRecordSchema),
  episodes: z.array(episodeSchema),
  stockEvents: z.array(z.object({ workspaceId: z.string(), outletId: z.string(), itemId: z.string(), eventId: z.string(), asOf: isoDateTime, eventHash: z.string() })),
  threads: z.array(threadEntrySchema),
  appliedCorrections: z.array(z.string()).default([]),
}).superRefine((snap, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: "custom", message });
  const current = snap.insights.filter(i => i.status === "CURRENT");
  if (snap.insights.some(i => (i.status === "CURRENT" && i.value === null) || (i.status === "INSUFFICIENT_DATA" && i.value !== null))) fail("CURRENT needs a value; INSUFFICIENT_DATA must not have one.");
  const currentKeys = current.map(i => `${i.workspaceId}|${i.outletId}|${insightIdentity(i)}`);
  if (new Set(currentKeys).size !== currentKeys.length) fail("Duplicate CURRENT insight for one identity.");
  const openKeys = snap.episodes.filter(e => e.status === "OPEN").map(e => `${e.workspaceId}|${e.outletId}|${e.itemId}`);
  if (new Set(openKeys).size !== openKeys.length) fail("Duplicate OPEN episode for one item.");
});

// ---------------------------------------------------------------------------
// Scope, trust and role policy
// ---------------------------------------------------------------------------

export type ActorScope = { workspaceId: string; outletId: string; actorRole: Role; agentRole: AgentRole; actorId?: string; threadId?: string };
export type TrustedScope = Readonly<ActorScope & { principalId: string }>;

const trustedScopes = new WeakSet<object>();
const OWNER_AGENTS: readonly AgentRole[] = ["HQ", "FINANCE", "OPS", "CREATIVE"];

/** Server-side constructor for job/run principals; only objects created here pass write gates. */
export function createTrustedScope(principal: { workspaceId: string; outletId: string; agentRole: AgentRole; runId?: string; jobId?: string }): TrustedScope {
  const principalId = principal.runId ?? principal.jobId;
  if (!principalId?.trim() || !principal.workspaceId?.trim() || !principal.outletId?.trim() || !OWNER_AGENTS.includes(principal.agentRole)) {
    throw new Error("Invalid trusted principal.");
  }
  const scope = Object.freeze({ workspaceId: principal.workspaceId, outletId: principal.outletId, actorRole: "OWNER" as const, agentRole: principal.agentRole, principalId });
  trustedScopes.add(scope);
  return scope;
}

const READERS = {
  cost: ["HQ", "FINANCE", "OPS"],
  hpp: ["HQ", "FINANCE"],
  stock: ["HQ", "OPS", "STAFF"],
  quotes: ["HQ", "FINANCE", "OPS"],
  policy: ["HQ", "FINANCE", "OPS"],
  promoFull: ["HQ", "FINANCE"],
  promoSummary: ["HQ", "FINANCE", "OPS", "CREATIVE"],
  episodes: ["HQ", "OPS", "STAFF"],
  WEEKDAY_WEEKEND_DEMAND: ["HQ", "FINANCE", "OPS"],
  PROMO_OUTCOME: ["HQ", "FINANCE"],
  STOCK_SHORTAGE_EPISODE: ["HQ", "OPS", "STAFF"],
} satisfies Record<string, AgentRole[]>;
const WRITER: Record<InsightKind, AgentRole> = { WEEKDAY_WEEKEND_DEMAND: "FINANCE", PROMO_OUTCOME: "FINANCE", STOCK_SHORTAGE_EPISODE: "OPS" };
const TASK_ROLES: Record<string, readonly AgentRole[]> = {
  PROMO_PLANNING: ["HQ", "FINANCE", "OPS", "CREATIVE"],
  FINANCE_REPORT: ["HQ", "FINANCE"],
  STOCK_CHECK: ["HQ", "OPS"],
  CREATIVE_COPY: ["HQ", "CREATIVE"],
  STAFF_OPERATIONAL: ["STAFF"],
};
export const RELATION_TYPES = ["OFFER_TO_ITEM", "ITEM_TO_QUOTE", "ENTITY_TO_INSIGHT", "ENTITY_TO_OUTCOME"] as const;
export type RelationType = (typeof RELATION_TYPES)[number];
const MAX_ITEMS = 20;

const can = (scope: ActorScope, what: keyof typeof READERS) => (READERS[what] as readonly AgentRole[]).includes(scope.agentRole);
const fail = (status: ServiceStatus, code: string, message?: string): ServiceEnvelope<never> => ({ status, issues: [{ code, ...(message ? { message } : {}) }] });
const zodIssues = (error: z.ZodError): ServiceIssue[] =>
  error.issues.slice(0, 10).map(issue => ({ code: "INVALID_FIELD", field: issue.path.join("."), message: issue.message }));
const hashJson = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const refKey = (ref: { entityType: string; id: string }) => `${ref.entityType}:${ref.id}`;
const clone = structuredClone;

function scopeIssue(scope: ActorScope): ServiceEnvelope<never> | null {
  if (!scope?.workspaceId?.trim() || !scope.outletId?.trim()) return fail("forbidden", "INVALID_SCOPE");
  const ok = scope.actorRole === "STAFF" ? scope.agentRole === "STAFF" : scope.actorRole === "OWNER" && OWNER_AGENTS.includes(scope.agentRole);
  return ok ? null : fail("forbidden", "FORBIDDEN_AGENT");
}

function writeIssue(scope: ActorScope, kind: InsightKind): ServiceEnvelope<never> | null {
  if (!trustedScopes.has(scope)) return fail("forbidden", "UNTRUSTED_WRITE", "Use createTrustedScope for job/run writes.");
  return scope.agentRole === WRITER[kind] ? null : fail("forbidden", "FORBIDDEN_WRITER", `${scope.agentRole} cannot write ${kind}.`);
}

/** workspace/outlet refs must name the caller's own tenant. */
function foreignRef(scope: ActorScope, refs: TypedRef[]) {
  return refs.some(ref => (ref.entityType === "workspace" && ref.id !== scope.workspaceId) || (ref.entityType === "outlet" && ref.id !== scope.outletId));
}

function readFixtureScoped(scope: ActorScope, readFixture: () => unknown): { fx: ScopedFixture } | ServiceEnvelope<never> {
  try {
    return { fx: parseScopedFixture(readFixture(), scope) };
  } catch (error) {
    return error instanceof z.ZodError ? fail("invalid_input", "INVALID_FIXTURE") : fail("forbidden", "SCOPE_DENIED", (error as Error).message);
  }
}

function entityExists(fx: ScopedFixture, ref: TypedRef) {
  if (ref.entityType === "workspace") return ref.id === fx.workspace.id;
  if (ref.entityType === "offer") return fx.workspace.offers.some(offer => offer.id === ref.id);
  if (ref.entityType === "item") return fx.workspace.items.some(item => item.id === ref.id);
  return false;
}

/** Caller refs into a fixture must match its identity: synthetic, unversioned, and current when a hash is supplied. */
function rootIssue(fx: ScopedFixture, ref: TypedRef): ServiceEnvelope<never> | null {
  if (!["workspace", "offer", "item"].includes(ref.entityType)) return fail("invalid_input", "UNSUPPORTED_ENTITY", ref.entityType);
  if (ref.sourceKind !== "synthetic" || ref.version !== undefined) return fail("invalid_input", "ROOT_PROVENANCE_MISMATCH", refKey(ref));
  if (ref.sourceHash && ref.sourceHash !== fx.sourceHash) return fail("stale", "ROOT_SOURCE_CHANGED", refKey(ref));
  return entityExists(fx, ref) ? null : fail("not_found", "ENTITY_NOT_FOUND", refKey(ref));
}

/** A synthetic fixture can only back synthetic evidence naming its own workspace, outlet and entities. */
function fixtureEvidenceIssue(fx: ScopedFixture, sourceKind: SourceKind, refs: TypedRef[]): ServiceEnvelope<never> | null {
  if (sourceKind !== "synthetic" || refs.some(ref => ref.sourceKind !== "synthetic")) return fail("invalid_input", "SOURCE_KIND_MISMATCH", "Fixture evidence is synthetic.");
  for (const ref of refs.filter(r => ["workspace", "offer", "item"].includes(r.entityType))) {
    const bad = rootIssue(fx, ref);
    if (bad) return bad;
  }
  const foreign = refs.find(ref => (["workspace", "offer", "item"].includes(ref.entityType) && !entityExists(fx, ref))
    || (ref.entityType === "sales_history" && ref.id !== fx.workspace.id) || (ref.entityType === "outlet" && ref.id !== fx.outletId));
  return foreign ? fail("not_found", "ENTITY_NOT_FOUND", refKey(foreign)) : null;
}

/** Staff projections keep operational refs only. */
const refsFor = (scope: ActorScope, refs: TypedRef[]) => (scope.agentRole === "STAFF" ? refs.filter(ref => STAFF_REF_TYPES.includes(ref.entityType)) : refs);
const episodeView = (scope: ActorScope, e: StockShortageEpisode): StockShortageEpisode => {
  const { outcomeRef, ...rest } = structuredClone(e);
  const keepOutcome = outcomeRef && refsFor(scope, [outcomeRef]).length > 0;
  return { ...rest, eventIds: rest.eventIds.slice(-MAX_ITEMS), sourceRefs: refsFor(scope, rest.sourceRefs).slice(-MAX_ITEMS), ...(keepOutcome ? { outcomeRef } : {}) };
};
const insightView = (scope: ActorScope, i: BusinessInsight): BusinessInsight => {
  const { staleBy, ...copy } = structuredClone(i);
  const keepStaleBy = staleBy && refsFor(scope, [staleBy]).length > 0;
  return { ...copy, sourceRefs: refsFor(scope, copy.sourceRefs), ...(keepStaleBy ? { staleBy } : {}) };
};

const summarize = (o: PromoOutcomeRecord): PromoOutcomeSummary => ({
  outcomeId: o.id, planId: o.planId, planVersion: o.planVersion, offerId: o.offerId, actualUnits: o.actualUnitsSold,
  targetUnits: o.targetQty, sourceKind: o.sourceKind, asOf: o.asOf, ownerDecision: o.ownerDecision ?? null,
});
const byNewest = <T extends { asOf?: string; createdAt?: string; updatedAt?: string }>(a: T, b: T) =>
  Date.parse(b.asOf ?? b.updatedAt ?? b.createdAt ?? "") - Date.parse(a.asOf ?? a.updatedAt ?? a.createdAt ?? "");
const limitSchema = z.number().int().min(1).max(MAX_ITEMS).default(MAX_ITEMS);

export type RelatedNode = { ref: TypedRef; label: string; data: Record<string, unknown> };
export type RelatedEdge = { from: TypedRef; relationType: RelationType; to: TypedRef; data?: Record<string, unknown> };

const relatedParamsSchema = z.object({
  entityRef: typedRefSchema,
  relationTypes: z.array(z.enum(RELATION_TYPES)).min(1).default([...RELATION_TYPES]),
  depth: z.number().int().min(1).default(2).transform(d => Math.min(d, 2)),
  limit: z.number().int().min(1).default(MAX_ITEMS).transform(l => Math.min(l, MAX_ITEMS)),
});
const taskParamsSchema = z.object({
  taskType: z.string().min(1),
  entityRefs: z.array(typedRefSchema).max(MAX_ITEMS).default([]),
  threadRef: z.string().min(1).optional(),
  planRef: z.string().min(1).optional(),
  period: periodSchema.optional(),
}).refine(p => p.entityRefs.length > 0 || p.planRef, "entityRefs or planRef is required.");
const listInsightsSchema = z.object({
  subjectRefs: z.array(typedRefSchema).max(MAX_ITEMS).optional(),
  kinds: z.array(z.enum(["WEEKDAY_WEEKEND_DEMAND", "PROMO_OUTCOME", "STOCK_SHORTAGE_EPISODE"])).optional(),
  period: periodSchema.optional(),
  includeHistorical: z.boolean().default(false),
  limit: limitSchema,
});
const invalidateSchema = z.object({
  correctionRef: typedRefSchema.refine(ref => ref.sourceKind !== "forecast", "Correction must be committed actual/synthetic evidence."),
  kind: z.enum(["WEEKDAY_WEEKEND_DEMAND", "PROMO_OUTCOME", "STOCK_SHORTAGE_EPISODE"]),
  subjectRef: typedRefSchema.optional(),
  period: periodSchema.optional(),
}).refine(p => p.subjectRef || p.period, "Invalidation needs kind plus subjectRef or period.")
  .refine(p => CORRECTION_TYPES[p.kind].includes(p.correctionRef.entityType), "correctionRef type not allowed for this kind.");

// ---------------------------------------------------------------------------
// Store (fixture/in-memory adapter of the spec §4 service boundary)
// ---------------------------------------------------------------------------

export function createMemoryStore(initialSnapshot?: string | unknown) {
  const raw = typeof initialSnapshot === "string" ? JSON.parse(initialSnapshot) : initialSnapshot;
  const state: z.infer<typeof snapshotSchema> = raw === undefined
    ? { version: 2, insights: [], promoOutcomes: [], episodes: [], stockEvents: [], threads: [], appliedCorrections: [] }
    : snapshotSchema.parse(raw);
  const now = () => new Date().toISOString();
  const inScope = (scope: ActorScope) => (r: { workspaceId: string; outletId: string }) => r.workspaceId === scope.workspaceId && r.outletId === scope.outletId;
  const readableInsight = (scope: ActorScope) => (i: BusinessInsight) => inScope(scope)(i) && can(scope, i.kind);
  const visibleThread = (scope: ActorScope) => (e: ThreadEntry) => inScope(scope)(e) && !!scope.threadId && !!scope.actorId
    && e.threadId === scope.threadId && e.actorId === scope.actorId && e.actorRole === scope.actorRole
    && (e.agentRole === scope.agentRole || (scope.agentRole === "HQ" && e.actorRole === "OWNER"));
  const insightNodeData = (i: BusinessInsight) => ({
    kind: i.kind, status: i.status, value: i.value, unit: i.unit, periodStart: i.periodStart,
    periodEndExclusive: i.periodEndExclusive, coverage: i.coverage, sourceKind: i.sourceKind,
  });
  const promoView = (scope: ActorScope, o: PromoOutcomeRecord) => (can(scope, "promoFull") ? clone(o) : summarize(o));

  function fixtureCheck(scope: ActorScope, readFixture: (() => unknown) | undefined, sourceKind: SourceKind, refs: TypedRef[]) {
    if (!readFixture) return null;
    const read = readFixtureScoped(scope, readFixture);
    return "fx" in read ? fixtureEvidenceIssue(read.fx, sourceKind, refs) : read;
  }

  return {
    serialize: () => JSON.stringify(state),

    appendThreadEntry(scope: ActorScope, entry: { content: string; planRef?: TypedRef }): ServiceEnvelope<ThreadEntry> {
      const denied = scopeIssue(scope);
      if (denied) return denied;
      if (!scope.threadId?.trim() || !scope.actorId?.trim()) return fail("invalid_input", "THREAD_PARTICIPANT_REQUIRED");
      const parsed = threadEntrySchema.safeParse({
        id: randomUUID(), workspaceId: scope.workspaceId, outletId: scope.outletId, threadId: scope.threadId, actorId: scope.actorId,
        actorRole: scope.actorRole, agentRole: scope.agentRole, content: entry.content, planRef: entry.planRef, createdAt: now(),
      });
      if (!parsed.success) return { status: "invalid_input", issues: zodIssues(parsed.error) };
      state.threads.push(parsed.data);
      return { status: "ok", data: clone(parsed.data) };
    },

    upsertInsight(scope: TrustedScope, input: InsightInput, opts: { readFixture?: () => unknown } = {}): ServiceEnvelope<{ insight: BusinessInsight; idempotentReplay: boolean }> {
      if (!trustedScopes.has(scope)) return fail("forbidden", "UNTRUSTED_WRITE");
      const parsed = insightInputSchema.safeParse(input);
      if (!parsed.success) return { status: "invalid_input", issues: zodIssues(parsed.error) };
      const next = parsed.data;
      const denied = writeIssue(scope, next.kind);
      if (denied) return denied;
      if (foreignRef(scope, [next.subjectRef, ...next.sourceRefs])) return fail("forbidden", "CROSS_SCOPE_REF");
      const missing = fixtureCheck(scope, opts.readFixture, next.sourceKind, [next.subjectRef, ...next.sourceRefs]);
      if (missing) return missing;

      const identity = insightIdentity;
      const chain = state.insights.filter(i => inScope(scope)(i) && identity(i) === identity(next)).sort((a, b) => a.revision - b.revision);
      const head = chain.at(-1);
      const seen = chain.find(i => i.sourceHash === next.sourceHash);
      if (seen && seen === head && (head.status === "CURRENT" || head.status === "INSUFFICIENT_DATA")) {
        return { status: head.status === "CURRENT" ? "ok" : "missing_data", data: { insight: clone(head), idempotentReplay: true }, sourceRefs: clone(head.sourceRefs) };
      }
      // A stale or superseded hash is never reactivated: recomputation after a correction must change the source hash.
      if (seen) {
        return seen === head
          ? { status: "stale", data: { insight: clone(seen), idempotentReplay: false }, issues: [{ code: "STALE_SOURCE_HASH" }] }
          : { status: "conflict", data: { insight: clone(seen), idempotentReplay: false }, issues: [{ code: "OBSOLETE_SOURCE_HASH" }] };
      }

      const revision = (head?.revision ?? 0) + 1;
      const record = insightRecordSchema.safeParse({
        ...next, id: `ins_${hashJson([scope.workspaceId, scope.outletId, identity(next), revision]).slice(0, 20)}`,
        workspaceId: scope.workspaceId, outletId: scope.outletId, status: next.value === null ? "INSUFFICIENT_DATA" : "CURRENT",
        revision, producerRunId: scope.principalId, createdAt: now(), ...(head ? { supersedesId: head.id } : {}),
      });
      if (!record.success) return { status: "invalid_input", issues: zodIssues(record.error) };
      if (head) head.status = "SUPERSEDED";
      state.insights.push(record.data);
      return { status: record.data.status === "CURRENT" ? "ok" : "missing_data", data: { insight: clone(record.data), idempotentReplay: false }, sourceRefs: clone(record.data.sourceRefs) };
    },

    listRelevantInsights(scope: ActorScope, params: z.input<typeof listInsightsSchema> = {}): ServiceEnvelope<Array<BusinessInsight & { isHistorical: boolean }>> {
      const denied = scopeIssue(scope);
      if (denied) return denied;
      const parsed = listInsightsSchema.safeParse(params);
      if (!parsed.success) return { status: "invalid_input", issues: zodIssues(parsed.error) };
      const p = parsed.data;
      if (p.kinds?.some(kind => !can(scope, kind))) return fail("forbidden", "FORBIDDEN_INSIGHT_KIND");
      const subjects = p.subjectRefs && new Set(p.subjectRefs.map(refKey));
      const data = state.insights
        .filter(readableInsight(scope))
        .filter(i => (!p.kinds || p.kinds.includes(i.kind)) && (!subjects || subjects.has(refKey(i.subjectRef)))
          && (!p.period || (i.periodStart >= p.period.start && i.periodEndExclusive <= p.period.endExclusive))
          && (i.status === "CURRENT" || (p.includeHistorical && i.status !== "INSUFFICIENT_DATA")))
        .sort((a, b) => Number(b.status === "CURRENT") - Number(a.status === "CURRENT") || b.revision - a.revision)
        .slice(0, p.limit)
        .map(i => ({ ...insightView(scope, i), isHistorical: i.status !== "CURRENT" }));
      return { status: "ok", data };
    },

    invalidateInsights(scope: TrustedScope, params: z.input<typeof invalidateSchema>): ServiceEnvelope<{
      invalidated: Array<Pick<BusinessInsight, "id" | "kind" | "subjectRef" | "periodStart" | "periodEndExclusive">>; idempotentReplay: boolean;
    }> {
      if (!trustedScopes.has(scope)) return fail("forbidden", "UNTRUSTED_WRITE");
      const parsed = invalidateSchema.safeParse(params);
      if (!parsed.success) return { status: "invalid_input", issues: zodIssues(parsed.error) };
      const p = parsed.data;
      const denied = writeIssue(scope, p.kind);
      if (denied) return denied;
      // One correction may target several subjects/periods; each target is applied once.
      const correctionKey = hashJson([scope.workspaceId, scope.outletId, p.kind, refKey(p.correctionRef), p.correctionRef.version ?? null,
        p.correctionRef.sourceKind, p.subjectRef ? refKey(p.subjectRef) : null, p.period ?? null]);
      if (state.appliedCorrections.includes(correctionKey)) return { status: "ok", data: { invalidated: [], idempotentReplay: true } };
      const invalidated = state.insights
        .filter(i => inScope(scope)(i) && i.status === "CURRENT" && i.kind === p.kind && i.sourceKind === p.correctionRef.sourceKind && (!p.subjectRef || refKey(i.subjectRef) === refKey(p.subjectRef))
          && (!p.period || (i.periodStart < p.period.endExclusive && i.periodEndExclusive > p.period.start)))
        .map(i => {
          i.status = "STALE";
          i.staleBy = clone(p.correctionRef);
          return { id: i.id, kind: i.kind, subjectRef: clone(i.subjectRef), periodStart: i.periodStart, periodEndExclusive: i.periodEndExclusive };
        });
      state.appliedCorrections.push(correctionKey);
      return { status: "ok", data: { invalidated, idempotentReplay: false } };
    },

    recordPromoOutcome(scope: TrustedScope, input: PromoOutcomeInput, opts: { readFixture?: () => unknown } = {}): ServiceEnvelope<{ outcome: PromoOutcomeRecord; idempotentReplay: boolean }> {
      if (!trustedScopes.has(scope)) return fail("forbidden", "UNTRUSTED_WRITE");
      const denied = writeIssue(scope, "PROMO_OUTCOME");
      if (denied) return denied;
      const parsed = promoOutcomeInputSchema.safeParse(input);
      if (!parsed.success) return { status: "invalid_input", issues: zodIssues(parsed.error) };
      const o = parsed.data;
      if (foreignRef(scope, o.sourceRefs)) return fail("forbidden", "CROSS_SCOPE_REF");
      const missing = fixtureCheck(scope, opts.readFixture, o.sourceKind, [{ entityType: "offer", id: o.offerId, sourceKind: o.sourceKind }, ...o.sourceRefs]);
      if (missing) return missing;

      const id = `out_${hashJson([scope.workspaceId, scope.outletId, o.planId, o.planVersion, o.offerId]).slice(0, 20)}`;
      const payloadHash = hashJson(o);
      const existing = state.promoOutcomes.find(r => r.id === id);
      if (existing) {
        return existing.payloadHash === payloadHash
          ? { status: "ok", data: { outcome: clone(existing), idempotentReplay: true }, sourceRefs: clone(existing.sourceRefs) }
          : fail("conflict", "IDEMPOTENCY_CONFLICT", "Different outcome for same plan version.");
      }
      const record = promoOutcomeRecordSchema.parse({ ...o, id, workspaceId: scope.workspaceId, outletId: scope.outletId, payloadHash, producerRunId: scope.principalId, createdAt: now() });
      state.promoOutcomes.push(record);
      return { status: "ok", data: { outcome: clone(record), idempotentReplay: false }, sourceRefs: clone(record.sourceRefs) };
    },

    /** Full financial records: HQ/Finance only. */
    listPromoOutcomes(scope: ActorScope, filter: { offerId?: string; planId?: string; limit?: number } = {}): ServiceEnvelope<PromoOutcomeRecord[]> {
      const denied = scopeIssue(scope);
      if (denied) return denied;
      if (!can(scope, "promoFull")) return fail("forbidden", "FORBIDDEN_OUTCOMES");
      const limit = limitSchema.safeParse(filter.limit);
      if (!limit.success) return fail("invalid_input", "INVALID_LIMIT");
      const data = state.promoOutcomes.filter(o => inScope(scope)(o) && (!filter.offerId || o.offerId === filter.offerId) && (!filter.planId || o.planId === filter.planId))
        .sort(byNewest).slice(0, limit.data).map(o => clone(o));
      return { status: "ok", data };
    },

    /** Typed, free-text-free outcome refs for any owner agent. */
    listPromoOutcomeSummaries(scope: ActorScope, filter: { offerId: string; limit?: number }): ServiceEnvelope<PromoOutcomeSummary[]> {
      const denied = scopeIssue(scope);
      if (denied) return denied;
      if (!can(scope, "promoSummary")) return fail("forbidden", "FORBIDDEN_OUTCOMES");
      const limit = limitSchema.safeParse(filter.limit);
      if (!canonicalId.safeParse(filter.offerId).success || !limit.success) return fail("invalid_input", "INVALID_FILTER");
      const data = state.promoOutcomes.filter(o => inScope(scope)(o) && o.offerId === filter.offerId).sort(byNewest).slice(0, limit.data).map(summarize);
      return { status: "ok", data };
    },

    /** Committed stock threshold/recovery event → episode lifecycle. Episode identity derives from its opening event. */
    recordStockEvent(scope: TrustedScope, input: StockEventInput, opts: { readFixture?: () => unknown } = {}): ServiceEnvelope<{
      action: "OPENED" | "APPENDED" | "CLOSED" | "NO_ACTIVE_EPISODE" | "REPLAY"; episode?: StockShortageEpisode;
    }> {
      if (!trustedScopes.has(scope)) return fail("forbidden", "UNTRUSTED_WRITE");
      const denied = writeIssue(scope, "STOCK_SHORTAGE_EPISODE");
      if (denied) return denied;
      const parsed = stockEventSchema.safeParse(input);
      if (!parsed.success) return { status: "invalid_input", issues: zodIssues(parsed.error) };
      const event = parsed.data;
      if (opts.readFixture) {
        const read = readFixtureScoped(scope, opts.readFixture);
        if (!("fx" in read)) return read;
        const item = read.fx.workspace.items.find(entry => entry.id === event.itemId);
        if (!item) return fail("not_found", "ENTITY_NOT_FOUND", `item:${event.itemId}`);
        if (item.baseUnit !== event.unit) return fail("invalid_input", "UNIT_MISMATCH");
        const evidence = fixtureEvidenceIssue(read.fx, event.sourceKind, event.outcomeRef ? [event.outcomeRef] : []);
        if (evidence) return evidence;
      }
      if (event.outcomeRef && event.outcomeRef.sourceKind !== event.sourceKind) return fail("invalid_input", "SOURCE_KIND_MISMATCH");

      const sameItem = (r: { workspaceId: string; outletId: string; itemId: string }) => inScope(scope)(r) && r.itemId === event.itemId;
      const eventHash = hashJson(event);
      const prior = state.stockEvents.find(e => inScope(scope)(e) && e.eventId === event.eventId);
      if (prior) {
        if (prior.eventHash !== eventHash) return fail("conflict", "EVENT_ID_REUSED");
        const episode = state.episodes.find(e => sameItem(e) && e.eventIds.includes(event.eventId));
        return { status: "ok", data: { action: "REPLAY", ...(episode ? { episode: episodeView(scope, episode) } : {}) } };
      }
      const latest = state.stockEvents.filter(sameItem).reduce((max, e) => Math.max(max, Date.parse(e.asOf)), -Infinity);
      if (Date.parse(event.asOf) < latest) return fail("stale", "OUT_OF_ORDER_EVENT", "Event predates the latest processed event for this item.");

      const open = state.episodes.find(e => sameItem(e) && e.status === "OPEN");
      if (open && (open.unit !== event.unit || open.threshold !== event.threshold)) return fail("conflict", "EPISODE_POLICY_CHANGED");
      if (open && open.sourceKind !== event.sourceKind) return fail("conflict", "SOURCE_KIND_MISMATCH", "Event sourceKind differs from the open episode.");
      const ref: TypedRef = { entityType: "stock_event", id: event.eventId, asOf: event.asOf, sourceKind: event.sourceKind };
      const extend = (e: StockShortageEpisode) => ({ ...e, eventIds: [...e.eventIds, event.eventId], sourceRefs: [...e.sourceRefs, ref], updatedAt: event.asOf });
      const below = event.available < event.threshold;
      const action = below ? (open ? "APPENDED" : "OPENED") : open ? "CLOSED" : "NO_ACTIVE_EPISODE";
      const candidate = action === "OPENED" ? {
        id: `ep_${hashJson([scope.workspaceId, scope.outletId, event.itemId, event.eventId]).slice(0, 20)}`,
        workspaceId: scope.workspaceId, outletId: scope.outletId, itemId: event.itemId, episodeId: `ep:${event.itemId}:${event.eventId}`,
        status: "OPEN", unit: event.unit, threshold: event.threshold, availableAtOpen: event.available, openedAt: event.asOf,
        eventIds: [event.eventId], sourceKind: event.sourceKind, sourceRefs: [ref], updatedAt: event.asOf,
      } : action === "APPENDED" ? extend(open!)
        : action === "CLOSED" ? { ...extend(open!), status: "CLOSED", closedAt: event.asOf, availableAtClose: event.available, outcomeRef: event.outcomeRef }
          : undefined;
      let episode: StockShortageEpisode | undefined;
      if (candidate) {
        const checked = episodeSchema.safeParse(candidate);
        if (!checked.success) return { status: "invalid_input", issues: zodIssues(checked.error) };
        episode = checked.data;
        if (open) state.episodes[state.episodes.indexOf(open)] = episode;
        else state.episodes.push(episode);
      }
      state.stockEvents.push({ workspaceId: scope.workspaceId, outletId: scope.outletId, itemId: event.itemId, eventId: event.eventId, asOf: event.asOf, eventHash });
      return { status: "ok", data: { action, ...(episode ? { episode: clone(episode) } : {}) }, sourceRefs: [clone(ref)] };
    },

    listStockEpisodes(scope: ActorScope, filter: { itemId?: string; limit?: number } = {}): ServiceEnvelope<StockShortageEpisode[]> {
      const denied = scopeIssue(scope);
      if (denied) return denied;
      if (!can(scope, "episodes")) return fail("forbidden", "FORBIDDEN_EPISODES");
      const limit = limitSchema.safeParse(filter.limit);
      if (!limit.success) return fail("invalid_input", "INVALID_LIMIT");
      const data = state.episodes.filter(e => inScope(scope)(e) && (!filter.itemId || e.itemId === filter.itemId)).sort(byNewest).slice(0, limit.data).map(e => episodeView(scope, e));
      return { status: "ok", data };
    },

    getRelatedContext(scope: ActorScope, readFixture: () => unknown, params: z.input<typeof relatedParamsSchema>): ServiceEnvelope<{ nodes: RelatedNode[]; edges: RelatedEdge[]; truncated: boolean; sourceHash: string }> {
      const denied = scopeIssue(scope);
      if (denied) return denied;
      const parsed = relatedParamsSchema.safeParse(params);
      if (!parsed.success) return { status: "invalid_input", issues: zodIssues(parsed.error) };
      const { entityRef, relationTypes, depth, limit } = parsed.data;
      const read = readFixtureScoped(scope, readFixture);
      if (!("fx" in read)) return read;
      const { fx } = read;
      const badRoot = rootIssue(fx, entityRef);
      if (badRoot) return badRoot;

      const fixtureRef = (entityType: TypedRef["entityType"], id: string): TypedRef => ({ entityType, id, sourceKind: "synthetic", sourceHash: fx.sourceHash });
      const nodes = new Map<string, RelatedNode>();
      const edges: RelatedEdge[] = [];
      const edgeKeys = new Set<string>();
      let truncated = false;
      const addNode = (node: RelatedNode) => {
        if (nodes.has(refKey(node.ref))) return true;
        if (nodes.size >= limit) return !(truncated = true);
        nodes.set(refKey(node.ref), node);
        return true;
      };
      const link = (from: TypedRef, relationType: RelationType, node: RelatedNode, data?: Record<string, unknown>) => {
        const key = `${refKey(from)}>${relationType}>${refKey(node.ref)}`;
        if (edgeKeys.has(key)) return true;
        if (edges.length >= limit || !addNode(node)) return !(truncated = true);
        edgeKeys.add(key);
        edges.push({ from, relationType, to: node.ref, ...(data ? { data } : {}) });
        return true;
      };
      const itemNode = (item: ScopedFixture["workspace"]["items"][number]): RelatedNode => ({
        ref: fixtureRef("item", item.id), label: item.name,
        data: { name: item.name, baseUnit: item.baseUnit, ...(can(scope, "stock") ? { stock: item.stock } : {}), ...(can(scope, "cost") ? { unitCostIdr: item.unitCostIdr } : {}) },
      });
      const memoryNodes = (ref: TypedRef): Array<[RelationType, RelatedNode]> => [
        ...state.insights.filter(i => readableInsight(scope)(i) && i.status === "CURRENT" && refKey(i.subjectRef) === refKey(ref))
          .map((i): [RelationType, RelatedNode] => ["ENTITY_TO_INSIGHT", { ref: { entityType: "insight", id: i.id, version: i.revision, asOf: i.asOf, sourceKind: i.sourceKind, sourceHash: i.sourceHash }, label: i.kind, data: insightNodeData(i) }]),
        ...(ref.entityType === "offer" && can(scope, "promoSummary") ? state.promoOutcomes.filter(o => inScope(scope)(o) && o.offerId === ref.id).sort(byNewest)
          .map((o): [RelationType, RelatedNode] => ["ENTITY_TO_OUTCOME", { ref: { entityType: "promo_outcome", id: o.id, asOf: o.asOf, sourceKind: o.sourceKind }, label: "PROMO_OUTCOME", data: summarize(o) }]) : []),
        ...(ref.entityType === "item" && can(scope, "episodes") ? state.episodes.filter(e => inScope(scope)(e) && e.itemId === ref.id).sort(byNewest)
          .map((e): [RelationType, RelatedNode] => ["ENTITY_TO_OUTCOME", { ref: { entityType: "stock_shortage_episode", id: e.id, asOf: e.updatedAt, sourceKind: e.sourceKind }, label: e.status, data: episodeView(scope, e) }]) : []),
      ];

      const root = fixtureRef(entityRef.entityType, entityRef.id);
      const offer = fx.workspace.offers.find(o => entityRef.entityType === "offer" && o.id === entityRef.id);
      const rootItem = fx.workspace.items.find(i => entityRef.entityType === "item" && i.id === entityRef.id);
      addNode(offer ? { ref: root, label: offer.name, data: { name: offer.name, isBundle: offer.isBundle, referencePriceIdr: fx.referencePricesIdr?.[offer.id] ?? null } }
        : rootItem ? itemNode(rootItem)
          : { ref: root, label: fx.workspace.name, data: { name: fx.workspace.name, outletName: fx.workspace.outletName } });

      let frontier = [root];
      for (let level = 0; level < depth && frontier.length && !truncated; level++) {
        const nextFrontier: TypedRef[] = [];
        for (const from of frontier) {
          for (const [relationType, node] of memoryNodes(from)) {
            if (relationTypes.includes(relationType) && !link(from, relationType, node)) break;
          }
          const fromOffer = from.entityType === "offer" ? fx.workspace.offers.find(o => o.id === from.id) : undefined;
          if (fromOffer && relationTypes.includes("OFFER_TO_ITEM")) {
            // Repeated BOM lines for one item become one edge carrying the summed base-unit quantity.
            const lines = new Map<string, { qty: number; issue?: string }>();
            for (const comp of fromOffer.components) {
              const item = fx.workspace.items.find(i => i.id === comp.itemId);
              if (!item) continue;
              const norm = normalizeQty(comp.qty, comp.unit ?? item.baseUnit, item.baseUnit);
              const line = lines.get(item.id) ?? { qty: 0 };
              lines.set(item.id, norm.ok ? { ...line, qty: line.qty + norm.qty } : { ...line, issue: norm.reason });
            }
            for (const [itemId, line] of lines) {
              const item = fx.workspace.items.find(i => i.id === itemId)!;
              const node = itemNode(item);
              if (!link(from, "OFFER_TO_ITEM", node, line.issue ? { issue: line.issue } : { qty: line.qty, unit: item.baseUnit })) break;
              nextFrontier.push(node.ref);
            }
          }
          if (from.entityType === "item" && relationTypes.includes("ITEM_TO_QUOTE") && can(scope, "quotes")) {
            for (const q of fx.workspace.quotes.filter(quote => quote.itemId === from.id && quote.isActive)) {
              const node = { ref: fixtureRef("supplier_quote", q.id), label: q.supplierName, data: { supplierName: q.supplierName, packLabel: q.packLabel, pricePerPackIdr: q.pricePerPackIdr, leadTimeDays: q.leadTimeDays } };
              if (!link(from, "ITEM_TO_QUOTE", node)) break;
            }
          }
        }
        frontier = [...new Map(nextFrontier.map(ref => [refKey(ref), ref])).values()];
      }
      return {
        status: "ok",
        data: { nodes: clone([...nodes.values()]), edges: clone(edges), truncated, sourceHash: fx.sourceHash },
        sourceRefs: [fixtureRef("workspace", fx.workspace.id)],
      };
    },

    getContextForTask(scope: ActorScope, readFixture: () => unknown, params: z.input<typeof taskParamsSchema>) {
      const denied = scopeIssue(scope);
      if (denied) return denied;
      const parsed = taskParamsSchema.safeParse(params);
      if (!parsed.success) return { status: "invalid_input" as const, issues: zodIssues(parsed.error) };
      const p = parsed.data;
      if (!Object.hasOwn(TASK_ROLES, p.taskType)) return fail("invalid_input", "UNKNOWN_TASK_TYPE");
      if (!TASK_ROLES[p.taskType].includes(scope.agentRole)) return fail("forbidden", "FORBIDDEN_TASK_TYPE");
      if (p.threadRef && p.threadRef !== scope.threadId) return fail("forbidden", "FORBIDDEN_THREAD_ACCESS");
      const read = readFixtureScoped(scope, readFixture);
      if (!("fx" in read)) return read;
      const { fx } = read;

      const issues: ServiceIssue[] = [];
      const refs = p.entityRefs.filter(ref => {
        const bad = rootIssue(fx, ref);
        if (bad) issues.push(...(bad.issues ?? []));
        return !bad;
      });
      if (p.entityRefs.length && !refs.length && !p.planRef) return { status: "invalid_input" as const, issues };
      const keys = new Set(refs.map(refKey));
      const facts: Record<string, unknown>[] = can(scope, "policy") ? [{ type: "policy", ...fx.workspace.policy }] : [];
      for (const ref of refs) {
        const offer = ref.entityType === "offer" ? fx.workspace.offers.find(o => o.id === ref.id) : undefined;
        const item = ref.entityType === "item" ? fx.workspace.items.find(i => i.id === ref.id) : undefined;
        const hpp = offer && can(scope, "hpp") ? calculateOfferHpp(offer, fx.workspace.items) : null;
        if (offer) facts.push({ type: "offer", id: offer.id, name: offer.name, referencePriceIdr: fx.referencePricesIdr?.[offer.id] ?? null,
          ...(hpp ? (hpp.ok ? { hppIdr: hpp.hppIdr } : { hppIdr: null, hppIssues: hpp.issues.map(({ itemId, reason }) => ({ itemId, reason })) }) : {}) });
        if (item) facts.push({ type: "item", id: item.id, name: item.name, baseUnit: item.baseUnit, ...(can(scope, "stock") ? { stock: item.stock } : {}), ...(can(scope, "cost") ? { unitCostIdr: item.unitCostIdr } : {}) });
      }
      const insights = state.insights
        .filter(i => readableInsight(scope)(i) && i.status === "CURRENT" && (keys.has(refKey(i.subjectRef)) || (refs.length > 0 && i.subjectRef.entityType === "workspace"))
          && (!p.period || (i.periodStart < p.period.endExclusive && i.periodEndExclusive > p.period.start)))
        .slice(0, MAX_ITEMS).map(i => insightView(scope, i));
      const inPeriod = (from: string, to?: string) => !p.period
        || (Date.parse(from) < Date.parse(`${p.period.endExclusive}T00:00:00Z`) && (!to || Date.parse(to) >= Date.parse(`${p.period.start}T00:00:00Z`)));
      const offerKeys = refs.filter(ref => ref.entityType === "offer").map(ref => ref.id);
      const outcomes = can(scope, "promoSummary") ? state.promoOutcomes
        .filter(o => inScope(scope)(o) && (!p.planRef || o.planId === p.planRef) && (!refs.length || offerKeys.includes(o.offerId)) && inPeriod(o.asOf, o.asOf))
        .sort(byNewest).slice(0, MAX_ITEMS).map(o => promoView(scope, o)) : [];
      const itemKeys = refs.filter(ref => ref.entityType === "item").map(ref => ref.id);
      const episodes = can(scope, "episodes") ? state.episodes.filter(e => inScope(scope)(e) && itemKeys.includes(e.itemId) && inPeriod(e.openedAt, e.closedAt))
        .sort(byNewest).slice(0, MAX_ITEMS).map(e => episodeView(scope, e)) : [];
      const thread = state.threads.filter(visibleThread(scope)).slice(-MAX_ITEMS).map(e => clone(e));
      return {
        status: "ok" as const,
        data: { facts, insights, artifacts: { outcomes, episodes, thread }, issues },
        sourceRefs: [{ entityType: "workspace" as const, id: fx.workspace.id, sourceKind: "synthetic" as const, sourceHash: fx.sourceHash }],
      };
    },
  };
}

export type MemoryStore = ReturnType<typeof createMemoryStore>;
