import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { businessEvents, catalogOffers, inventoryItems, inventorySnapshots, jobArtifacts, jobs, outlets, stockEpisodes, stockMovements, supplierQuotes, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { updatePolicy } from "./business-data";
import { createDemoSession, resetDemo, switchDemoRole } from "./demo";
import { dispatchEvents } from "./dispatcher";
import { createHandlers } from "./handlers";
import { createStockWorker } from "./stock-worker";
import { createSale, voidSale } from "./pos";
import { sessionCookieHeader, signSession } from "./session";
import { adjustStock, receiveStock } from "./stock";

let db: Database;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW }); // code that reads the clock itself is on the same day as the data
  db = await createPgliteDb();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const NOW = new Date("2026-12-24T03:00:00.000Z"); // 10.00 WIB
let key = 0;

/** Oat milk: 857.1 ml a day on record, one day of lead time. Low from two days left, so from about 1,714 ml. */
async function scenario(database = db) {
  const owner = (await createDemoSession(database, "kedai-kopi-senja", NOW)).actor;
  const staff = (await switchDemoRole(database, owner, "STAFF")).actor;
  const items = await database.select().from(inventoryItems).where(eq(inventoryItems.outletId, owner.outletId));
  const idOf = (name: string) => items.find((i) => i.name === name)!.id;
  const oat = idOf("Susu Oat");
  const line = async (itemId: string, counted: number, unit = "ml") => {
    const [stock] = await database.select().from(inventorySnapshots).where(eq(inventorySnapshots.inventoryItemId, itemId));
    return { itemId, counted, unit, version: stock.version };
  };
  const count = async (itemId: string, counted: number, unit?: string) =>
    adjustStock(database, owner, { items: [await line(itemId, counted, unit)], reason: "Hitung fisik", idempotencyKey: `k${++key}` }, NOW);
  const receive = (itemId: string, qty: number) =>
    receiveStock(database, staff, { items: [{ itemId, qty, unit: "ml" }], reason: "Kiriman", idempotencyKey: `k${++key}` }, NOW);
  const [paket] = await database.select().from(catalogOffers).where(and(eq(catalogOffers.outletId, owner.outletId), eq(catalogOffers.name, "Paket Wisuda")));
  const sell = (qty = 1) => createSale(database, staff, { cart: [{ offerId: paket.id, qty }], idempotencyKey: `k${++key}` }, NOW);
  const dispatch = () => dispatchEvents(database, { outletId: owner.outletId, now: NOW });
  const jobsOf = async (itemId: string) =>
    (await database.select().from(jobs).where(eq(jobs.outletId, owner.outletId))).filter((j) => (j.payloadJson as { itemId: string }).itemId === itemId);
  const episodesOf = (itemId: string) => database.select().from(stockEpisodes).where(eq(stockEpisodes.inventoryItemId, itemId)).orderBy(stockEpisodes.openedAt);
  const pending = () => database.$count(businessEvents, and(eq(businessEvents.outletId, owner.outletId), isNull(businessEvents.dispatchedAt)));
  return { owner, staff, idOf, oat, line, count, receive, sell, dispatch, jobsOf, episodesOf, pending };
}

function mockOps() {
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: "Stok perlu diperiksa" }],
      finishReason: { unified: "stop", raw: "stop" }, warnings: [],
      usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
    }),
  });
  const resolve = vi.fn((role: import("@/lib/ai/models").AgentRole) => ({ role, provider: "mock", modelId: "mock", quotaDomain: "mock", model }));
  return { model, resolve };
}

describe("event dispatcher", () => {
  it("AT-19: one low item gives one job, however many sales and dispatches follow", async () => {
    const s = await scenario();
    expect(await s.dispatch()).toEqual({ events: 0, jobsCreated: 0, failedOutlets: 0 }); // the demo history is not news

    await s.count(s.oat, 1_500);
    await s.sell();
    expect(await s.pending()).toBe(2);
    expect(await s.dispatch()).toEqual({ events: 2, jobsCreated: 1, failedOutlets: 0 });
    expect(await s.pending()).toBe(0);
    // The caramel syrup of the demo is out from the start, but has no supplier: no lead time, so no quantity to suggest.
    expect(await s.jobsOf(s.idOf("Sirup Karamel"))).toHaveLength(0);

    const [job] = await s.jobsOf(s.oat);
    expect(job).toMatchObject({
      jobType: "STOCK_CRITICAL",
      state: "QUEUED",
      attempt: 0,
      policyVersion: "policy-v1",
      allowedActions: ["persist_finding"],
      payloadJson: { itemId: s.oat, requiredQty: Math.ceil(857.1 * 9) }, // one day of delivery, one spare, seven covered
    });

    await s.sell();
    await s.count(s.oat, 0); // from low to out is still the same shortage
    expect(await s.dispatch()).toEqual({ events: 2, jobsCreated: 0, failedOutlets: 0 });
    expect(await s.dispatch()).toEqual({ events: 0, jobsCreated: 0, failedOutlets: 0 });
    expect(await s.jobsOf(s.oat)).toHaveLength(1);
    expect(await s.episodesOf(s.oat)).toMatchObject([{ status: "OPEN", jobId: job.id }]);
  });

  it("closes the episode when stock recovers and starts a new one the next time it runs low", async () => {
    const s = await scenario();
    await s.count(s.oat, 1_500);
    await s.dispatch();
    await s.receive(s.oat, 100); // still low
    await s.dispatch();
    expect((await s.episodesOf(s.oat)).map((e) => e.status)).toEqual(["OPEN"]);

    await s.receive(s.oat, 6_000);
    await s.dispatch();
    const [closed] = await s.episodesOf(s.oat);
    expect(closed).toMatchObject({ status: "CLOSED", closedAt: NOW });
    expect(closed.closedByEventId).not.toBeNull();

    await s.count(s.oat, 1_000);
    expect((await s.dispatch()).jobsCreated).toBe(1);
    expect((await s.episodesOf(s.oat)).map((e) => e.status).sort()).toEqual(["CLOSED", "OPEN"]);
    expect(new Set((await s.jobsOf(s.oat)).map((j) => j.dedupeKey)).size).toBe(2);
  });

  it("AT-19: catches up with a recovery and a new shortage that were committed before one run", async () => {
    const s = await scenario();
    await s.count(s.oat, 1_500);
    await s.dispatch();
    const [first] = await s.episodesOf(s.oat);

    await s.receive(s.oat, 300); // 1,800 ml: enough again
    const { receipt } = await s.sell(); // and low again
    expect(await s.dispatch()).toMatchObject({ events: 2, jobsCreated: 1 });
    const episodes = await s.episodesOf(s.oat);
    expect(episodes.find((e) => e.id === first.id)).toMatchObject({ status: "CLOSED" });
    const next = episodes.find((e) => e.id !== first.id)!;
    expect(next.status).toBe("OPEN");
    const events = await db.select().from(businessEvents).where(eq(businessEvents.outletId, s.owner.outletId));
    expect(events.find((e) => e.id === episodes.find((x) => x.id === first.id)!.closedByEventId)!.type).toBe("STOCK_RECEIVED");
    expect(events.find((e) => e.id === next.openedByEventId)!.entityId).toBe(receipt.saleId);
    expect(new Set((await s.jobsOf(s.oat)).map((j) => j.dedupeKey)).size).toBe(2);

    // Several recoveries in one run still leave one open shortage with one job.
    await s.receive(s.oat, 1_000);
    await s.count(s.oat, 900);
    await s.receive(s.oat, 1_000);
    await s.count(s.oat, 800);
    expect(await s.dispatch()).toMatchObject({ events: 4, jobsCreated: 1 });
    expect((await s.episodesOf(s.oat)).map((e) => e.status).sort()).toEqual(["CLOSED", "CLOSED", "OPEN"]);
    expect(await s.jobsOf(s.oat)).toHaveLength(3);
  });

  it("a shortage that was over before the run creates no job", async () => {
    const s = await scenario();
    await s.count(s.oat, 1_000);
    await s.receive(s.oat, 5_000);
    await s.dispatch();
    expect(await s.episodesOf(s.oat)).toHaveLength(0);
    expect(await s.jobsOf(s.oat)).toHaveLength(0);
  });

  it("a sale that makes an item low opens an episode, and its void closes it", async () => {
    const s = await scenario();
    // Learn from a first sale what one package takes, then leave just over the limit.
    const { receipt } = await s.sell();
    const used = await db.select().from(stockMovements).where(eq(stockMovements.saleId, receipt.saleId));
    const oat = used.find((m) => m.inventoryItemId === s.oat)!;
    await s.count(s.oat, 1_760);
    await s.dispatch();
    expect(await s.episodesOf(s.oat)).toHaveLength(0);

    const low = await s.sell(Math.ceil(100 / -Number(oat.deltaBaseUnit)));
    await s.dispatch();
    expect(await s.episodesOf(s.oat)).toMatchObject([{ status: "OPEN" }]);
    await voidSale(db, s.owner, low.receipt.saleId, { reason: "Salah input", version: 1, idempotencyKey: `k${++key}` }, NOW);
    await s.dispatch();
    expect(await s.episodesOf(s.oat)).toMatchObject([{ status: "CLOSED" }]);
  });

  it("creates no job for an item without recent use: there is no quantity to ask for", async () => {
    const s = await scenario();
    const matcha = s.idOf("Bubuk Matcha");
    await s.count(matcha, 0, "g");
    expect((await s.dispatch()).events).toBe(1);
    expect(await s.jobsOf(matcha)).toHaveLength(0);
  });

  it("without an active supplier neither a shortage nor its end is claimed", async () => {
    const s = await scenario();
    const quotesActive = (isActive: boolean) => db.update(supplierQuotes).set({ isActive }).where(eq(supplierQuotes.inventoryItemId, s.oat));
    await s.count(s.oat, 1_500);
    await s.dispatch();
    await quotesActive(false);
    await s.sell(); // still short, and nobody can deliver any more: that is not a recovery
    expect((await s.dispatch()).jobsCreated).toBe(0);
    expect((await s.episodesOf(s.oat)).map((e) => e.status)).toEqual(["OPEN"]);
    await quotesActive(true);
    await s.sell();
    expect((await s.dispatch()).jobsCreated).toBe(0); // the same shortage, so the same job
    expect(await s.jobsOf(s.oat)).toHaveLength(1);
  });

  it("replaces a job that was refused because the policy changed, once", async () => {
    const s = await scenario();
    await s.count(s.oat, 1_500);
    await s.dispatch();
    const [old] = await s.jobsOf(s.oat);
    await updatePolicy(db, s.owner, { version: 1, marginMinPct: 40 }, NOW);
    await s.sell();
    expect((await s.dispatch()).jobsCreated).toBe(0); // the first job has not been refused yet

    await db.update(jobs).set({ state: "BLOCKED", errorCode: "POLICY_CHANGED" }).where(eq(jobs.id, old.id));
    await s.sell();
    expect((await s.dispatch()).jobsCreated).toBe(1);
    await s.sell();
    expect((await s.dispatch()).jobsCreated).toBe(0);
    const current = (await s.jobsOf(s.oat)).find((j) => j.id !== old.id)!;
    expect(current).toMatchObject({ state: "QUEUED", policyVersion: "policy-v2" });
    expect(await s.episodesOf(s.oat)).toMatchObject([{ status: "OPEN", jobId: current.id }]);
  });

  it("a failing outlet keeps its events and does not stop the others", async () => {
    const broken = await scenario();
    const healthy = await scenario();
    await broken.count(broken.oat, 1_500);
    await healthy.count(healthy.oat, 1_500);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await db.update(outlets).set({ timezone: "Bukan/Zona" }).where(eq(outlets.id, broken.owner.outletId));

    expect(await dispatchEvents(db, { now: NOW })).toMatchObject({ failedOutlets: 1 });
    expect(logged).toHaveBeenCalledOnce();
    expect(await healthy.jobsOf(healthy.oat)).toHaveLength(1);
    expect([await broken.pending(), (await broken.jobsOf(broken.oat)).length]).toEqual([1, 0]);

    await db.update(outlets).set({ timezone: "Asia/Jakarta" }).where(eq(outlets.id, broken.owner.outletId));
    await dispatchEvents(db, { now: NOW });
    expect([await broken.pending(), (await broken.jobsOf(broken.oat)).length]).toEqual([0, 1]);
  });

  it("a demo reset removes its events, episodes and jobs", async () => {
    const s = await scenario();
    await s.count(s.oat, 1_500);
    await s.dispatch();
    await resetDemo(db, s.owner, NOW);
    expect([await s.jobsOf(s.oat), await s.episodesOf(s.oat)]).toEqual([[], []]);
  });

  const stockWorker = () => createStockWorker(db, () => {
    throw new Error("no model configured");
  }, () => NOW.getTime());

  it.each(["recovered", "policy", "expired", "foreign workspace"] as const)("rechecks %s after dispatch", async change => {
    const s = await scenario();
    await db.update(jobs).set({ state: "CANCELLED" });
    await s.count(s.oat, 1_500);
    await s.dispatch();
    const [job] = await s.jobsOf(s.oat);
    await db.update(jobs).set({ state: "CANCELLED" }).where(eq(jobs.outletId, s.owner.outletId));
    await db.update(jobs).set({ state: "QUEUED" }).where(eq(jobs.id, job.id));
    if (change === "recovered") await s.count(s.oat, 8_000);
    if (change === "policy") await updatePolicy(db, s.owner, { version: 1, marginMinPct: 40 }, NOW);
    if (change === "expired") await db.update(workspaces).set({ expiresAt: NOW }).where(eq(workspaces.id, s.owner.workspaceId));
    if (change === "foreign workspace") {
      const other = await scenario();
      await db.update(jobs).set({ workspaceId: other.owner.workspaceId }).where(eq(jobs.id, job.id));
    }
    const result = await stockWorker().runOnce();
    expect(result).toMatchObject(change === "recovered" ? { state: "COMPLETED" } : {
      state: "BLOCKED", reason: change === "policy" ? "POLICY_CHANGED" : "FORBIDDEN_SCOPE",
    });
    expect(await db.$count(jobArtifacts, eq(jobArtifacts.jobId, job.id))).toBe(0);
    if (change === "recovered") await s.dispatch();
  });

  it("passes the latest quantity to mock Ops, scoped to the claimed outlet", async () => {
    const s = await scenario();
    await db.update(jobs).set({ state: "CANCELLED" });
    await s.count(s.oat, 1_500);
    await s.dispatch();
    await s.count(s.oat, 1_000);
    await s.dispatch();
    const { model, resolve } = mockOps();
    const worker = createStockWorker(db, resolve, () => NOW.getTime());
    await worker.runOnce();
    await worker.runOnce();
    expect(resolve).toHaveBeenCalledWith("OPS", "primary");
    const [job] = await s.jobsOf(s.oat);
    const [finding] = await db.select().from(jobArtifacts).where(eq(jobArtifacts.jobId, job.id));
    expect(finding.contentJson).toMatchObject({ facts: { available: 1_000, shortage: 6_714 }, aiSummary: "Stok perlu diperiksa" });
    expect(model.doGenerateCalls.some(call => JSON.stringify(call.prompt).includes("6714"))).toBe(true);
  });

  it("the AI job runner works on a dispatched job and leaves one finding for the owner", async () => {
    const s = await scenario();
    await db.update(jobs).set({ state: "CANCELLED" }); // only this outlet's jobs are due
    await s.count(s.oat, 1_500);
    await s.dispatch();
    const runner = stockWorker();
    await runner.runOnce();
    await runner.runOnce();
    expect(await runner.runOnce()).toEqual({ state: "IDLE" });

    const [job] = await s.jobsOf(s.oat);
    expect(job).toMatchObject({ state: "WAITING_OWNER", attempt: 1, leaseToken: null });
    const [finding] = await db.select().from(jobArtifacts).where(eq(jobArtifacts.jobId, job.id));
    expect(job.resultRefs).toEqual([finding.id]);
    expect(finding).toMatchObject({
      artifactType: "ops_finding",
      contentJson: { facts: { itemId: s.oat, available: 1_500, requiredQty: 7_714, shortage: 6_214, poApproved: false }, aiSummaryStatus: "AI_SUMMARY_PENDING" },
    });
  });
});

describe("dispatch over HTTP", () => {
  const cron = (authorization?: string) => new Request("http://localhost/api/cron/dispatch", { headers: authorization ? { authorization } : {} });

  it("AT-19: two authenticated cron calls leave one oat finding without a dashboard", async () => {
    const database = await createPgliteDb();
    const s = await scenario(database);
    await s.count(s.oat, 1_500);
    const { model, resolve } = mockOps();
    const later: (() => Promise<unknown>)[] = [];
    vi.stubEnv("CRON_SECRET", "rahasia-uji");
    vi.stubEnv("AI_REPORT_WORKER_ENABLED", "false");
    const h = createHandlers(async () => database, task => later.push(task), undefined, resolve);
    expect((await h.cronDispatch(cron("Bearer salah"))).status).toBe(401);
    expect(later).toHaveLength(0);
    for (const expectedJobs of [1, 0]) {
      const response = await h.cronDispatch(cron("Bearer rahasia-uji"));
      expect(response.status).toBe(200);
      expect((await response.json()).data.jobsCreated).toBe(expectedJobs);
      expect(later).toHaveLength(1);
      await later.shift()!();
      const stockJobs = await database.select().from(jobs).where(eq(jobs.jobType, "STOCK_CRITICAL"));
      expect(stockJobs).toHaveLength(1);
      const [job] = stockJobs;
      expect(job).toMatchObject({ state: "WAITING_OWNER", attempt: 1, payloadJson: { itemId: s.oat } });
      expect(model.doGenerateCalls).toHaveLength(1);
      const findings = await database.select().from(jobArtifacts).where(eq(jobArtifacts.artifactType, "ops_finding"));
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        jobId: job.id, contentJson: {
          facts: { itemId: s.oat, available: 1_500, requiredQty: 7_714, shortage: 6_214, poApproved: false },
          aiSummary: "Stok perlu diperiksa",
        },
      });
    }
  });

  it("runs after a stock write has been answered", async () => {
    const s = await scenario();
    const later: (() => Promise<unknown>)[] = [];
    const h = createHandlers(async () => db, (task) => later.push(task));
    const cookie = sessionCookieHeader(await signSession({ uid: s.owner.userId, wid: s.owner.workspaceId, oid: s.owner.outletId })).split(";")[0];
    const response = await h.stockAdjust(
      new Request("http://localhost/api/inventory/adjustments", {
        method: "POST",
        headers: { cookie, origin: "http://localhost", "content-type": "application/json", "idempotency-key": `k${++key}` },
        body: JSON.stringify({ items: [await s.line(s.oat, 1_500)], reason: "Hitung fisik" }),
      })
    );
    expect(response.status).toBe(201);
    expect([later.length, await s.pending()]).toEqual([1, 1]);
    await later[0]();
    expect([await s.pending(), (await s.jobsOf(s.oat)).length]).toEqual([0, 1]);
  });

  it("the scheduler route picks up what was left, only with the secret", async () => {
    const s = await scenario();
    await s.count(s.oat, 1_500);
    const h = createHandlers(async () => db);
    vi.stubEnv("CRON_SECRET", "");
    expect((await h.cronDispatch(cron("Bearer "))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "rahasia-uji");
    expect((await h.cronDispatch(cron())).status).toBe(401);
    expect((await h.cronDispatch(cron("Bearer salah"))).status).toBe(401);
    expect(await s.pending()).toBe(1);

    const response = await h.cronDispatch(cron("Bearer rahasia-uji"));
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data).toMatchObject({ events: 1, jobsCreated: 1, failedOutlets: 0 });
    expect(data.queue.QUEUED).toBeGreaterThanOrEqual(1);
    expect(await s.pending()).toBe(0);
  });
});
