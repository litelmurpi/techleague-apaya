import { randomUUID } from "node:crypto";
import { APICallError, generateText } from "ai";
import { z } from "zod";
import { createFixtureContext, type FixtureContext } from "./context";
import type { AgentRole } from "./models";
import type { ModelResolver } from "./read-only";

export type JobType = "STOCK_CRITICAL" | "DAILY_REPORT" | "MONTHLY_REPORT" | "FORECAST_RISK" | "PROMO_PLAN";
export type JobState = "QUEUED" | "RUNNING" | "COMPLETED" | "RETRY_DELAYED" | "WAITING_OWNER" | "BLOCKED" | "FAILED" | "CANCELLED";
export type FinalState = Exclude<JobState, "QUEUED" | "RUNNING">;
// The service principal may only persist its own artifact; PO approval and stock mutation are never grantable.
export type ServiceAction = "persist_finding" | "persist_report" | "persist_brief";

export type JobPayload = {
  itemId?: string;
  requiredQty?: number;
  periodStart?: string;
  periodEndExclusive?: string;
  message?: string;
  entityRef?: string;
};

export type ClaimedJob = {
  jobId: string;
  jobType: JobType;
  workspaceId: string;
  outletId: string;
  dedupeKey: string;
  policyVersion: string;
  attempt: number;
  maxAttempts: number;
  leaseToken: string;
  leaseUntil: string;
  payload: JobPayload;
  allowedActions: string[];
};

export type JobSnapshot = Omit<ClaimedJob, "leaseToken" | "leaseUntil"> & {
  state: JobState;
  nextAttemptAt: string;
  resultRefs: string[];
  errorCode: string | null;
};

export type Artifact = {
  artifactId: string;
  artifactKey: string;
  artifactType: string;
  jobId: string;
  workspaceId: string;
  outletId: string;
  content: unknown;
  sourceRefs: unknown[];
};

type Stale = { status: "stale" };

export interface JobStore {
  enqueueJob(input: EnqueueInput): Promise<{ job: JobSnapshot; created: boolean }>;
  claimJob(): Promise<ClaimedJob | null>;
  renewLease(claim: ClaimedJob): Promise<{ status: "ok"; leaseUntil: string } | Stale>;
  persistArtifact(claim: ClaimedJob, artifact: Pick<Artifact, "artifactKey" | "artifactType" | "content" | "sourceRefs">):
    Promise<{ status: "ok"; artifact: Artifact; created: boolean } | Stale>;
  finishJob(claim: ClaimedJob, result: { state: FinalState; resultRefs?: string[]; errorCode?: string; retryAt?: number }):
    Promise<{ status: "ok"; job: JobSnapshot } | Stale>;
}

const enqueueSchema = z.strictObject({
  jobType: z.enum(["STOCK_CRITICAL", "DAILY_REPORT", "MONTHLY_REPORT", "FORECAST_RISK", "PROMO_PLAN"]),
  workspaceId: z.string().min(1),
  outletId: z.string().min(1),
  dedupeKey: z.string().min(1),
  policyVersion: z.string().min(1),
  payload: z.record(z.string(), z.unknown()).default({}),
  allowedActions: z.array(z.string()),
  maxAttempts: z.number().int().min(1).max(10).default(4), // initial claim + 3 retries
  dueAt: z.number().optional(),
});
export type EnqueueInput = z.input<typeof enqueueSchema>;

export function createFakeJobStore(clock: () => number = Date.now, leaseMs = 150_000) {
  const jobs = new Map<string, JobSnapshot>();
  const leases = new Map<string, { token: string; until: number }>();
  const artifacts = new Map<string, Artifact>();
  const scopedKey = (...parts: string[]) => JSON.stringify(parts);
  const iso = (ms: number) => new Date(ms).toISOString();
  const owned = (claim: ClaimedJob) => {
    const job = jobs.get(claim.jobId);
    const lease = leases.get(claim.jobId);
    return job && lease && job.state === "RUNNING" && job.workspaceId === claim.workspaceId && job.outletId === claim.outletId &&
      lease.token === claim.leaseToken && lease.until > clock() ? job : null;
  };

  // Each method body runs synchronously, so the single JS thread makes claim/persist atomic like a DB transaction.
  const store = {
    async enqueueJob(input: EnqueueInput) {
      const parsed = enqueueSchema.parse(input);
      const existing = [...jobs.values()].find(job => job.workspaceId === parsed.workspaceId &&
        job.outletId === parsed.outletId && job.dedupeKey === parsed.dedupeKey);
      if (existing) return { job: structuredClone(existing), created: false };
      const job: JobSnapshot = {
        jobId: randomUUID(), jobType: parsed.jobType, workspaceId: parsed.workspaceId, outletId: parsed.outletId,
        dedupeKey: parsed.dedupeKey, policyVersion: parsed.policyVersion, payload: structuredClone(parsed.payload) as JobPayload,
        allowedActions: [...parsed.allowedActions], attempt: 0, maxAttempts: parsed.maxAttempts, state: "QUEUED",
        nextAttemptAt: iso(parsed.dueAt ?? clock()), resultRefs: [], errorCode: null,
      };
      jobs.set(job.jobId, job);
      return { job: structuredClone(job), created: true };
    },
    async claimJob(): Promise<ClaimedJob | null> {
      const now = clock();
      for (const job of jobs.values()) {
        const due = (job.state === "QUEUED" || job.state === "RETRY_DELAYED") && Date.parse(job.nextAttemptAt) <= now;
        const expired = job.state === "RUNNING" && (leases.get(job.jobId)?.until ?? 0) <= now;
        if (!due && !expired) continue;
        leases.delete(job.jobId);
        if (job.attempt >= job.maxAttempts) {
          Object.assign(job, { state: "FAILED", errorCode: "RETRY_EXHAUSTED" });
          continue;
        }
        const lease = { token: randomUUID(), until: now + leaseMs };
        leases.set(job.jobId, lease);
        Object.assign(job, { state: "RUNNING", attempt: job.attempt + 1 });
        const { jobId, jobType, workspaceId, outletId, dedupeKey, policyVersion, attempt, maxAttempts, payload, allowedActions } = structuredClone(job);
        return { jobId, jobType, workspaceId, outletId, dedupeKey, policyVersion, attempt, maxAttempts, payload, allowedActions,
          leaseToken: lease.token, leaseUntil: iso(lease.until) };
      }
      return null;
    },
    async renewLease(claim: ClaimedJob) {
      if (!owned(claim)) return { status: "stale" as const };
      const until = clock() + leaseMs;
      leases.set(claim.jobId, { token: claim.leaseToken, until });
      return { status: "ok" as const, leaseUntil: iso(until) };
    },
    async persistArtifact(claim: ClaimedJob, input: Pick<Artifact, "artifactKey" | "artifactType" | "content" | "sourceRefs">) {
      if (!owned(claim)) return { status: "stale" as const };
      const key = scopedKey(claim.workspaceId, claim.outletId, input.artifactKey);
      const existing = artifacts.get(key);
      if (existing) return { status: "ok" as const, artifact: structuredClone(existing), created: false };
      const artifact: Artifact = { ...structuredClone(input), artifactId: randomUUID(), jobId: claim.jobId,
        workspaceId: claim.workspaceId, outletId: claim.outletId };
      artifacts.set(key, artifact);
      return { status: "ok" as const, artifact: structuredClone(artifact), created: true };
    },
    async finishJob(claim: ClaimedJob, result: { state: FinalState; resultRefs?: string[]; errorCode?: string; retryAt?: number }) {
      const job = owned(claim);
      if (!job) return { status: "stale" as const };
      if (result.state === "RETRY_DELAYED" && result.retryAt === undefined) throw new Error("retryAt is required.");
      leases.delete(claim.jobId);
      Object.assign(job, { state: result.state, resultRefs: result.resultRefs ?? [], errorCode: result.errorCode ?? null,
        nextAttemptAt: result.retryAt === undefined ? job.nextAttemptAt : iso(result.retryAt) });
      return { status: "ok" as const, job: structuredClone(job) };
    },
    getJob: (jobId: string) => { const job = jobs.get(jobId); return job ? structuredClone(job) : null; },
    listArtifacts: () => [...artifacts.values()].map(artifact => structuredClone(artifact)),
  } satisfies JobStore & Record<string, unknown>;
  return store;
}

const backoffMs = [30_000, 120_000, 600_000];
const backoff = (attempt: number) => backoffMs[Math.min(Math.max(attempt, 1), backoffMs.length) - 1];

// ponytail: in-process limiter without jitter; move to persisted cooldown rows when workers run in separate processes.
export function createQuotaLimiter(clock: () => number = Date.now, maxConcurrentPerDomain = 1) {
  const active = new Map<string, number>();
  const cooldown = new Map<string, number>();
  return {
    cooldownUntil(domain: string) {
      const until = cooldown.get(domain);
      return until !== undefined && until > clock() ? until : undefined;
    },
    acquire(domain: string) {
      const count = active.get(domain) ?? 0;
      if (count >= maxConcurrentPerDomain) return null;
      active.set(domain, count + 1);
      let released = false;
      return () => { if (!released) { released = true; active.set(domain, (active.get(domain) ?? 1) - 1); } };
    },
    markRateLimited(domain: string, retryAfter: string | undefined, attempt: number) {
      const seconds = Number(retryAfter);
      const parsed = retryAfter === undefined || retryAfter.trim() === "" ? NaN
        : Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - clock();
      const until = clock() + (Number.isFinite(parsed) && parsed >= 0 ? parsed : backoff(attempt));
      cooldown.set(domain, Math.max(until, cooldown.get(domain) ?? 0));
      return until;
    },
  };
}
export type QuotaLimiter = ReturnType<typeof createQuotaLimiter>;

const jobRoute: Record<JobType, { role: AgentRole; action: ServiceAction }> = {
  STOCK_CRITICAL: { role: "OPS", action: "persist_finding" },
  FORECAST_RISK: { role: "OPS", action: "persist_finding" },
  DAILY_REPORT: { role: "FINANCE", action: "persist_report" },
  MONTHLY_REPORT: { role: "FINANCE", action: "persist_report" },
  PROMO_PLAN: { role: "HQ", action: "persist_brief" },
};
export const routeJob = (jobType: JobType) => jobRoute[jobType].role;
const serviceActions = new Set<string>(["persist_finding", "persist_report", "persist_brief"]);

const WIB_OFFSET_MS = 7 * 3_600_000;
const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
const nextMonth = (date: string) => {
  const [year, month] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
};
const wibToday = (now: number) => new Date(now + WIB_OFFSET_MS).toISOString().slice(0, 10);

/** Previous closed WIB calendar day or month; the dedupe key makes a repeated cron slot return the same job. */
export function closedPeriod(jobType: "DAILY_REPORT" | "MONTHLY_REPORT", now: number) {
  const today = wibToday(now);
  const periodEndExclusive = jobType === "DAILY_REPORT" ? today : `${today.slice(0, 7)}-01`;
  const periodStart = jobType === "DAILY_REPORT" ? addDays(today, -1)
    : new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1)).toISOString().slice(0, 10);
  return { periodStart, periodEndExclusive, dedupeKey: `${jobType}:${periodStart}` };
}

const stockPayload = z.object({ itemId: z.string().min(1), requiredQty: z.number().positive().finite(), entityRef: z.string().optional() });
const periodPayload = z.object({ periodStart: z.iso.date(), periodEndExclusive: z.iso.date() });
const promoPayload = z.object({ message: z.string().trim().min(1).max(500), entityRef: z.string().optional() });

type Plan =
  | { kind: "done"; state: FinalState; reason: string }
  | { kind: "artifact"; artifactKey: string; artifactType: string; facts: unknown; sourceRefs: unknown[]; state: FinalState };

function planJob(claim: ClaimedJob, context: FixtureContext, now: number): Plan {
  const invalid = { kind: "done", state: "FAILED", reason: "INVALID_PAYLOAD" } as const;
  if (claim.jobType === "STOCK_CRITICAL" || claim.jobType === "FORECAST_RISK") {
    const payload = stockPayload.safeParse(claim.payload);
    if (!payload.success) return invalid;
    const { itemId, requiredQty, entityRef } = payload.data;
    const stock = context.getInventoryStatus(itemId);
    if (stock.status !== "ok" || stock.data.available === null) return { kind: "done", state: "BLOCKED", reason: "MISSING_DATA" };
    const shortage = requiredQty - stock.data.available;
    // No material trigger: deterministic check only, no model tokens and no artifact.
    if (shortage <= 0) return { kind: "done", state: "COMPLETED", reason: "NO_TRIGGER" };
    const quotes = context.compareSupplierQuotes(itemId, shortage);
    return {
      kind: "artifact", artifactKey: `${claim.jobType}:${claim.dedupeKey}`, artifactType: "ops_finding",
      facts: { itemId, name: stock.data.name, unit: stock.data.unit, available: stock.data.available, requiredQty, shortage,
        forecastRef: entityRef ?? null, quotes: quotes.status === "ok" ? quotes.data.slice(0, 3) : [],
        pendingOwnerAction: "REVIEW_PROCUREMENT", poApproved: false },
      sourceRefs: stock.sourceRefs, state: "WAITING_OWNER",
    };
  }
  if (claim.jobType === "DAILY_REPORT" || claim.jobType === "MONTHLY_REPORT") {
    const payload = periodPayload.safeParse(claim.payload);
    if (!payload.success) return invalid;
    const { periodStart, periodEndExclusive } = payload.data;
    const expectedEnd = claim.jobType === "DAILY_REPORT" ? addDays(periodStart, 1) : nextMonth(periodStart);
    if ((claim.jobType === "MONTHLY_REPORT" && !periodStart.endsWith("-01")) || periodEndExclusive !== expectedEnd) return invalid;
    if (periodEndExclusive > wibToday(now)) return { kind: "done", state: "FAILED", reason: "PERIOD_NOT_CLOSED" };
    const summary = context.getSalesSummary(periodStart, periodEndExclusive);
    if (summary.status === "forbidden") return { kind: "done", state: "BLOCKED", reason: "FORBIDDEN_SCOPE" };
    if (summary.status !== "ok") return { kind: "done", state: "BLOCKED", reason: "INSUFFICIENT_DATA" };
    return { kind: "artifact", artifactKey: `${claim.jobType}:${periodStart}`, artifactType: "finance_report",
      facts: { jobType: claim.jobType, ...summary.data }, sourceRefs: summary.sourceRefs, state: "COMPLETED" };
  }
  const payload = promoPayload.safeParse(claim.payload);
  if (!payload.success) return invalid;
  const outlet = context.getOutletContext();
  return { kind: "artifact", artifactKey: `${claim.jobType}:${claim.dedupeKey}`, artifactType: "promo_brief",
    facts: { message: payload.data.message, planRef: payload.data.entityRef ?? null, outlet },
    sourceRefs: outlet.sourceRefs, state: "WAITING_OWNER" };
}

export type JobTrace = {
  agent: AgentRole; provider: string; modelId: string; quotaDomain: string; attempt: number; durationMs: number;
  status: "ok" | "rate_limited" | "unavailable" | "cooldown_skipped" | "busy" | "timeout" | "auth_denied" | "error";
};
export type JobResult = {
  state: FinalState | "STALE";
  jobId: string;
  reason?: string;
  retryAt?: number;
  artifact?: Artifact;
  trace: JobTrace[];
};
export type JobScope = { fixture: unknown; policyVersion: string };
type ModelOutcome = { summary: string; provider: string; modelId: string } | { state: FinalState; reason: string; retryAt?: number };

const instructions: Partial<Record<AgentRole, string>> = {
  OPS: "Ringkas temuan stok dari fakta deterministik. Jangan ubah angka, jangan menyetujui atau memesan PO, jangan ubah stok.",
  FINANCE: "Ringkas laporan periode tertutup dari angka deterministik. Jangan ubah, tambah, atau menebak angka.",
  HQ: "Susun brief rencana promo untuk ditinjau owner. Jangan menyetujui, membayar, atau mengubah kebijakan.",
};

export function createJobRunner(options: {
  store: JobStore;
  resolve: ModelResolver;
  loadScope: (workspaceId: string, outletId: string) => JobScope | null;
  clock?: () => number;
  limiter?: QuotaLimiter;
  timeoutMs?: number;
  maxActiveJobs?: number;
}) {
  const { store, resolve, loadScope, clock = Date.now, timeoutMs = 120_000, maxActiveJobs = 2 } = options;
  const limiter = options.limiter ?? createQuotaLimiter(clock);
  let active = 0;

  async function finish(claim: ClaimedJob, trace: JobTrace[], state: FinalState, reason?: string, retryAt?: number, artifact?: Artifact): Promise<JobResult> {
    if (state === "RETRY_DELAYED" && claim.attempt >= claim.maxAttempts) return finish(claim, trace, "FAILED", "RETRY_EXHAUSTED");
    const done = await store.finishJob(claim, { state, errorCode: reason, retryAt, resultRefs: artifact ? [artifact.artifactId] : [] });
    if (done.status === "stale") return { state: "STALE", jobId: claim.jobId, reason: "LEASE_LOST", trace };
    return { state, jobId: claim.jobId, reason, retryAt, artifact, trace };
  }

  // Runs before persistArtifact, so a fallback never replays a persisted side effect.
  async function summarize(claim: ClaimedJob, role: AgentRole, facts: unknown, trace: JobTrace[]): Promise<ModelOutcome> {
    const signal = AbortSignal.timeout(timeoutMs);
    const domains: string[] = [];
    for (const selection of ["primary", "fallback"] as const) {
      let model;
      try {
        model = resolve(role, selection);
      } catch {
        if (selection === "primary") return { state: "BLOCKED", reason: "MODEL_NOT_CONFIGURED" };
        break;
      }
      if (model.role !== role) return { state: "BLOCKED", reason: "MODEL_ROLE_MISMATCH" };
      domains.push(model.quotaDomain);
      const entry = { agent: role, provider: model.provider, modelId: model.modelId, quotaDomain: model.quotaDomain, attempt: claim.attempt };
      if (limiter.cooldownUntil(model.quotaDomain)) { trace.push({ ...entry, durationMs: 0, status: "cooldown_skipped" }); continue; }
      const release = limiter.acquire(model.quotaDomain);
      if (!release) { trace.push({ ...entry, durationMs: 0, status: "busy" }); continue; }
      const started = Date.now();
      try {
        const result = await generateText({ model: model.model, instructions: instructions[role],
          prompt: `Fakta sintetis terverifikasi: ${JSON.stringify(facts)}`, maxRetries: 0, abortSignal: signal });
        trace.push({ ...entry, durationMs: Date.now() - started, status: "ok" });
        const summary = result.text.trim().slice(0, 2000);
        return summary ? { summary, provider: model.provider, modelId: model.modelId }
          : { state: "FAILED", reason: "INVALID_MODEL_OUTPUT" };
      } catch (error) {
        const durationMs = Date.now() - started;
        if (signal.aborted) {
          trace.push({ ...entry, durationMs, status: "timeout" });
          return { state: "RETRY_DELAYED", reason: "TIMEOUT", retryAt: clock() + backoff(claim.attempt) };
        }
        const status = APICallError.isInstance(error) ? error.statusCode : undefined;
        if (status === 401 || status === 403) {
          // Credential/permission problems are not bypassed by swapping models.
          trace.push({ ...entry, durationMs, status: "auth_denied" });
          return { state: "BLOCKED", reason: "PROVIDER_AUTH_DENIED" };
        }
        if (status === 429) {
          limiter.markRateLimited(model.quotaDomain, error instanceof APICallError ? error.responseHeaders?.["retry-after"] : undefined, claim.attempt);
          trace.push({ ...entry, durationMs, status: "rate_limited" });
          continue;
        }
        if (APICallError.isInstance(error) && error.isRetryable) { trace.push({ ...entry, durationMs, status: "unavailable" }); continue; }
        trace.push({ ...entry, durationMs, status: "error" });
        return { state: "FAILED", reason: "MODEL_ERROR" };
      }
      finally { release(); }
    }
    const fallbackAt = clock() + backoff(claim.attempt);
    const retryAt = domains.length ? Math.min(...domains.map(domain => limiter.cooldownUntil(domain) ?? fallbackAt)) : fallbackAt;
    return { state: "RETRY_DELAYED", reason: "PROVIDER_UNAVAILABLE", retryAt };
  }

  async function process(claim: ClaimedJob): Promise<JobResult> {
    const trace: JobTrace[] = [];
    const route = jobRoute[claim.jobType];
    if (!route) return finish(claim, trace, "FAILED", "UNSUPPORTED_JOB");
    const scope = loadScope(claim.workspaceId, claim.outletId);
    if (!scope) return finish(claim, trace, "BLOCKED", "FORBIDDEN_SCOPE");
    if (scope.policyVersion !== claim.policyVersion) return finish(claim, trace, "BLOCKED", "POLICY_CHANGED");
    if (!claim.allowedActions.includes(route.action) || claim.allowedActions.some(action => !serviceActions.has(action))) {
      return finish(claim, trace, "BLOCKED", "FORBIDDEN_ACTION_SCOPE");
    }
    let context: FixtureContext;
    try {
      // ponytail: fixture adapter only knows OWNER/STAFF; the job principal stays limited by route + allowedActions above.
      context = createFixtureContext(scope.fixture, { workspaceId: claim.workspaceId, actorRole: "OWNER", agent: route.role });
    } catch {
      return finish(claim, trace, "BLOCKED", "FORBIDDEN_SCOPE");
    }

    const plan = planJob(claim, context, clock());
    if (plan.kind === "done") return finish(claim, trace, plan.state, plan.reason === "NO_TRIGGER" ? undefined : plan.reason);
    const model = await summarize(claim, route.role, plan.facts, trace);
    if ("state" in model) return finish(claim, trace, model.state, model.reason, model.retryAt);

    if ((await store.renewLease(claim)).status === "stale") return { state: "STALE", jobId: claim.jobId, reason: "LEASE_LOST", trace };
    const saved = await store.persistArtifact(claim, {
      artifactKey: plan.artifactKey, artifactType: plan.artifactType, sourceRefs: plan.sourceRefs,
      content: { facts: plan.facts, aiSummary: model.summary, model: { provider: model.provider, modelId: model.modelId }, sourceKind: "synthetic" },
    });
    if (saved.status === "stale") return { state: "STALE", jobId: claim.jobId, reason: "LEASE_LOST", trace };
    return finish(claim, trace, plan.state, undefined, undefined, saved.artifact);
  }

  return {
    async runOnce(): Promise<JobResult | { state: "IDLE" | "BUSY" }> {
      if (active >= maxActiveJobs) return { state: "BUSY" };
      active++;
      try {
        const claim = await store.claimJob();
        return claim ? await process(claim) : { state: "IDLE" };
      } finally {
        active--;
      }
    },
  };
}
