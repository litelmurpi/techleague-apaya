import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, lte, or } from "drizzle-orm";
import { jobArtifacts, jobs } from "@/db/schema";
import type { Database, Executor } from "@/db/types";
import type { Artifact, ClaimedJob, EnqueueInput, JobPayload, JobSnapshot, JobState, JobStore, JobType } from "@/lib/ai/jobs";

/** Longer than the runner's 120 s model timeout, so a slow model does not lose its lease. */
const LEASE_MS = 150_000;
/** The first attempt and three retries. */
const MAX_ATTEMPTS = 4;

/** What the job runner compares with the current policy before it works on a job. */
export const policyVersionRef = (version: number) => `policy-v${version}`;

type JobRow = typeof jobs.$inferSelect;

const toSnapshot = (row: JobRow): JobSnapshot => ({
  jobId: row.id,
  jobType: row.jobType as JobType,
  workspaceId: row.workspaceId,
  outletId: row.outletId,
  dedupeKey: row.dedupeKey,
  policyVersion: row.policyVersion,
  payload: row.payloadJson as JobPayload,
  allowedActions: row.allowedActions,
  attempt: row.attempt,
  maxAttempts: row.maxAttempts,
  state: row.state as JobState,
  nextAttemptAt: row.nextAttemptAt.toISOString(),
  resultRefs: row.resultRefs,
  errorCode: row.errorCode,
});

const toArtifact = (row: typeof jobArtifacts.$inferSelect): Artifact => ({
  artifactId: row.id,
  artifactKey: row.artifactKey,
  artifactType: row.artifactType,
  jobId: row.jobId,
  workspaceId: row.workspaceId,
  outletId: row.outletId,
  content: row.contentJson,
  sourceRefs: row.sourceRefs as unknown[],
});

/** One job per outlet and dedupe key, whatever its state. Takes a transaction, so a job is only visible with its cause. */
export async function enqueueJob(ex: Executor, input: EnqueueInput, now: Date): Promise<{ job: JobSnapshot; created: boolean }> {
  const [created] = await ex
    .insert(jobs)
    .values({
      workspaceId: input.workspaceId,
      outletId: input.outletId,
      jobType: input.jobType,
      dedupeKey: input.dedupeKey,
      policyVersion: input.policyVersion,
      payloadJson: input.payload ?? {},
      allowedActions: input.allowedActions,
      maxAttempts: input.maxAttempts ?? MAX_ATTEMPTS,
      nextAttemptAt: input.dueAt === undefined ? now : new Date(input.dueAt),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: [jobs.outletId, jobs.dedupeKey] })
    .returning();
  if (created) return { job: toSnapshot(created), created: true };
  const [existing] = await ex
    .select()
    .from(jobs)
    .where(and(eq(jobs.outletId, input.outletId), eq(jobs.dedupeKey, input.dedupeKey)));
  return { job: toSnapshot(existing), created: false };
}

/**
 * The durable queue behind the AI job runner. A worker owns a job only while its lease token is current:
 * after the lease ends another worker may claim the job, and the late worker is answered "stale".
 */
export function createJobStore(db: Database, clock: () => number = Date.now, leaseMs = LEASE_MS, jobTypes?: JobType[]): JobStore {
  const owned = (claim: ClaimedJob, now: Date) =>
    and(
      eq(jobs.id, claim.jobId),
      eq(jobs.workspaceId, claim.workspaceId),
      eq(jobs.outletId, claim.outletId),
      eq(jobs.state, "RUNNING"),
      eq(jobs.leaseToken, claim.leaseToken),
      gt(jobs.leaseUntil, now)
    );

  /** null = nothing due; "exhausted" = the job found had no attempt left and is now FAILED. */
  const claimNext = () =>
    db.transaction(async (tx): Promise<ClaimedJob | "exhausted" | null> => {
      const now = new Date(clock());
      const [job] = await tx
        .select()
        .from(jobs)
        .where(and(jobTypes ? inArray(jobs.jobType, jobTypes) : undefined,
          or(
            and(inArray(jobs.state, ["QUEUED", "RETRY_DELAYED"]), lte(jobs.nextAttemptAt, now)),
            and(eq(jobs.state, "RUNNING"), lte(jobs.leaseUntil, now)) // its worker stopped
          )))
        .orderBy(asc(jobs.nextAttemptAt), asc(jobs.createdAt))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!job) return null;
      if (job.attempt >= job.maxAttempts) {
        await tx
          .update(jobs)
          .set({ state: "FAILED", errorCode: "RETRY_EXHAUSTED", leaseToken: null, leaseUntil: null, updatedAt: now })
          .where(eq(jobs.id, job.id));
        return "exhausted";
      }
      const leaseToken = randomUUID();
      const leaseUntil = new Date(now.getTime() + leaseMs);
      const [row] = await tx
        .update(jobs)
        .set({ state: "RUNNING", attempt: job.attempt + 1, leaseToken, leaseUntil, updatedAt: now })
        .where(eq(jobs.id, job.id))
        .returning();
      const { jobId, jobType, workspaceId, outletId, dedupeKey, policyVersion, attempt, maxAttempts, payload, allowedActions } = toSnapshot(row);
      return {
        jobId, jobType, workspaceId, outletId, dedupeKey, policyVersion, attempt, maxAttempts, payload, allowedActions,
        leaseToken, leaseUntil: leaseUntil.toISOString(),
      };
    });

  return {
    enqueueJob: (input) => enqueueJob(db, input, new Date(clock())),

    async claimJob() {
      let claim = await claimNext();
      while (claim === "exhausted") claim = await claimNext();
      return claim;
    },

    async renewLease(claim) {
      const now = new Date(clock());
      const leaseUntil = new Date(now.getTime() + leaseMs);
      const renewed = await db.update(jobs).set({ leaseUntil, updatedAt: now }).where(owned(claim, now)).returning({ id: jobs.id });
      return renewed.length ? { status: "ok", leaseUntil: leaseUntil.toISOString() } : { status: "stale" };
    },

    async persistArtifact(claim, input) {
      return db.transaction(async (tx) => {
        const now = new Date(clock());
        const [job] = await tx.select({ id: jobs.id }).from(jobs).where(owned(claim, now)).for("update");
        if (!job) return { status: "stale" as const };
        // Written once: a retry after a crash gets the first result back.
        const [created] = await tx
          .insert(jobArtifacts)
          .values({
            jobId: claim.jobId,
            workspaceId: claim.workspaceId,
            outletId: claim.outletId,
            artifactKey: input.artifactKey,
            artifactType: input.artifactType,
            contentJson: input.content,
            sourceRefs: input.sourceRefs,
            createdAt: now,
          })
          .onConflictDoNothing({ target: [jobArtifacts.outletId, jobArtifacts.artifactKey] })
          .returning();
        if (created) return { status: "ok" as const, artifact: toArtifact(created), created: true };
        const [existing] = await tx
          .select()
          .from(jobArtifacts)
          .where(and(eq(jobArtifacts.outletId, claim.outletId), eq(jobArtifacts.artifactKey, input.artifactKey)));
        return { status: "ok" as const, artifact: toArtifact(existing), created: false };
      });
    },

    async finishJob(claim, result) {
      if (result.state === "RETRY_DELAYED" && result.retryAt === undefined) throw new Error("retryAt is required.");
      const now = new Date(clock());
      const [row] = await db
        .update(jobs)
        .set({
          state: result.state,
          resultRefs: result.resultRefs ?? [],
          errorCode: result.errorCode ?? null,
          leaseToken: null,
          leaseUntil: null,
          updatedAt: now,
          ...(result.retryAt === undefined ? {} : { nextAttemptAt: new Date(result.retryAt) }),
        })
        .where(owned(claim, now))
        .returning();
      return row ? { status: "ok", job: toSnapshot(row) } : { status: "stale" };
    },
  };
}
