import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPgliteDb } from "@/db/pglite";
import { jobArtifacts, jobs } from "@/db/schema";
import type { Database } from "@/db/types";
import type { ClaimedJob, EnqueueInput } from "@/lib/ai/jobs";
import { createDemoSession } from "./demo";
import { createJobStore } from "./job-store";

const LEASE = 60_000;
let db: Database;
let now: number;
let scope: { workspaceId: string; outletId: string };
let other: typeof scope;

beforeAll(async () => {
  db = await createPgliteDb();
  scope = (await createDemoSession(db, "kedai-kopi-senja")).actor;
  other = (await createDemoSession(db, "kedai-kopi-senja")).actor;
});
beforeEach(async () => {
  await db.delete(jobs);
  now = Date.parse("2026-12-24T03:00:00.000Z");
});

const store = () => createJobStore(db, () => now, LEASE);
const input = (dedupeKey: string, extra: Partial<EnqueueInput> = {}): EnqueueInput => ({
  jobType: "STOCK_CRITICAL", workspaceId: scope.workspaceId, outletId: scope.outletId, dedupeKey,
  policyVersion: "policy-v1", payload: { itemId: "oat", requiredQty: 10 }, allowedActions: ["persist_finding"], ...extra,
});
const finding = { artifactKey: "finding", artifactType: "ops_finding", content: { shortage: 3 }, sourceRefs: [] };
const claimed = async () => (await store().claimJob()) as ClaimedJob;

describe("durable job queue", () => {
  it("leaves stock jobs available when only the report worker polls", async () => {
    const stock = await store().enqueueJob(input("stock"));
    const reportsOnly = createJobStore(db, () => now, LEASE, ["DAILY_REPORT", "MONTHLY_REPORT"]);
    expect(await reportsOnly.claimJob()).toBeNull();
    expect(await claimed()).toMatchObject({ jobId: stock.job.jobId, attempt: 1 });
  });

  it("keeps one job per outlet and key, even after it finished", async () => {
    const first = await store().enqueueJob(input("a"));
    expect(first).toMatchObject({ created: true, job: { state: "QUEUED", attempt: 0, maxAttempts: 4, resultRefs: [], errorCode: null } });
    await store().finishJob(await claimed(), { state: "COMPLETED" });
    const again = await store().enqueueJob(input("a", { payload: { itemId: "other" } }));
    expect(again).toMatchObject({ created: false, job: { jobId: first.job.jobId, state: "COMPLETED", payload: { itemId: "oat" } } });
    expect((await store().enqueueJob(input("a", { workspaceId: other.workspaceId, outletId: other.outletId }))).created).toBe(true);
  });

  it("hands out each due job once, the longest waiting first", async () => {
    await store().enqueueJob(input("later", { dueAt: now + 1_000 }));
    await store().enqueueJob(input("second", { dueAt: now }));
    await store().enqueueJob(input("first", { dueAt: now - 1_000 }));
    expect([(await claimed()).dedupeKey, (await claimed()).dedupeKey, await store().claimJob()]).toEqual(["first", "second", null]);
    now += 1_000;
    expect(await claimed()).toMatchObject({ dedupeKey: "later", attempt: 1, payload: { itemId: "oat" }, allowedActions: ["persist_finding"] });
  });

  it("gives the job of a stopped worker to the next one and refuses the late worker", async () => {
    await store().enqueueJob(input("a"));
    const late = await claimed();
    now += LEASE - 1;
    expect(await store().claimJob()).toBeNull();
    expect(await store().renewLease(late)).toEqual({ status: "ok", leaseUntil: new Date(now + LEASE).toISOString() });
    now += LEASE;
    // The lease is over: refused even before somebody else claims the job.
    expect(await store().persistArtifact(late, finding)).toEqual({ status: "stale" });
    const next = await claimed();
    expect(next).toMatchObject({ jobId: late.jobId, attempt: 2 });
    expect(next.leaseToken).not.toBe(late.leaseToken);
    expect(await store().renewLease(late)).toEqual({ status: "stale" });
    expect(await store().persistArtifact(late, finding)).toEqual({ status: "stale" });
    expect(await store().finishJob(late, { state: "COMPLETED" })).toEqual({ status: "stale" });
    expect(await store().finishJob({ ...next, outletId: other.outletId }, { state: "COMPLETED" })).toEqual({ status: "stale" });
    expect(await store().finishJob(next, { state: "COMPLETED" })).toMatchObject({ status: "ok", job: { state: "COMPLETED" } });
    expect(await store().finishJob(next, { state: "FAILED" })).toEqual({ status: "stale" });
  });

  it("writes a result once: the retry after a crash gets the first one back", async () => {
    await store().enqueueJob(input("a"));
    const first = await store().persistArtifact(await claimed(), finding);
    now += LEASE;
    const second = await store().persistArtifact(await claimed(), { ...finding, content: { shortage: 99 } });
    expect(first).toMatchObject({ status: "ok", created: true, artifact: { content: { shortage: 3 } } });
    expect(second).toEqual({ ...first, created: false });
    expect(await db.$count(jobArtifacts)).toBe(1);
  });

  it("waits until the retry time and fails after the last attempt", async () => {
    await store().enqueueJob(input("a", { maxAttempts: 2 }));
    const claim = await claimed();
    await expect(store().finishJob(claim, { state: "RETRY_DELAYED" })).rejects.toThrow("retryAt");
    await store().finishJob(claim, { state: "RETRY_DELAYED", errorCode: "TIMEOUT", retryAt: now + 30_000 });
    expect(await store().claimJob()).toBeNull();
    now += 30_000;
    expect((await claimed()).attempt).toBe(2);
    // The worker stops during its last attempt. The job must not stay RUNNING, nor hide the next one.
    now += LEASE;
    await store().enqueueJob(input("b", { dueAt: now }));
    expect((await claimed()).dedupeKey).toBe("b");
    const [failed] = (await db.select().from(jobs)).filter((j) => j.dedupeKey === "a");
    expect(failed).toMatchObject({ state: "FAILED", errorCode: "RETRY_EXHAUSTED", leaseToken: null });
  });
});
