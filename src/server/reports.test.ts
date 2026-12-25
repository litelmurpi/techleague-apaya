import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { and, eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { catalogOffers, inventoryItems, inventorySnapshots, jobs, reports, workspaces, supplierQuotes } from "@/db/schema";
import type { Database } from "@/db/types";
import { closedPeriod, createJobRunner } from "@/lib/ai/jobs";
import { getSalesAnalytics } from "./analytics";
import { listAudit } from "./approvals";
import { createDemoSession, switchDemoRole } from "./demo";
import { dispatchEvents } from "./dispatcher";
import { ApiError } from "./errors";
import { createHandlers } from "./handlers";
import { createJobStore } from "./job-store";
import { loadOutletData } from "./outlet-data";
import { createSale, voidSale } from "./pos";
import { closedPeriodOn, listAutomations, listReports, nextSlot, runSchedules, triggerAutomation, updateAutomation } from "./reports";
import { adjustStock } from "./stock";

let db: Database;
beforeAll(async () => {
  db = await createPgliteDb();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const NOW = new Date("2026-12-24T03:00:00.000Z"); // 24 Dec 10.00 WIB
const wib = (date: string, time = "07:00") => new Date(`${date}T${time}:00+07:00`);
let key = 0;

async function scenario() {
  const owner = (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor;
  const staff = (await switchDemoRole(db, owner, "STAFF")).actor;
  await db.update(workspaces).set({ expiresAt: null }).where(eq(workspaces.id, owner.workspaceId)); // these tests run for days
  const { items } = await listAutomations(db, owner);
  const [paket] = await db.select().from(catalogOffers).where(and(eq(catalogOffers.outletId, owner.outletId), eq(catalogOffers.name, "Paket Wisuda")));
  const run = (now: Date) => runSchedules(db, { outletId: owner.outletId, now });
  const sell = async (now: Date) => (await createSale(db, staff, { cart: [{ offerId: paket.id, qty: 1 }], idempotencyKey: `s${++key}` }, now)).receipt.saleId;
  const undo = async (saleId: string, now: Date) => {
    await voidSale(db, owner, saleId, { reason: "Salah input", version: 1, idempotencyKey: `v${++key}` }, now);
    await dispatchEvents(db, { outletId: owner.outletId, now });
  };
  const rows = () => db.select().from(reports).where(eq(reports.outletId, owner.outletId));
  const reportJobs = async () => (await db.select().from(jobs).where(eq(jobs.outletId, owner.outletId))).filter((j) => j.jobType.endsWith("_REPORT"));
  return { owner, staff, daily: items[0], monthly: items[1], run, sell, undo, rows, reportJobs };
}

const refusal = (promise: Promise<unknown>) => promise.then(() => null, (e: ApiError) => [e.status, e.code]);

describe("report slots", () => {
  it("closes the day before, or the month before, as the job runner does", () => {
    for (const at of [NOW, wib("2027-01-01"), wib("2027-03-01", "00:10"), wib("2026-12-31", "23:50")]) {
      for (const jobType of ["DAILY_REPORT", "MONTHLY_REPORT"] as const) {
        const date = new Date(at.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
        const { periodStart, periodEndExclusive } = closedPeriod(jobType, at.getTime());
        expect(closedPeriodOn(jobType, date)).toEqual({ start: periodStart, end: periodEndExclusive });
      }
    }
  });

  it("finds the next slot on the clock of the outlet", () => {
    const next = (type: "DAILY_REPORT" | "MONTHLY_REPORT", after: Date, zone = "Asia/Jakarta") => nextSlot(type, "07:00", zone, after).toISOString();
    expect(next("DAILY_REPORT", wib("2026-12-24", "06:59"))).toBe(wib("2026-12-24").toISOString());
    expect(next("DAILY_REPORT", wib("2026-12-24"))).toBe(wib("2026-12-25").toISOString());
    expect(next("DAILY_REPORT", wib("2026-12-24", "00:30"))).toBe(wib("2026-12-24").toISOString()); // still the 23rd in UTC
    expect(next("MONTHLY_REPORT", NOW)).toBe(wib("2027-01-01").toISOString());
    expect(next("MONTHLY_REPORT", wib("2027-01-01"))).toBe(wib("2027-02-01").toISOString());
    expect(next("DAILY_REPORT", wib("2026-12-24", "04:30"), "Asia/Jayapura")).toBe("2026-12-23T22:00:00.000Z");
  });
});

describe("report schedules (AT-20)", () => {
  it("writes one report per closed day with the figures of the dashboard, however often it runs", async () => {
    const s = await scenario();
    expect(s.daily).toMatchObject({ jobType: "DAILY_REPORT", runAt: "07:00", enabled: true, nextDueAt: wib("2026-12-25").toISOString(), lastResult: null });
    expect(s.monthly.nextDueAt).toBe(wib("2027-01-01").toISOString());
    await s.undo(await s.sell(NOW), NOW);
    await s.sell(NOW);
    expect(await s.run(wib("2026-12-25", "06:59"))).toEqual({ reportsCreated: 0, failedOutlets: 0 });

    const at = wib("2026-12-25", "07:01");
    const runs = await Promise.all([s.run(at), s.run(at), s.run(at)]);
    expect(runs.reduce((n, r) => n + r.reportsCreated, 0)).toBe(1);
    const [report] = await listReports(db, s.owner);
    const { actual, products } = await getSalesAnalytics(db, s.owner, { from: "2026-12-24", to: "2026-12-24" }, at);
    expect(report).toMatchObject({ jobType: "DAILY_REPORT", period: { from: "2026-12-24", to: "2026-12-24" }, revision: 1, trigger: "SCHEDULE", aiSummary: null });
    expect(report.metrics).toEqual({
      units: actual.units, revenueIdr: actual.revenueIdr, cogsIdr: actual.cogsIdr, grossProfitIdr: actual.grossProfitIdr,
      grossMarginPct: actual.grossMarginPct, transactions: actual.transactions, sourceKind: "synthetic", observedDays: 1, days: 1, products,
    });
    expect(actual.units).toBeGreaterThan(0);
    const [job] = await s.reportJobs();
    expect(job).toMatchObject({ jobType: "DAILY_REPORT", dedupeKey: "DAILY_REPORT:2026-12-24", state: "QUEUED", allowedActions: ["persist_report"], payloadJson: { periodStart: "2026-12-24", periodEndExclusive: "2026-12-25", revision: 1 } });
    const [next] = (await listAutomations(db, s.owner)).items;
    expect(next).toMatchObject({ nextDueAt: wib("2026-12-26").toISOString(), lastRunAt: at.toISOString(), lastResult: "REPORTED", version: 1 });
  });

  it("catches up on missed days, at most a week, and says how much of a month is on record", async () => {
    const s = await scenario();
    await s.run(wib("2027-01-10", "12:00"));
    const list = await listReports(db, s.owner);
    expect(list.filter((r) => r.jobType === "DAILY_REPORT").map((r) => r.period.from)).toEqual(
      ["2027-01-09", "2027-01-08", "2027-01-07", "2027-01-06", "2027-01-05", "2027-01-04", "2027-01-03"]
    );
    const december = list.find((r) => r.jobType === "MONTHLY_REPORT")!;
    expect(december.period).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect([december.metrics.days, december.metrics.observedDays]).toEqual([31, 31]);
    const november = (await triggerAutomation(db, s.owner, s.monthly.id, NOW)).report;
    expect([november.metrics.days, november.metrics.observedDays]).toEqual([30, 12]); // the demo history starts on 19 November
    expect((await listReports(db, s.owner, 2)).length).toBe(2);
  });

  it("adds a revision when a reported sale is voided, and leaves other periods alone", async () => {
    const s = await scenario();
    const saleId = await s.sell(NOW);
    await s.sell(NOW);
    await s.run(wib("2026-12-25", "08:00"));
    await s.run(wib("2027-01-01", "08:00"));
    const before = await listReports(db, s.owner);
    const count = (await s.rows()).length;
    const later = wib("2027-01-01", "09:00");
    await s.undo(await s.sell(later), later); // a sale of today is in no report
    expect((await s.rows()).length).toBe(count);

    await s.undo(saleId, later);
    const after = await listReports(db, s.owner);
    expect(after.length).toBe(before.length);
    const changed = after.filter((r) => r.revision > 1);
    expect(changed.map((r) => [r.jobType, r.period.from, r.trigger, r.revision])).toEqual([
      ["MONTHLY_REPORT", "2026-12-01", "CORRECTION", 2],
      ["DAILY_REPORT", "2026-12-24", "CORRECTION", 2],
    ]);
    const old = before.find((r) => r.jobType === "MONTHLY_REPORT")!;
    expect(changed[0].metrics.units).toBe(old.metrics.units - 1);
    expect((await s.reportJobs()).map((j) => j.dedupeKey)).toContain("MONTHLY_REPORT:2026-12-01:r2");
    await dispatchEvents(db, { outletId: s.owner.outletId, now: later });
    expect((await listReports(db, s.owner)).filter((r) => r.revision > 2)).toEqual([]);
  });

  it("stops while a schedule is off and starts again from the next slot", async () => {
    const s = await scenario();
    const off = await updateAutomation(db, s.owner, s.daily.id, { version: 1, enabled: false }, NOW);
    expect(off).toMatchObject({ enabled: false, nextDueAt: null, version: 2 });
    expect(await s.run(wib("2026-12-27", "08:00"))).toMatchObject({ reportsCreated: 0 });

    const now = wib("2026-12-27", "08:00");
    const on = await updateAutomation(db, s.owner, s.daily.id, { version: 2, enabled: true }, now);
    expect(on).toMatchObject({ runAt: "07:00", nextDueAt: wib("2026-12-28").toISOString(), version: 3 });
    expect(await updateAutomation(db, s.owner, s.daily.id, { version: 3, enabled: true }, now)).toEqual(on); // nothing changed
    await s.run(wib("2026-12-28", "07:01"));
    expect((await listReports(db, s.owner)).map((r) => r.period.from)).toEqual(["2026-12-27"]);
    const [event] = (await listAudit(db, s.owner)).items;
    expect(event).toMatchObject({ action: "AUTOMATION_UPDATED", payload: { name: "Laporan harian", changes: ["diaktifkan"] } });
  });

  it("a change never drops a slot that has already passed", async () => {
    const s = await scenario();
    await updateAutomation(db, s.owner, s.daily.id, { version: 1, enabled: false }, wib("2026-12-25", "07:30"));
    expect((await listReports(db, s.owner)).map((r) => r.period.from)).toEqual(["2026-12-24"]);
  });

  it("refuses old versions, wrong input, staff and other outlets", async () => {
    const s = await scenario();
    const other = await scenario();
    const update = (body: Record<string, unknown>, id = s.daily.id) => refusal(updateAutomation(db, s.owner, id, body, NOW));
    expect(await update({ version: 9, enabled: false })).toEqual([409, "VERSION_CONFLICT"]);
    expect(await update({ enabled: false })).toEqual([400, "INVALID_INPUT"]);
    // The hour is fixed in P0, also when it is asked for together with a change that is allowed.
    for (const runAt of ["09:30", "07:00", "", null]) expect(await update({ version: 1, enabled: false, runAt })).toEqual([400, "INVALID_INPUT"]);
    expect(await update({ version: 1, enabled: "ya" })).toEqual([400, "INVALID_INPUT"]);
    expect(await update({ version: 1, enabled: false }, other.daily.id)).toEqual([404, "NOT_FOUND"]);
    expect(await refusal(triggerAutomation(db, s.owner, other.daily.id, NOW))).toEqual([404, "NOT_FOUND"]);
    expect(await refusal(triggerAutomation(db, s.owner, "x", NOW))).toEqual([404, "NOT_FOUND"]);
    for (const call of [
      listAutomations(db, s.staff), listReports(db, s.staff), triggerAutomation(db, s.staff, s.daily.id, NOW),
      updateAutomation(db, s.staff, s.daily.id, { version: 1, enabled: false }, NOW),
    ]) expect(await refusal(call)).toEqual([403, "FORBIDDEN"]);
    expect((await listAutomations(db, s.owner)).items).toEqual([s.daily, s.monthly]);
    expect((await listAudit(db, s.owner)).items.map((e) => e.action).sort()).toEqual(["AUTOMATION_RUN_DENIED", "AUTOMATION_UPDATE_DENIED"]);
  });

  it("skips demos that have expired", async () => {
    const s = await scenario();
    await db.update(workspaces).set({ expiresAt: NOW }).where(eq(workspaces.id, s.owner.workspaceId));
    expect(await s.run(wib("2026-12-25", "08:00"))).toMatchObject({ reportsCreated: 0 });
  });
});

describe("run now", () => {
  it("gives the last closed day, once, also while the schedule is off", async () => {
    const s = await scenario();
    await updateAutomation(db, s.owner, s.daily.id, { version: 1, enabled: false }, NOW);
    const [a, b] = [await triggerAutomation(db, s.owner, s.daily.id, NOW), await triggerAutomation(db, s.owner, s.daily.id, NOW)];
    expect(a).toMatchObject({ created: true, report: { period: { from: "2026-12-23", to: "2026-12-23" }, trigger: "MANUAL", revision: 1 } });
    expect(b).toEqual({ report: a.report, created: false });
    expect([(await s.rows()).length, (await s.reportJobs()).length]).toEqual([1, 1]);
    expect((await listAudit(db, s.owner)).items.filter((e) => e.action === "REPORT_CREATED")).toHaveLength(1);
  });

  it("says so when nothing was on record", async () => {
    const owner = (await createDemoSession(db, "toko-ritel-karya-lokal", NOW)).actor; // starts without any sales
    const monthly = (await listAutomations(db, owner)).items[1];
    expect(await refusal(triggerAutomation(db, owner, monthly.id, NOW))).toEqual([422, "NO_SALES_ON_RECORD"]);
    expect(await listReports(db, owner)).toEqual([]);
  });
});

it("shows the summary of the AI job runner beside the figures it was written for, also after a correction", async () => {
  const s = await scenario();
  const saleId = await s.sell(NOW);
  const at = wib("2026-12-25", "08:00");
  await s.run(at);
  const { outletName, ...data } = await loadOutletData(db, s.owner.outletId);
  const rows = data.offers.map((o) => ({ date: "2026-12-24", offerId: o.id, qtySold: 1, revenueIdr: 1, cogsIdr: 1, source: "synthetic" as const }));
  let summary = "Penjualan stabil.";
  const runner = createJobRunner({
    store: createJobStore(db, () => at.getTime()),
    clock: () => at.getTime(),
    resolve: (role) => ({
      role, provider: "mock", modelId: "mock", quotaDomain: "mock",
      model: new MockLanguageModelV4({
        doGenerate: async () => ({
          content: [{ type: "text", text: summary }], finishReason: { unified: "stop", raw: "stop" }, warnings: [],
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
        }),
      }),
    }),
    loadScope: (workspaceId) =>
      workspaceId === s.owner.workspaceId
        ? { policyVersion: "policy-v1", fixture: { synthetic: true, workspace: { ...data, id: workspaceId, name: outletName, outletName }, history: { workspaceId, rows } } }
        : null,
  });
  const work = async () => {
    for (let i = 0; i < 100 && (await runner.runOnce()).state !== "IDLE"; i++);
  };
  await work();
  const [job] = await s.reportJobs();
  expect([job.state, job.errorCode]).toEqual(["COMPLETED", null]);
  expect((await listReports(db, s.owner))[0].aiSummary).toBe("Penjualan stabil.");

  await s.undo(saleId, at);
  expect((await listReports(db, s.owner))[0]).toMatchObject({ revision: 2, aiSummary: null });
  summary = "Satu transaksi dibatalkan.";
  await work();
  const done = await s.reportJobs();
  expect(done.map((j) => j.state)).toEqual(["COMPLETED", "COMPLETED"]);
  expect(new Set(done.map((j) => JSON.stringify(j.resultRefs))).size).toBe(2);
  expect((await listReports(db, s.owner))[0]).toMatchObject({ revision: 2, aiSummary: summary });
});

it("AT-20: the scheduler writes the report while nobody has the page open, and reading writes nothing", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.stubEnv("CRON_SECRET", "rahasia-uji");
  const h = createHandlers(async () => db);
  const url = "http://localhost:3000/api";
  const demo = await h.demoCreate(new Request(`${url}/demo`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
  const headers = { cookie: demo.headers.get("set-cookie")!.split(";")[0] };
  const { actor } = (await demo.json()).data;
  const periods = async () => {
    await h.automationsList(new Request(`${url}/automations`, { headers }));
    const { data } = await (await h.reportsList(new Request(`${url}/reports`, { headers }))).json();
    return data.items.map((r: { trigger: string; period: { from: string } }) => [r.trigger, r.period.from]);
  };
  expect(await periods()).toEqual([["SCHEDULE", "2026-12-23"]]); // the slot of this morning, written with the demo
  await db.update(workspaces).set({ expiresAt: null }).where(eq(workspaces.id, actor.workspaceId));

  vi.setSystemTime(wib("2026-12-25", "07:20"));
  expect(await periods()).toHaveLength(1); // due, and still only read
  const response = await h.cronDispatch(new Request(`${url}/cron/dispatch`, { headers: { authorization: "Bearer rahasia-uji" } }));
  expect((await response.json()).data.reportsCreated).toBeGreaterThanOrEqual(1);
  expect(await periods()).toEqual([["SCHEDULE", "2026-12-24"], ["SCHEDULE", "2026-12-23"]]);
});

it("lists what the stock watch found, open items first", async () => {
  const s = await scenario();
  const count = async (name: string, counted: number) => {
    const [item] = await db.select().from(inventoryItems).where(and(eq(inventoryItems.outletId, s.owner.outletId), eq(inventoryItems.name, name)));
    const [stock] = await db.select().from(inventorySnapshots).where(eq(inventorySnapshots.inventoryItemId, item.id));
    await adjustStock(db, s.owner, { items: [{ itemId: item.id, counted, unit: item.baseUnit, version: stock.version }], reason: "Hitung fisik", idempotencyKey: `c${++key}` }, NOW);
    await dispatchEvents(db, { outletId: s.owner.outletId, now: NOW });
  };
  const [caramel] = await db.select().from(inventoryItems).where(and(eq(inventoryItems.outletId, s.owner.outletId), eq(inventoryItems.name, "Sirup Karamel")));
  await db.insert(supplierQuotes).values({ outletId: s.owner.outletId, supplierName: "Contoh Sirup", inventoryItemId: caramel.id, packSizeBaseUnit: "750", packUnitLabel: "Botol", pricePerPackIdr: 30_000, moqPacks: 1, leadTimeDays: 2 });
  await count("Susu Oat", 1_500);
  await count("Susu Oat", 9_000);
  const { stockFindings } = await listAutomations(db, s.owner);
  expect(stockFindings.map((f) => [f.name, f.closedAt === null])).toEqual([["Sirup Karamel", true], ["Susu Oat", false]]);
  expect(stockFindings[1]).toMatchObject({ unit: "ml", available: 1_500, requiredQty: 7_714 });
});
