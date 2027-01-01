import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, like } from "drizzle-orm";
import { agentRuns, automations, businessEvents, campaignEvaluations, catalogOffers, inventoryItems, inventorySnapshots, jobs, poDrafts, promoPlans, purchaseOrders, rateLimits, reports, stockEpisodes, users, workspaces } from "@/db/schema";
import * as schema from "@/db/schema";
import type { Database } from "@/db/types";
import { createRunStore, type PendingPlan } from "./agent-runs";
import { getSalesAnalytics } from "./analytics";
import { approveDraft, createPromoPlan, listDrafts, listPlans } from "./approvals";
import { login } from "./auth";
import { createCustomAutomation, listCustomAutomations, runCustomAutomationNow, runCustomAutomations } from "./custom-automations";
import { createDemoSession, DEMO_TTL_MS, purgeExpiredDemos, resetDemo } from "./demo";
import { dispatchEvents } from "./dispatcher";
import { recordEvaluation } from "./evaluations";
import { listChat } from "./chat-history";
import { runHqChat } from "./hq-chat";
import { createJobStore, enqueueJob } from "./job-store";
import { addDays, instantOf, localDate } from "./local-time";
import { loadMemory } from "./memory";
import { createPlan, type ChatPlan } from "./plans";
import { createSale, voidSale } from "./pos";
import { RUN_LIMIT } from "./rate-limit";
import { listAutomations, runSchedules, triggerAutomation } from "./reports";
import type { ActorScope } from "./session";
import { completeTask, createTask, listTasks } from "./tasks";

// PGlite has one connection and runs transactions in turn, so row locks only count against a real server.
// Runs when TEST_DATABASE_URL points to a disposable Postgres (a Neon branch): it applies the migrations there.
//   TEST_DATABASE_URL=postgresql://... npx vitest run src/server/concurrency.live.test.ts
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("simultaneous requests on real Postgres connections", { timeout: 60_000 }, () => {
  let db: Database;
  let close = async () => {};
  const actors: ActorScope[] = [];

  beforeAll(async () => {
    const { Pool } = await import("@neondatabase/serverless");
    const { drizzle } = await import("drizzle-orm/neon-serverless");
    const { migrate } = await import("drizzle-orm/neon-serverless/migrator");
    const pool = new Pool({ connectionString: url, max: 10 });
    const live = drizzle(pool, { schema });
    await migrate(live, { migrationsFolder: path.join(process.cwd(), "drizzle") });
    db = live as unknown as Database;
    close = () => pool.end();
  }, 60_000);

  afterAll(async () => {
    for (const a of actors) {
      await db.delete(workspaces).where(eq(workspaces.id, a.workspaceId));
      await db.delete(users).where(like(users.email, `%-${a.workspaceId}@demo.invalid`));
    }
    await close();
  }, 60_000);

  async function demo() {
    const { actor } = await createDemoSession(db, "kedai-kopi-senja");
    actors.push(actor);
    const offers = await db.select().from(catalogOffers).where(eq(catalogOffers.outletId, actor.outletId));
    return { actor, offerId: offers.find((o) => o.name === "Paket Wisuda")!.id };
  }

  it("AT-10: eight approvals of one draft at once give exactly one PO", async () => {
    const { actor, offerId } = await demo();
    await createPlan(db, actor, { offerId, targetQty: 50, priceIdr: 22_000 }, new Date());
    const [draft] = await listDrafts(db, actor);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => approveDraft(db, actor, draft.id, { idempotencyKey: `click-${i % 2}`, version: 1 }))
    );
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(new Set(results.map((r) => r.po.id)).size).toBe(1);
    expect(await db.select().from(purchaseOrders).where(eq(purchaseOrders.outletId, actor.outletId))).toHaveLength(1);
  });

  it("eight copies of one plan request store one plan", async () => {
    const { actor, offerId } = await demo();
    const request = { offerId, targetQty: 5, priceIdr: 22_000, idempotencyKey: "plan" };
    const results = await Promise.all(Array.from({ length: 8 }, () => createPromoPlan(db, actor, request)));
    expect(new Set(results.map((r) => r.planId)).size).toBe(1);
    expect(await db.select().from(promoPlans).where(eq(promoPlans.outletId, actor.outletId))).toHaveLength(1);
  });

  it("eight people finishing one task at once: one result is kept", async () => {
    const { actor } = await demo();
    const task = await createTask(db, actor, { title: "Cek kiriman susu", idempotencyKey: "new" });
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => completeTask(db, actor, task.id, { version: 1, note: `Hasil ${i % 4}`, idempotencyKey: `done-${i % 4}` }))
    );
    const kept = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    expect(kept.map((t) => t.replayed).sort()).toEqual([false, true]); // the first, and the copy with the same key
    expect((await listTasks(db, actor)).map((t) => t.note)).toEqual([kept[0].note]);
  });

  it("eight copies of one chat message store one plan with one open draft", async () => {
    const { actor } = await demo();
    const message = { clientMessageId: "m", message: "Siapkan 50 Paket Wisuda harga Rp22.000." };
    const results = await Promise.all(Array.from({ length: 8 }, () => runHqChat(db, actor, message)));
    expect(new Set(results.map((r) => r.plan!.id)).size).toBe(1);
    expect((await listDrafts(db, actor)).map((d) => d.status)).toEqual(["PENDING"]);
    expect(await listChat(db, actor)).toEqual(results[0].messages);
  });

  it("different drafts approved at once each get their own PO number", async () => {
    const { actor, offerId } = await demo();
    for (let i = 0; i < 4; i++) await createPlan(db, actor, { offerId, targetQty: 50, priceIdr: 22_000 }, new Date());
    const drafts = await listDrafts(db, actor);
    const results = await Promise.all(drafts.map((d) => approveDraft(db, actor, d.id, { idempotencyKey: d.id, version: d.planVersion })));
    expect(new Set(results.map((r) => r.po.poNumber)).size).toBe(4);
  });

  it("AT-19: sales and dispatchers at the same time give one job per low item and lose no event", async () => {
    const { actor, offerId } = await demo();
    const [oat] = await db.select().from(inventoryItems).where(and(eq(inventoryItems.outletId, actor.outletId), eq(inventoryItems.name, "Susu Oat")));
    await db.update(inventorySnapshots).set({ stockBaseUnit: "2300" }).where(eq(inventorySnapshots.inventoryItemId, oat.id)); // low from the second sale on
    const sell = (i: number) => createSale(db, actor, { cart: [{ offerId, qty: 1 }], idempotencyKey: `sale-${i}` });
    await sell(0);
    await Promise.all([1, 2, 3, 4].flatMap((i) => [sell(i), dispatchEvents(db, { outletId: actor.outletId })]));
    await dispatchEvents(db, { outletId: actor.outletId });

    const events = await db.select().from(businessEvents).where(eq(businessEvents.outletId, actor.outletId));
    expect([events.length, events.filter((e) => e.dispatchedAt === null).length]).toEqual([5, 0]);
    expect(await db.select().from(stockEpisodes).where(eq(stockEpisodes.outletId, actor.outletId))).toMatchObject([{ inventoryItemId: oat.id, status: "OPEN" }]);
    expect(await db.select().from(jobs).where(eq(jobs.outletId, actor.outletId))).toHaveLength(1);
  });

  it("eight workers claiming at once share five jobs without taking one twice", async () => {
    const { actor } = await demo();
    // Due long ago, so these come before any other job in the test database.
    for (let i = 0; i < 5; i++) {
      await enqueueJob(db, { jobType: "STOCK_CRITICAL", workspaceId: actor.workspaceId, outletId: actor.outletId, dedupeKey: `job-${i}`, policyVersion: "policy-v1", payload: {}, allowedActions: ["persist_finding"], dueAt: 0 }, new Date());
    }
    const claims = await Promise.all(Array.from({ length: 8 }, () => createJobStore(db).claimJob()));
    const mine = claims.filter((c) => c?.outletId === actor.outletId).map((c) => c!.jobId);
    expect([mine.length, new Set(mine).size]).toEqual([5, 5]);
  });

  it("AT-16: eight copies of one save give one evaluation, and sales at the same time never slip past the count", async () => {
    const { actor, offerId } = await demo();
    const plan = await createPlan(db, actor, { offerId, targetQty: 10, priceIdr: 22_000 }, new Date());
    if (plan.status !== "CREATED") throw new Error("plan failed");
    const { planId } = plan;
    const sell = (i: number) => createSale(db, actor, { cart: [{ offerId, qty: 1 }], promoRef: planId, idempotencyKey: `sale-${i}` });
    const seen = async () => (await listPlans(db, actor)).find((p) => p.id === planId)!.posSales;
    const evaluate = async (idempotencyKey: string, { units, ref } = { units: -1, ref: "" }) => {
      const pos = units < 0 ? await seen() : { units, ref };
      return recordEvaluation(db, actor, planId, { source: "POS", actualUnitsSold: pos.units, posRef: pos.ref, idempotencyKey });
    };
    const rows = () => db.select().from(campaignEvaluations).where(eq(campaignEvaluations.promoPlanId, planId));
    await sell(0);
    const first = await seen();
    const copies = await Promise.all(Array.from({ length: 8 }, () => evaluate("same", first)));
    expect([copies.filter((c) => !c.replayed).length, (await rows()).length]).toEqual([1, 1]);

    // Whatever the order, a figure is stored only while it equals the till, so both sides keep their count.
    const saves = await Promise.allSettled([1, 2, 3, 4].flatMap((i) => [sell(i), evaluate(`race-${i}`)]));
    const refused = saves.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(refused.every((r) => r.reason.code === "SALES_CHANGED")).toBe(true);
    const stored = await rows();
    expect(stored).toHaveLength(1 + 4 - refused.length);
    expect(stored.every((e) => e.posUnits === e.actualUnitsSold && e.actualCogsIdr === e.posUnits * 12_500)).toBe(true);
    expect((await evaluate("final")).evaluation.posUnits).toBe(5);
  });

  it("AT-20: schedulers and the owner at the same time give one report with one job", async () => {
    const { actor, offerId } = await demo();
    const [daily] = (await listAutomations(db, actor)).items;
    const now = new Date();
    await db.update(automations).set({ nextDueAt: new Date(now.getTime() - 60_000) }).where(eq(automations.id, daily.id));
    const results = await Promise.all([
      ...Array.from({ length: 4 }, () => runSchedules(db, { outletId: actor.outletId, now }).then((r) => r.reportsCreated)),
      ...Array.from({ length: 4 }, () => triggerAutomation(db, actor, daily.id, now).then((r) => Number(r.created))),
      createSale(db, actor, { cart: [{ offerId, qty: 1 }], idempotencyKey: "sale" }).then(() => 0),
    ]);
    expect(results.reduce((a, b) => a + b)).toBe(1);
    expect(await db.select().from(reports).where(eq(reports.outletId, actor.outletId))).toHaveLength(1);
    expect((await db.select().from(jobs).where(eq(jobs.outletId, actor.outletId))).filter((j) => j.jobType === "DAILY_REPORT")).toHaveLength(1);
  });

  it("eight copies of one AI message reserve one run, and two people behind one address share its quota", async () => {
    const [a, b] = [(await demo()).actor, (await demo()).actor];
    const bucket = `ai.run:ip:test-${a.outletId}`;
    const begin = (actor: ActorScope, id: string) => createRunStore(db).beginRun({ workspaceId: actor.workspaceId, outletId: actor.outletId, actorId: actor.userId, actorRole: actor.role }, { clientMessageId: id, conversationId: null, text: "Cek stok", payload: { message: "Cek stok" }, now: new Date(), buckets: [`ai.run:user:${actor.userId}`, bucket] });
    const copies = await Promise.all(Array.from({ length: 8 }, () => begin(a, "same")));
    expect(copies.filter((r) => "run" in r && r.isNew)).toHaveLength(1);
    expect(new Set(copies.map((r) => "run" in r && r.run.runId)).size).toBe(1);

    const rest = await Promise.all(Array.from({ length: 20 }, (_, i) => begin(i % 2 ? a : b, `m-${i}`)));
    expect(rest.filter((r) => "run" in r)).toHaveLength(RUN_LIMIT - 1);
    for (const r of rest) if (!("run" in r)) expect(r).toMatchObject({ status: "RATE_LIMITED" });
    const stored = await Promise.all([a, b].map((x) => db.select().from(agentRuns).where(eq(agentRuns.outletId, x.outletId))));
    expect(stored.flat()).toHaveLength(RUN_LIMIT);
    await db.delete(rateLimits).where(inArray(rateLimits.bucket, [bucket, `ai.run:user:${a.userId}`, `ai.run:user:${b.userId}`]));
  });

  it("eight price choices at once for one question: one goes on, and eight results of it store one reply", async () => {
    const { actor, offerId } = await demo();
    const store = createRunStore(db);
    const scope = { workspaceId: actor.workspaceId, outletId: actor.outletId, actorId: actor.userId, actorRole: actor.role };
    const asked = await store.beginRun(scope, { clientMessageId: "ask", conversationId: null, text: "Promo", payload: "Promo", now: new Date() });
    if (!("run" in asked)) throw new Error("not reserved");
    const plan: PendingPlan = { id: "plan-1", version: 1, sourceHash: "x", input: { offerId, targetQty: 50, priceIdr: 18_000 }, options: [20_000, 22_000] };
    const finish = (run: typeof asked.run, status: "AWAITING_INPUT" | "COMPLETED", pending?: PendingPlan) => {
      const at = new Date().toISOString();
      return store.finishRun(scope, { ...run, status, finishedAt: at }, { id: crypto.randomUUID(), runId: run.runId, agent: "HQ", text: status, status, createdAt: at, cards: [], resultRefs: [] }, pending);
    };
    await finish(asked.run, "AWAITING_INPUT", plan);
    const { conversationId } = asked.run;
    const picks = await Promise.all(
      Array.from({ length: 8 }, (_, i) => store.beginRun(scope, { clientMessageId: `pick-${i}`, conversationId, text: "Pilih", payload: i, now: new Date(), selection: { planId: "plan-1", version: 1, priceIdr: i % 2 ? 20_000 : 22_000 } }))
    );
    const won = picks.flatMap((r) => ("run" in r ? [r] : []));
    expect(won).toHaveLength(1);
    expect(won[0].resumePlan).toEqual(plan);
    expect(picks.filter((r) => "status" in r && r.status === "STALE_ACTION")).toHaveLength(7);
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => finish(won[0].run, "COMPLETED")));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await store.getConversation(scope, conversationId))!.messages.map((m) => m.text)).toEqual(["Promo", "AWAITING_INPUT", "Pilih", "COMPLETED"]);
    await db.delete(rateLimits).where(eq(rateLimits.bucket, `ai.run:user:${actor.userId}`));
  });

  it("five chat plans for one menu at once: one is stored, and of five replacements one wins", async () => {
    const { actor, offerId } = await demo();
    const store = createRunStore(db);
    const scope = { workspaceId: actor.workspaceId, outletId: actor.outletId, actorId: actor.userId, actorRole: actor.role };
    const attempt = async (id: string, replaces: ChatPlan["replaces"]) => {
      const begun = await store.beginRun(scope, { clientMessageId: id, conversationId: null, text: "Promo", payload: id, now: new Date() });
      if (!("run" in begun)) throw new Error("not reserved");
      const at = new Date().toISOString();
      const run = { ...begun.run, status: "COMPLETED" as const, finishedAt: at };
      return () => store.finishRun(scope, run, { id: crypto.randomUUID(), runId: run.runId, agent: "HQ", text: "", status: "COMPLETED", createdAt: at, cards: [], resultRefs: [] }, undefined, { offerId, targetQty: 40, priceIdr: 22_000, replaces });
    };
    const race = async (tag: string, replaces: ChatPlan["replaces"]) => {
      const runs = await Promise.all(Array.from({ length: 5 }, (_, i) => attempt(`${tag}-${i}`, replaces)));
      const results = await Promise.allSettled(runs.map((finish) => finish()));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      for (const r of results) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "PLAN_CHANGED" });
    };
    await race("first", null);
    const open = await store.getOpenPlan(actor, offerId);
    expect(open).toMatchObject({ version: 1 });
    await race("second", open);
    const plans = await db.select().from(promoPlans).where(eq(promoPlans.outletId, actor.outletId)).orderBy(promoPlans.version);
    expect(plans.map((p) => [p.version, p.status])).toEqual([[1, "SUPERSEDED"], [2, "DRAFT"]]);
    const drafts = await db.select().from(poDrafts).where(eq(poDrafts.outletId, actor.outletId));
    expect(drafts.map((d) => d.status).sort()).toEqual(["PENDING", "SUPERSEDED"]);
    await db.delete(rateLimits).where(eq(rateLimits.bucket, `ai.run:user:${actor.userId}`));
  });

  it("forty wrong logins at once from one address: fifteen are checked", async () => {
    const address = `live-${crypto.randomUUID()}`;
    const email = `${address}@test.invalid`;
    const request = new Request("http://localhost/api/auth/login", { headers: { "x-forwarded-for": address } });
    const codes = await Promise.all(Array.from({ length: 40 }, () => login(db, request, { email, password: "salah" }).then(() => "OK", (e: { code?: string }) => e.code)));
    expect([codes.filter((c) => c === "INVALID_CREDENTIALS").length, codes.filter((c) => c === "RATE_LIMITED").length]).toEqual([RUN_LIMIT, 40 - RUN_LIMIT]);
  });

  it("three cleanups at once delete each expired demo once, also while one of them is reset", async () => {
    await purgeExpiredDemos(db);
    const expired = new Date(Date.now() - DEMO_TTL_MS);
    const old = await Promise.all(Array.from({ length: 6 }, () => createDemoSession(db, "kedai-kopi-senja", expired)));
    const { actor } = await demo();
    const [fresh, ...runs] = await Promise.all([resetDemo(db, old[0].actor), purgeExpiredDemos(db), purgeExpiredDemos(db), purgeExpiredDemos(db)]);
    actors.push(fresh.actor);
    expect(runs.map((r) => r.failedDemos)).toEqual([0, 0, 0]);
    const deleted = runs.reduce((n, r) => n + r.demosDeleted, 0);
    expect([5, 6]).toContain(deleted); // six when a cleanup got to the one that is reset first
    const left = await db.select({ id: workspaces.id }).from(workspaces).where(inArray(workspaces.id, [...old, fresh].map((s) => s.actor.workspaceId).concat(actor.workspaceId)));
    expect(left.map((w) => w.id).sort()).toEqual([fresh.actor.workspaceId, actor.workspaceId].sort());
  });

  it("one slot of a stock check, called by four schedulers and three clicks at once, prepares one set of drafts", async () => {
    const { actor, offerId } = await demo();
    await db.update(workspaces).set({ expiresAt: null }).where(eq(workspaces.id, actor.workspaceId));
    const body = { kind: "STOCK", name: "Cek stok", cadence: "daily", time: "21:00", offerId, targetQty: 50, priceIdr: 25_000 };
    const made = await Promise.all([1, 2, 3].map(() => createCustomAutomation(db, actor, body, "same-key")));
    expect(new Set(made.map((m) => m.id)).size).toBe(1);

    const now = new Date(made[0].nextDueAt!);
    const [clicks, scheduled] = await Promise.all([
      Promise.all([1, 2, 3].map(() => runCustomAutomationNow(db, actor, made[0].id, "same-click", now))),
      Promise.all([1, 2, 3, 4].map(() => runCustomAutomations(db, { outletId: actor.outletId, now }))),
    ]);
    expect(new Set(clicks.map((c) => c.id)).size).toBe(1);
    expect(scheduled.reduce((n, r) => n + r.automationsRun, 0)).toBe(1);
    const { runs } = await listCustomAutomations(db, actor);
    expect(runs.map((r) => r.status).sort()).toEqual(["DRAFTED", "LINKED"]);
    expect(await db.select().from(promoPlans).where(eq(promoPlans.outletId, actor.outletId))).toHaveLength(1);
  });

  it("AT-22/AT-23: voids during the daily run leave one current pattern with the right units, also for a new connection", async () => {
    const { actor, offerId } = await demo();
    await db.update(workspaces).set({ expiresAt: null }).where(eq(workspaces.id, actor.workspaceId)); // no schedule runs for an expired demo
    const sold = await Promise.all([0, 1, 2, 3].map((i) => createSale(db, actor, { cart: [{ offerId, qty: 1 }], idempotencyKey: `sale-${i}` })));
    const now = instantOf(addDays(localDate(new Date(), "Asia/Jakarta"), 1), "08:00", "Asia/Jakarta"); // the day of these sales is closed by then
    await Promise.all([
      ...Array.from({ length: 3 }, () => runSchedules(db, { outletId: actor.outletId, now })),
      ...sold.slice(1).map(({ receipt }) => voidSale(db, actor, receipt.saleId, { reason: "Salah input", version: 1, idempotencyKey: receipt.saleId }).then(() => dispatchEvents(db, { outletId: actor.outletId, now }))),
    ]);
    await dispatchEvents(db, { outletId: actor.outletId, now });

    const { Pool } = await import("@neondatabase/serverless");
    const { drizzle } = await import("drizzle-orm/neon-serverless");
    const pool = new Pool({ connectionString: url, max: 1 });
    try {
      const restarted = drizzle(pool, { schema }) as unknown as Database;
      const { insights, actual } = await getSalesAnalytics(restarted, actor, { from: localDate(new Date(Date.now() - 35 * 86_400_000), "Asia/Jakarta") }, now);
      const today = localDate(now, "Asia/Jakarta");
      expect(insights).toMatchObject([{ status: "CURRENT", period: { endExclusive: today } }]);
      expect(insights[0].value!.weekendUnits + insights[0].value!.weekdayUnits).toBe(actual.units);
      const memory = (await loadMemory(restarted, actor))!;
      const scope = { workspaceId: actor.workspaceId, outletId: actor.outletId, actorRole: "OWNER", agentRole: "HQ" } as const;
      expect(memory.store.listRelevantInsights(scope).data!.map((i) => i.id)).toEqual([insights[0].id]);
    } finally {
      await pool.end();
    }
  });
});
