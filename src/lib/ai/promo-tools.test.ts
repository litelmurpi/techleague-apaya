import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { computeSourceDataHash } from "../umkm-engine";
import { presetKedaiKopiSenja, presetTokoRitelKaryaLokal } from "../workspace-model";
import { parseScopedFixture } from "./context";
import { createMemoryStore, createTrustedScope } from "./memory";
import {
  crc32, evaluatePoDraftFreshness, createPromoArtifactStore, createStaffOperationalTools, evaluatePromoCampaign, generatePromoPoster, prepareProcurementDraft,
  type PosterInput, type ToolScope,
} from "./promo-tools";
import type { AgentRole } from "./models";

const WS = "ws-kopi-senja";
const OUT = "outlet-dramaga";
const now = () => new Date("2026-12-22T03:00:00Z");
const fixture = () => ({ synthetic: true as const, workspace: { ...presetKedaiKopiSenja(0), outletId: OUT } });
const owner = (agentRole: AgentRole, outletId = OUT): ToolScope => ({ workspaceId: WS, outletId, actorRole: "OWNER", agentRole, actorId: "owner-1" });
const staff = (actorId = "staff-ani", outletId = OUT): ToolScope => ({ workspaceId: WS, outletId, actorRole: "STAFF", agentRole: "STAFF", actorId });

const plan = { kind: "PROMO_PLAN" as const, planId: "plan-wisuda", planVersion: 1 };
const poInput = (over: Record<string, unknown> = {}) => ({ sourceRef: plan, offerId: "paket-wisuda", priceIdr: 22000, targetQty: 50, idempotencyKey: "po-wisuda-0001", ...over });
const posterInput = (over: Partial<PosterInput> = {}): PosterInput => ({
  offerId: "paket-wisuda", planId: "plan-wisuda", planVersion: 1, priceIdr: 22000, promoPeriod: { start: "2026-12-26", end: "2026-12-28" }, ...over,
});
const evalInput = (over: Record<string, unknown> = {}) => ({
  offerId: "paket-wisuda", planId: "plan-wisuda", planVersion: 1, priceIdr: 22000, targetQty: 50, actualUnits: 40,
  sourceKind: "POS" as const, asOf: "2026-12-29T00:00:00Z", ...over,
});
const FINANCIAL = /hpp|unitCost|margin|cogs|profit|supplier|12500|12\.500|freshdairy|kopisupply/i;
const inPromo = () => new Date("2026-12-27T03:00:00Z");

/** Walks every chunk checking length and CRC; returns chunk types, IHDR fields and inflated scanlines. */
function decodePng(base64: string) {
  const buf = Buffer.from(base64, "base64");
  expect([...buf.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const types: string[] = [];
  const idat: Buffer[] = [];
  let ihdr: Buffer | undefined;
  for (let at = 8; at < buf.length;) {
    const len = buf.readUInt32BE(at);
    const type = buf.subarray(at + 4, at + 8).toString("ascii");
    const data = buf.subarray(at + 8, at + 8 + len);
    expect(buf.readUInt32BE(at + 8 + len)).toBe(crc32(buf.subarray(at + 4, at + 8 + len)));
    types.push(type);
    if (type === "IHDR") ihdr = data;
    if (type === "IDAT") idat.push(data);
    at += 12 + len;
  }
  return { types, width: ihdr!.readUInt32BE(0), height: ihdr!.readUInt32BE(4), bitDepth: ihdr![8], colorType: ihdr![9], raw: inflateSync(Buffer.concat(idat)) };
}

describe("AT-04 prepareProcurementDraft", () => {
  it("drafts the oat shortage for 50 Paket Wisuda @ Rp22.000 without approving or mutating stock", () => {
    const store = createPromoArtifactStore();
    const fx = fixture();
    const before = JSON.stringify(fx);
    const res = prepareProcurementDraft(store, fx, owner("OPS"), poInput(), { now });
    expect(res.status).toBe("ok");
    const draft = res.data!.draft!;
    expect(draft).toMatchObject({ status: "PENDING_OWNER_APPROVAL", poApproved: false, totalIdr: 240000, version: 1, expiresAt: "2026-12-23T03:00:00.000Z" });
    expect(draft.items).toEqual([expect.objectContaining({ itemId: "oat", shortage: 10000, supplierId: "freshdairy", packs: 10, totalIdr: 240000 })]);
    const { offers, items, quotes, policy } = fx.workspace;
    expect(draft.sourceSnapshot).toMatchObject({ offerId: "paket-wisuda", composition: expect.arrayContaining([{ itemId: "oat", qty: 300 }]) });
    expect(draft.sourceHash).toBe(computeSourceDataHash(offers.find(offer => offer.id === "paket-wisuda")!, items, quotes, policy));
    expect(JSON.stringify(fx)).toBe(before);

    const replay = prepareProcurementDraft(store, fx, owner("OPS"), poInput(), { now });
    expect(replay).toMatchObject({ status: "ok", data: { idempotentReplay: true, draft: { id: draft.id } } });
    expect(prepareProcurementDraft(store, fx, owner("OPS"), poInput({ targetQty: 60 })).status).toBe("conflict");
    expect(store.state.poDrafts).toHaveLength(1);
  });

  it("replays an expired draft as stale, never as an active ok draft", () => {
    const store = createPromoArtifactStore();
    prepareProcurementDraft(store, fixture(), owner("OPS"), poInput(), { now });
    const later = () => new Date("2026-12-23T03:00:00Z");
    const replay = prepareProcurementDraft(store, fixture(), owner("OPS"), poInput(), { now: later });
    expect(replay).toMatchObject({ status: "stale", issues: [{ code: "DRAFT_EXPIRED" }], data: { idempotentReplay: true, draft: { poApproved: false } } });
    expect(store.state.poDrafts).toHaveLength(1);
  });

  it("blocks Rp18.000 on margin policy and creates zero drafts", () => {
    const store = createPromoArtifactStore();
    const res = prepareProcurementDraft(store, fixture(), owner("HQ"), poInput({ priceIdr: 18000 }));
    expect(res.status).toBe("blocked");
    expect(res.issues?.[0].code).toBe("MARGIN_BELOW_POLICY");
    expect(store.state.poDrafts).toHaveLength(0);
  });

  it("blocks over the spending limit with zero drafts", () => {
    const store = createPromoArtifactStore();
    const res = prepareProcurementDraft(store, fixture(), owner("OPS"), poInput({ targetQty: 80 }));
    expect(res.status).toBe("blocked");
    expect(res.issues?.[0].code).toBe("SPENDING_LIMIT_EXCEEDED");
    expect(store.state.poDrafts).toHaveLength(0);
  });

  it("drafts from a stock episode without a promo plan", () => {
    const store = createPromoArtifactStore();
    const res = prepareProcurementDraft(store, fixture(), owner("OPS"), {
      sourceRef: { kind: "STOCK_EPISODE", episodeId: "ep-oat-1" }, lines: [{ itemId: "oat", requiredQty: 8000 }], idempotencyKey: "po-episode-001",
    });
    expect(res.status).toBe("ok");
    expect(res.data!.draft).toMatchObject({ sourceRef: { kind: "STOCK_EPISODE", episodeId: "ep-oat-1" }, totalIdr: 120000, poApproved: false });
  });

  it("rejects staff, creative and cross-outlet callers", () => {
    const store = createPromoArtifactStore();
    expect(prepareProcurementDraft(store, fixture(), staff(), poInput()).status).toBe("forbidden");
    expect(prepareProcurementDraft(store, fixture(), owner("CREATIVE"), poInput()).status).toBe("forbidden");
    expect(prepareProcurementDraft(store, fixture(), owner("OPS", "outlet-lain"), poInput()).status).toBe("forbidden");
    expect(store.state.poDrafts).toHaveLength(0);
  });
});

describe("AT-14 generatePromoPoster", () => {
  it("renders an ACTIVE Rp22.000 poster without cost data, then outdates it on revision", () => {
    const store = createPromoArtifactStore();
    const v1 = generatePromoPoster(store, fixture(), owner("CREATIVE"), posterInput(), { now });
    expect(v1.status).toBe("ok");
    const p1 = v1.data!.poster;
    expect(p1).toMatchObject({ status: "ACTIVE", planId: "plan-wisuda", planVersion: 1, priceIdr: 22000, copy: { priceLabel: "Rp22.000", offerName: "Paket Wisuda" } });
    expect(p1.svg).toContain("Rp22.000");
    expect(JSON.stringify({ ...p1, pngBase64: undefined })).not.toMatch(FINANCIAL);
    expect(generatePromoPoster(store, fixture(), owner("CREATIVE"), posterInput()).data!.idempotentReplay).toBe(true);

    const v2 = generatePromoPoster(store, fixture(), owner("HQ"), posterInput({ planVersion: 2, priceIdr: 23000 }), { now });
    expect(v2.status).toBe("ok");
    expect(v2.data!.poster).toMatchObject({ status: "ACTIVE", priceIdr: 23000, copy: { priceLabel: "Rp23.000" } });
    expect(v2.data!.poster.svg).toContain("Rp23.000");
    expect(v2.data!.outdatedPosterIds).toEqual([p1.id]);
    expect(store.state.posters.find(p => p.id === p1.id)!.status).toBe("OUTDATED");
    expect(store.state.posters.filter(p => p.status === "ACTIVE")).toHaveLength(1);
    expect(generatePromoPoster(store, fixture(), owner("CREATIVE"), posterInput()).status).toBe("stale");
  });

  it("renders a decodable PNG with only IHDR/IDAT/IEND chunks", () => {
    const { poster } = generatePromoPoster(createPromoArtifactStore(), fixture(), owner("CREATIVE"), posterInput(), { now }).data!;
    expect(poster).toMatchObject({ mimeType: "image/png", width: 360, height: 450 });
    const png = decodePng(poster.pngBase64);
    expect(png).toMatchObject({ types: ["IHDR", "IDAT", "IEND"], width: 360, height: 450, bitDepth: 8, colorType: 2 });
    expect(png.raw.length).toBe((360 * 3 + 1) * 450);
    const pixel = (x: number, y: number) => [...png.raw.subarray(y * 1081 + 1 + x * 3, y * 1081 + 4 + x * 3)];
    expect(pixel(0, 0)).toEqual([31, 26, 23]);
    expect(pixel(0, 300)).toEqual([246, 239, 230]);
    expect(png.raw.subarray(200 * 1081, 256 * 1081).includes(176)).toBe(true); // price glyphs in accent color

    const repriced = generatePromoPoster(createPromoArtifactStore(), fixture(), owner("CREATIVE"), posterInput({ priceIdr: 23000 }), { now }).data!.poster;
    expect(repriced.pngBase64).not.toBe(poster.pngBase64);
  });

  it("rejects a lower planVersion than the active poster as stale", () => {
    const store = createPromoArtifactStore();
    expect(generatePromoPoster(store, fixture(), owner("CREATIVE"), posterInput({ planVersion: 3 }), { now }).status).toBe("ok");
    const older = generatePromoPoster(store, fixture(), owner("CREATIVE"), posterInput({ planVersion: 2, priceIdr: 24000 }), { now });
    expect(older).toMatchObject({ status: "stale", issues: [{ code: "PLAN_VERSION_STALE" }] });
    expect(store.state.posters.map(p => [p.planVersion, p.status])).toEqual([[3, "ACTIVE"]]);
  });

  it("blocks a low-margin Rp18.000 poster and denies staff", () => {
    const store = createPromoArtifactStore();
    expect(generatePromoPoster(store, fixture(), owner("CREATIVE"), posterInput({ priceIdr: 18000 })).status).toBe("blocked");
    expect(generatePromoPoster(store, fixture(), staff(), posterInput()).status).toBe("forbidden");
    expect(generatePromoPoster(store, fixture(), owner("FINANCE"), posterInput()).status).toBe("forbidden");
    expect(store.state.posters).toHaveLength(0);
  });

  it("escapes markup in the SVG", () => {
    const fx = fixture();
    fx.workspace.offers[0].name = `Paket <script>"x"</script>`;
    const res = generatePromoPoster(createPromoArtifactStore(), fx, owner("CREATIVE"), posterInput());
    expect(res.data!.poster.svg).not.toContain("<script>");
  });
});

describe("AT-16 evaluatePromoCampaign", () => {
  it("computes exact realization for 40 Paket Wisuda and records the outcome in memory", () => {
    const store = createPromoArtifactStore();
    const memoryStore = createMemoryStore();
    const trustedScope = createTrustedScope({ workspaceId: WS, outletId: OUT, agentRole: "FINANCE", runId: "run-eval-1" });
    const res = evaluatePromoCampaign(store, fixture(), owner("FINANCE"), evalInput(), { now, memoryStore, trustedScope });
    expect(res.status).toBe("ok");
    expect(res.data!.evaluation).toMatchObject({
      hppIdr: 12500, targetRevenueIdr: 1100000, actualRevenueIdr: 880000, revenueVarianceIdr: -220000,
      actualCogsIdr: 500000, actualGrossProfitIdr: 380000, achievementPct: 80, unitVariance: -10,
    });
    expect(res.data!.evaluation.recommendation).toContain("80%");
    expect(res.data!.memoryStatus).toBe("ok");
    const outcomes = memoryStore.listPromoOutcomes({ workspaceId: WS, outletId: OUT, actorRole: "OWNER", agentRole: "FINANCE" });
    expect(outcomes.data).toEqual([expect.objectContaining({ planId: "plan-wisuda", actualUnitsSold: 40, actualGrossProfitIdr: 380000 })]);

    expect(evaluatePromoCampaign(store, fixture(), owner("HQ"), evalInput()).data!.idempotentReplay).toBe(true);
    expect(evaluatePromoCampaign(store, fixture(), owner("FINANCE"), evalInput({ actualUnits: 41 })).status).toBe("conflict");
    expect(evaluatePromoCampaign(store, fixture(), owner("FINANCE"), evalInput({ sourceKind: "MANUAL" })).data!.idempotentReplay).toBe(false);
    expect(store.state.evaluations).toHaveLength(2);
  });

  it("replays a retry with a later asOf and rejects a trusted scope from another outlet", () => {
    const store = createPromoArtifactStore();
    expect(evaluatePromoCampaign(store, fixture(), owner("FINANCE"), evalInput(), { now }).status).toBe("ok");
    expect(evaluatePromoCampaign(store, fixture(), owner("FINANCE"), evalInput({ asOf: "2026-12-30T00:00:00Z" })).data!.idempotentReplay).toBe(true);
    const memoryStore = createMemoryStore();
    const foreign = createTrustedScope({ workspaceId: WS, outletId: "outlet-lain", agentRole: "FINANCE", runId: "run-eval-2" });
    const denied = evaluatePromoCampaign(createPromoArtifactStore(), fixture(), owner("FINANCE"), evalInput(), { memoryStore, trustedScope: foreign });
    expect(denied).toMatchObject({ status: "forbidden", issues: [{ code: "SCOPE_DENIED" }] });
  });

  it("denies staff and creative", () => {
    const store = createPromoArtifactStore();
    expect(evaluatePromoCampaign(store, fixture(), staff(), evalInput()).status).toBe("forbidden");
    expect(evaluatePromoCampaign(store, fixture(), owner("CREATIVE"), evalInput()).status).toBe("forbidden");
    expect(store.state.evaluations).toHaveLength(0);
  });
});

describe("AT-21 staff operational tools", () => {
  function seeded() {
    const store = createPromoArtifactStore();
    generatePromoPoster(store, fixture(), owner("CREATIVE"), posterInput(), { now });
    const ops = createStaffOperationalTools(store, fixture(), owner("OPS"), { now });
    ops.assignStaffTask({ taskId: "task-oat-1", assigneeId: "staff-ani", title: "Cek stok susu oat", itemId: "oat" });
    ops.assignStaffTask({ taskId: "task-cup-1", assigneeId: "staff-budi", title: "Cek cup" });
    const other = createStaffOperationalTools(store, { synthetic: true, workspace: { ...presetKedaiKopiSenja(0), outletId: "outlet-lain" } }, owner("OPS", "outlet-lain"));
    other.assignStaffTask({ taskId: "task-other-1", assigneeId: "staff-ani", title: "Outlet lain" });
    return store;
  }

  it("shows staff active promotions without financial fields", () => {
    const tools = createStaffOperationalTools(seeded(), fixture(), staff(), { now: inPromo });
    const res = tools.getActivePromotions();
    expect(res.data).toEqual([{ offerId: "paket-wisuda", offerName: "Paket Wisuda", priceIdr: 22000, headline: "Promo Paket Wisuda", promoPeriod: "2026-12-26 s.d. 2026-12-28", posterStatus: "ACTIVE" }]);
    expect(JSON.stringify(res)).not.toMatch(FINANCIAL);
  });

  it("hides promotions outside their WIB date window", () => {
    const store = seeded();
    for (const at of ["2026-12-25T16:59:00Z", "2026-12-28T17:00:00Z"]) {
      expect(createStaffOperationalTools(store, fixture(), staff(), { now: () => new Date(at) }).getActivePromotions().data).toEqual([]);
    }
    expect(createStaffOperationalTools(store, fixture(), staff(), { now: () => new Date("2026-12-25T17:00:00Z") }).getActivePromotions().data).toHaveLength(1);
  });

  it("scopes task ids per outlet so another tenant's id never conflicts", () => {
    const store = seeded();
    const other = createStaffOperationalTools(store, { synthetic: true, workspace: { ...presetKedaiKopiSenja(0), outletId: "outlet-lain" } }, owner("OPS", "outlet-lain"));
    expect(other.assignStaffTask({ taskId: "task-oat-1", assigneeId: "staff-ani", title: "Cek oat outlet lain" })).toMatchObject({ status: "ok", data: { idempotentReplay: false } });
    const mine = createStaffOperationalTools(store, fixture(), staff(), { now });
    expect(mine.completeStaffTask({ taskId: "task-oat-1", observedNote: "Ada 3", idempotencyKey: "done-task-oat-1", expectedVersion: 1 }).status).toBe("ok");
    expect(store.state.tasks.filter(t => t.id === "task-oat-1").map(t => [t.outletId, t.status])).toEqual([[OUT, "DONE"], ["outlet-lain", "OPEN"]]);
  });

  it("lists only the staff member's own tasks in the active outlet", () => {
    const store = seeded();
    expect(createStaffOperationalTools(store, fixture(), staff()).getMyTasks().data!.map(t => t.id)).toEqual(["task-oat-1"]);
    expect(createStaffOperationalTools(store, fixture(), staff("staff-budi")).getMyTasks().data!.map(t => t.id)).toEqual(["task-cup-1"]);
    expect(createStaffOperationalTools(store, fixture(), staff("staff-ani", "outlet-lain")).getMyTasks().status).toBe("forbidden");
  });

  it("completes a task idempotently without mutating stock", () => {
    const store = seeded();
    const fx = fixture();
    const before = JSON.stringify(fx);
    const tools = createStaffOperationalTools(store, fx, staff(), { now });
    const input = { taskId: "task-oat-1", observedNote: "Sisa 4 botol", observedStockQty: 4000, idempotencyKey: "done-task-oat-1", expectedVersion: 1 };
    const done = tools.completeStaffTask(input);
    expect(done).toMatchObject({ status: "ok", data: { stockMutated: false, idempotentReplay: false, task: { status: "DONE", completedBy: "staff-ani", observedNote: "Sisa 4 botol", completedAt: "2026-12-22T03:00:00.000Z" } } });
    expect(tools.completeStaffTask(input).data!.idempotentReplay).toBe(true);
    expect(tools.completeStaffTask({ ...input, observedNote: "Lain" }).status).toBe("conflict");
    expect(JSON.stringify(fx)).toBe(before);

    expect(tools.completeStaffTask({ ...input, taskId: "task-cup-1", idempotencyKey: "done-task-cup-1" }).status).toBe("not_found");
    expect(tools.completeStaffTask({ ...input, taskId: "task-other-1", idempotencyKey: "done-task-oth-1" }).status).toBe("not_found");
    expect(store.state.tasks.find(t => t.id === "task-cup-1")!.status).toBe("OPEN");
    expect(createStaffOperationalTools(store, fixture(), owner("OPS")).getMyTasks().data!.find(t => t.id === "task-oat-1")!.status).toBe("DONE");
  });

  it("denies staff from owner tools and task assignment", () => {
    const store = seeded();
    expect(prepareProcurementDraft(store, fixture(), staff(), poInput()).status).toBe("forbidden");
    expect(generatePromoPoster(store, fixture(), staff(), posterInput()).status).toBe("forbidden");
    expect(evaluatePromoCampaign(store, fixture(), staff(), evalInput()).status).toBe("forbidden");
    expect(createStaffOperationalTools(store, fixture(), staff()).assignStaffTask({ taskId: "t-x", assigneeId: "staff-ani", title: "x" }).status).toBe("forbidden");
    expect(createStaffOperationalTools(store, fixture(), owner("FINANCE")).getMyTasks().status).toBe("forbidden");
    expect(createStaffOperationalTools(store, fixture(), { ...staff(), actorId: undefined }).getMyTasks().status).toBe("forbidden");
  });

  it("rejects completion without an expectedVersion and keeps the task open", () => {
    const store = seeded();
    const tools = createStaffOperationalTools(store, fixture(), staff(), { now });
    // @ts-expect-error Exercise the runtime boundary with a missing version.
    const result = tools.completeStaffTask({ taskId: "task-oat-1", observedNote: "Sudah dicek", idempotencyKey: "complete-oat" });
    expect(result).toMatchObject({ status: "invalid_input", issues: [{ code: "INVALID_FIELD", field: "expectedVersion" }] });
    expect(tools.getMyTasks().data).toMatchObject([{ id: "task-oat-1", status: "OPEN", version: 1 }]);
  });

  it("shows an unassigned check to staff in the same outlet and records exactly one completion", async () => {
    const store = createPromoArtifactStore();
    const fx = fixture();
    const before = structuredClone(fx);
    const ops = createStaffOperationalTools(store, fx, owner("OPS"), { now });
    const ani = createStaffOperationalTools(store, fx, staff(), { now });
    const budi = createStaffOperationalTools(store, fx, staff("staff-budi"), { now });
    const otherFx = { ...fx, workspace: { ...fx.workspace, outletId: "outlet-lain" } };
    const other = createStaffOperationalTools(store, otherFx, staff("staff-ani", "outlet-lain"), { now });
    const task = { taskId: "outlet-check", title: "Cek stok susu oat", itemId: "oat" };
    const input = { taskId: task.taskId, idempotencyKey: "complete-outlet-check", expectedVersion: 1, observedNote: "Ada 4 botol", observedStockQty: 4000 };

    const assigned = ops.assignStaffTask(task);
    expect(assigned).toMatchObject({ status: "ok", data: { task: { id: task.taskId, status: "OPEN", version: 1 }, idempotentReplay: false } });
    expect(assigned.data?.task).not.toHaveProperty("assigneeId");
    for (const tools of [ani, budi, ops]) expect(tools.getMyTasks().data).toEqual([assigned.data?.task]);
    expect(other.getMyTasks().data).toEqual([]);
    expect(other.completeStaffTask(input)).toMatchObject({ status: "not_found", issues: [{ code: "TASK_NOT_FOUND" }] });

    expect(budi.completeStaffTask({ ...input, expectedVersion: 2 })).toMatchObject({ status: "conflict", issues: [{ code: "VERSION_CONFLICT" }] });
    expect(store.state.tasks).toMatchObject([{ status: "OPEN", version: 1 }]);
    const [completed, competing] = await Promise.all([
      Promise.resolve().then(() => budi.completeStaffTask(input)),
      Promise.resolve().then(() => ani.completeStaffTask(input)),
    ]);
    expect(completed).toMatchObject({ status: "ok", data: { idempotentReplay: false, stockMutated: false,
      task: { status: "DONE", version: 2, completedBy: "staff-budi", completedAt: now().toISOString(), observedNote: input.observedNote, observedStockQty: 4000 } } });
    expect(competing).toMatchObject({ status: "conflict", issues: [{ code: "TASK_ALREADY_COMPLETED" }] });
    expect(budi.completeStaffTask(input)).toEqual({ status: "ok", data: { ...completed.data, idempotentReplay: true } });
    for (const changed of [{ ...input, idempotencyKey: "changed-key" }, { ...input, observedNote: "Ada 3 botol" }]) {
      expect(budi.completeStaffTask(changed)).toMatchObject({ status: "conflict", issues: [{ code: "TASK_ALREADY_COMPLETED" }] });
    }
    expect(store.state.tasks).toEqual([completed.data?.task]);
    expect(fx).toEqual(before);
    const restored = createPromoArtifactStore(store.serialize());
    const replay = createStaffOperationalTools(restored, fx, staff("staff-budi")).completeStaffTask(input);
    expect(replay).toMatchObject({ status: "ok", data: { idempotentReplay: true, task: { version: 2, completedBy: "staff-budi" } } });
  });

  it.each(["OPS", "HQ"] as const)("lets owner %s complete checks and reopen the item under a new task ID", role => {
    const store = createPromoArtifactStore();
    const fx = fixture();
    const ops = createStaffOperationalTools(store, fx, owner(role), { now });
    const otherFx = { ...fx, workspace: { ...fx.workspace, outletId: "outlet-lain" } };
    const other = createStaffOperationalTools(store, otherFx, owner(role, "outlet-lain"), { now });
    const task = { taskId: "outlet-check", title: "Cek stok susu oat", itemId: "oat" };
    const followup = { ...task, taskId: "followup-check", assigneeId: "staff-ani" };
    const complete = { taskId: task.taskId, idempotencyKey: "complete-outlet-check", observedNote: "Sudah dicek", expectedVersion: 1 };

    expect(ops.assignStaffTask(task).status).toBe("ok");
    expect(ops.assignStaffTask(task)).toMatchObject({ status: "ok", data: { idempotentReplay: true } });
    expect(ops.assignStaffTask({ ...task, assigneeId: "staff-ani" })).toMatchObject({ status: "conflict", issues: [{ code: "TASK_ID_CONFLICT" }] });
    expect(ops.assignStaffTask({ ...task, itemId: "unknown" })).toMatchObject({ status: "conflict", issues: [{ code: "TASK_ID_CONFLICT" }] });
    expect(other.assignStaffTask(task)).toMatchObject({ status: "ok", data: { idempotentReplay: false } });
    expect(ops.assignStaffTask(followup)).toMatchObject({ status: "conflict", issues: [{ code: "OPEN_ITEM_TASK_EXISTS" }] });
    expect(ops.completeStaffTask(complete)).toMatchObject({ status: "ok", data: { stockMutated: false, task: { version: 2, completedBy: "owner-1" } } });
    expect(ops.assignStaffTask(followup)).toMatchObject({ status: "ok", data: { task: { status: "OPEN", version: 1, assigneeId: "staff-ani" } } });
    expect(ops.completeStaffTask({ ...complete, taskId: followup.taskId })).toMatchObject({
      status: "ok", data: { stockMutated: false, task: { version: 2, completedBy: "owner-1" } },
    });
  });

  it("loads legacy tasks at version one and completes them at version two", () => {
    const legacyTask = { id: "legacy-check", workspaceId: WS, outletId: OUT, title: "Cek stok", assigneeId: "staff-ani", status: "OPEN", createdAt: now().toISOString() };
    const store = createPromoArtifactStore(JSON.stringify({ poDrafts: [], posters: [], evaluations: [], tasks: [legacyTask] }));
    const tools = createStaffOperationalTools(store, fixture(), staff(), { now });
    expect(tools.getMyTasks().data).toEqual([{ ...legacyTask, version: 1 }]);
    expect(tools.completeStaffTask({ taskId: legacyTask.id, expectedVersion: 1, observedNote: "Sudah dicek", idempotencyKey: "complete-legacy" }))
      .toMatchObject({ status: "ok", data: { task: { status: "DONE", version: 2, completedBy: "staff-ani" } } });
  });
});

describe("AT-05 procurement metadata and budget trade-offs", () => {
  it("carries oat perishability and excess warnings from engine rounding", () => {
    for (const [targetQty, excess, warning] of [[50, 0, false], [49, 300, true]] as const) {
      const result = prepareProcurementDraft(createPromoArtifactStore(), fixture(), owner("OPS"), poInput({ targetQty }), { now });
      expect(result.data?.draft?.items).toEqual([expect.objectContaining({ itemId: "oat", excess, isPerishable: true, perishableWarning: warning, costVariancePerUnitIdr: 0 })]);
    }
  });

  it("preserves retail quote variance of Rp44.000 versus master cost Rp45.000", () => {
    const fx = { synthetic: true, workspace: { ...presetTokoRitelKaryaLokal(0), outletId: OUT } };
    const result = prepareProcurementDraft(createPromoArtifactStore(), fx, { ...owner("OPS"), workspaceId: fx.workspace.id }, {
      sourceRef: { kind: "STOCK_EPISODE", episodeId: "retail-1" }, lines: [{ itemId: "kaos", requiredQty: 13 }], idempotencyKey: "retail-draft-1",
    }, { now });
    expect(result).toMatchObject({ status: "ok", data: { draft: { items: [{ itemId: "kaos", excess: 9, isPerishable: false, perishableWarning: false, costVariancePerUnitIdr: -1000 }] } } });
  });

  it("returns the largest affordable promo target and leaves policy and artifacts untouched", () => {
    const fx = fixture();
    fx.workspace.policy.spendingLimitIdr = 200000;
    const before = JSON.stringify(fx);
    const store = createPromoArtifactStore();
    const result = prepareProcurementDraft(store, fx, owner("OPS"), poInput(), { now });
    expect(result).toMatchObject({ status: "blocked", issues: [{ code: "SPENDING_LIMIT_EXCEEDED" }], data: { draft: null, idempotentReplay: false, tradeOffs: { spendingLimitIdr: 200000, requestedTotalIdr: 240000, maxAffordableTargetQty: 43, alternativeQuotesAvailable: true, unsourcedItemIds: [], ownerPolicyRequiredForLimitChange: true } } });
    expect(prepareProcurementDraft(createPromoArtifactStore(), fx, owner("OPS"), poInput({ targetQty: 43 })).status).toBe("ok");
    expect(prepareProcurementDraft(createPromoArtifactStore(), fx, owner("OPS"), poInput({ targetQty: 44 })).status).toBe("blocked");
    expect(store.state.poDrafts).toHaveLength(0);
    expect(JSON.stringify(fx)).toBe(before);
  });

  it("returns zero when even one bundle is unaffordable", () => {
    const fx = fixture();
    fx.workspace.items.find(i => i.id === "oat")!.stock = 0;
    fx.workspace.policy.spendingLimitIdr = 0;
    const result = prepareProcurementDraft(createPromoArtifactStore(), fx, owner("OPS"), poInput({ targetQty: 1 }));
    expect(result.data?.tradeOffs?.maxAffordableTargetQty).toBe(0);
  });

  it("reports unsourced items without offering an affordable target or invented quotes", () => {
    const fx = fixture();
    fx.workspace.quotes = [];
    fx.workspace.policy.spendingLimitIdr = null;
    const result = prepareProcurementDraft(createPromoArtifactStore(), fx, owner("OPS"), poInput());
    expect(result).toMatchObject({ status: "blocked", issues: [{ code: "UNSOURCED_ITEM" }], data: { tradeOffs: { maxAffordableTargetQty: null, alternativeQuotesAvailable: false, unsourcedItemIds: ["oat"] } } });
    fx.workspace.policy.spendingLimitIdr = 200000;
    expect(prepareProcurementDraft(createPromoArtifactStore(), fx, owner("OPS"), poInput()).data?.tradeOffs?.maxAffordableTargetQty).toBeNull();
  });

  it("keeps stock episode and forecast targets null when blocked by budget", () => {
    for (const sourceRef of [{ kind: "STOCK_EPISODE", episodeId: "episode-1" }, { kind: "FORECAST", forecastId: "forecast-1" }] as const) {
      const fx = fixture();
      fx.workspace.policy.spendingLimitIdr = 200000;
      expect(prepareProcurementDraft(createPromoArtifactStore(), fx, owner("OPS"), {
        sourceRef, lines: [{ itemId: "oat", requiredQty: 15000 }], idempotencyKey: "nonpromo-budget",
      }).data?.tradeOffs?.maxAffordableTargetQty).toBeNull();
    }
  });
});

describe("promo offer activity", () => {
  function offerFixture(isActive: boolean) {
    const fx = fixture();
    const offers = fx.workspace.offers.map(offer =>
      offer.id === "paket-wisuda" ? { ...offer, isActive } : offer);
    return { ...fx, workspace: { ...fx.workspace, offers } };
  }

  it.each(["freshness", "replay"] as const)("persists STALE via %s after the offer is deactivated", path => {
    const store = createPromoArtifactStore();
    const active = offerFixture(true);
    const inactive = offerFixture(false);
    const prepared = prepareProcurementDraft(store, active, owner("OPS"), poInput(), { now });
    expect(prepared).toMatchObject({ status: "ok", data: { draft: { status: "PENDING_OWNER_APPROVAL" } } });
    const draftId = prepared.data!.draft!.id;

    const check = (draftStore: typeof store, fx: typeof active) => path === "freshness"
      ? evaluatePoDraftFreshness(draftStore, fx, owner("OPS"), draftId, { now })
      : prepareProcurementDraft(draftStore, fx, owner("OPS"), poInput(), { now });
    expect(check(store, inactive)).toMatchObject({
      status: "stale", issues: [{ code: "SOURCE_DATA_CHANGED" }],
      data: { draft: { id: draftId, status: "STALE", poApproved: false } },
    });

    const restored = createPromoArtifactStore(store.serialize());
    expect(restored.state.poDrafts).toMatchObject([{ id: draftId, status: "STALE", poApproved: false }]);
    expect(check(restored, active)).toMatchObject({
      status: "stale", issues: [{ code: "DRAFT_STALE" }],
      data: { draft: { id: draftId, status: "STALE", poApproved: false } },
    });
  });

  it("blocks new PO drafts and posters while allowing historical evaluation of an inactive offer", () => {
    const store = createPromoArtifactStore();
    const inactive = offerFixture(false);
    const blocked = { status: "blocked", issues: [{ code: "OFFER_INACTIVE", message: "Menu atau paket sedang nonaktif." }] };
    expect(prepareProcurementDraft(store, inactive, owner("OPS"), poInput(), { now })).toEqual(blocked);
    expect(generatePromoPoster(store, inactive, owner("CREATIVE"), posterInput(), { now })).toEqual(blocked);
    expect(store.state.poDrafts).toEqual([]);
    expect(store.state.posters).toEqual([]);
    expect(evaluatePromoCampaign(store, inactive, owner("FINANCE"), evalInput(), { now })).toMatchObject({
      status: "ok", data: { evaluation: { actualUnitsSold: 40, actualCogsIdr: 500000 } },
    });
  });
});

describe("AT-08 PO draft freshness", () => {
  function seeded() {
    const store = createPromoArtifactStore();
    const fx = fixture();
    const draft = prepareProcurementDraft(store, fx, owner("OPS"), poInput(), { now }).data!.draft!;
    return { store, fx, draft };
  }

  it.each(["OPS", "HQ", "FINANCE"] as const)("allows owner %s to check fresh drafts and returns a clone", role => {
    const { store, fx, draft } = seeded();
    const result = evaluatePoDraftFreshness(store, fx, owner(role), draft.id, { now });
    expect(result).toMatchObject({ status: "ok", data: { draft: { status: "PENDING_OWNER_APPROVAL" }, expired: false, sourceChanged: false } });
    result.data!.draft.items[0].excess = 999;
    expect(store.state.poDrafts[0].items[0].excess).toBe(0);
  });

  it("expires at exactly 24 hours and persists STALE through serialization", () => {
    const { store, fx, draft } = seeded();
    expect(evaluatePoDraftFreshness(store, fx, owner("OPS"), draft.id, { now: () => new Date(Date.parse(draft.expiresAt) - 1) }).status).toBe("ok");
    const result = evaluatePoDraftFreshness(store, fx, owner("OPS"), draft.id, { now: () => new Date(draft.expiresAt) });
    expect(result).toMatchObject({ status: "stale", data: { draft: { status: "STALE" }, expired: true, sourceChanged: false }, issues: [{ code: "DRAFT_EXPIRED" }] });
    expect(createPromoArtifactStore(store.serialize()).state.poDrafts[0].status).toBe("STALE");
  });

  it.each(["stock", "cost", "policy"] as const)("marks a draft STALE after %s changes", change => {
    const { store, fx, draft } = seeded();
    const oat = fx.workspace.items.find(item => item.id === "oat")!;
    if (change === "stock") oat.stock = 123;
    if (change === "cost") oat.unitCostIdr = 123;
    if (change === "policy") fx.workspace.policy.spendingLimitIdr = 123;
    expect(evaluatePoDraftFreshness(store, fx, owner("HQ"), draft.id, { now })).toMatchObject({ status: "stale", data: { draft: { status: "STALE" }, expired: false, sourceChanged: true }, issues: [{ code: "SOURCE_DATA_CHANGED" }] });
    expect(store.state.poDrafts[0].status).toBe("STALE");
  });

  it("reports both expiry and source changes", () => {
    const { store, fx, draft } = seeded();
    fx.workspace.policy.marginThresholdPct = 40;
    expect(evaluatePoDraftFreshness(store, fx, owner("OPS"), draft.id, { now: () => new Date("2026-12-24T03:00:00Z") }).issues).toEqual([{ code: "DRAFT_EXPIRED" }, { code: "SOURCE_DATA_CHANGED" }]);
  });

  it("keeps a superseded draft stale without overwriting its status", () => {
    const { store, fx, draft } = seeded();
    prepareProcurementDraft(store, fx, owner("OPS"), poInput({ idempotencyKey: "revised-draft-2", targetQty: 49 }), { now });
    expect(evaluatePoDraftFreshness(store, fx, owner("FINANCE"), draft.id, { now })).toMatchObject({ status: "stale", data: { draft: { status: "SUPERSEDED" }, expired: false, sourceChanged: false }, issues: [{ code: "DRAFT_SUPERSEDED" }] });
  });

  it("rejects staff, creative and foreign scopes and hides foreign draft IDs", () => {
    const { store, fx, draft } = seeded();
    for (const scope of [staff(), { ...staff(), agentRole: "OPS" as const }, owner("CREATIVE"), owner("OPS", "other")]) {
      expect(evaluatePoDraftFreshness(store, fx, scope, draft.id, { now }).status).toBe("forbidden");
    }
    expect(evaluatePoDraftFreshness(store, fx, owner("OPS"), "missing", { now })).toMatchObject({ status: "not_found", issues: [{ code: "DRAFT_NOT_FOUND" }] });
    const otherFx = { ...fx, workspace: { ...fx.workspace, outletId: "other" } };
    expect(evaluatePoDraftFreshness(store, otherFx, owner("OPS", "other"), draft.id, { now }).status).toBe("not_found");
    expect(store.state.poDrafts[0].status).toBe("PENDING_OWNER_APPROVAL");
  });
});


describe("AT-08 replay and terminal stale regressions", () => {
  function seeded() {
    const store = createPromoArtifactStore();
    const fx = fixture();
    const draft = prepareProcurementDraft(store, fx, owner("OPS"), poInput(), { now }).data!.draft!;
    return { store, fx, draft };
  }

  it("keeps both draft paths fresh after an unrelated ingredient's stock changes", () => {
    const { store, fx, draft } = seeded();
    const matcha = fx.workspace.items.find(item => item.id === "matcha")!;
    expect(draft.sourceSnapshot?.composition).not.toContainEqual(expect.objectContaining({ itemId: matcha.id }));
    matcha.stock = 485;
    const restored = createPromoArtifactStore(store.serialize());
    expect(prepareProcurementDraft(restored, fx, owner("OPS"), poInput(), { now })).toMatchObject({
      status: "ok", data: { idempotentReplay: true, draft: { id: draft.id, status: "PENDING_OWNER_APPROVAL", poApproved: false } },
    });
    expect(evaluatePoDraftFreshness(restored, fx, owner("OPS"), draft.id, { now })).toMatchObject({
      status: "ok", data: { sourceChanged: false, draft: { id: draft.id, status: "PENDING_OWNER_APPROVAL", poApproved: false } },
    });
  });

  it("detects the removal of Paket Wisuda from the catalog on both draft paths", () => {
    const { store, fx, draft } = seeded();
    fx.workspace.offers = fx.workspace.offers.filter(offer => offer.id !== poInput().offerId);
    const stale = { status: "stale", data: { draft: { id: draft.id, status: "STALE", poApproved: false } }, issues: [{ code: "SOURCE_DATA_CHANGED" }] };
    expect(prepareProcurementDraft(createPromoArtifactStore(store.serialize()), fx, owner("OPS"), poInput(), { now })).toMatchObject(stale);
    expect(evaluatePoDraftFreshness(store, fx, owner("OPS"), draft.id, { now })).toMatchObject(stale);
  });

  it("keeps the workspace-hash fallback for legacy snapshots without a scoped source", () => {
    const { store, fx, draft } = seeded();
    const legacy = store.state.poDrafts[0];
    delete legacy.sourceSnapshot;
    legacy.sourceHash = parseScopedFixture(fx, { workspaceId: WS, outletId: OUT }).sourceHash;
    const restored = createPromoArtifactStore(store.serialize());
    expect(prepareProcurementDraft(restored, fx, owner("OPS"), poInput(), { now }).status).toBe("ok");
    expect(evaluatePoDraftFreshness(restored, fx, owner("OPS"), draft.id, { now }).status).toBe("ok");
    fx.workspace.items.find(item => item.id === "matcha")!.stock = 485;
    expect(evaluatePoDraftFreshness(restored, fx, owner("OPS"), draft.id, { now })).toMatchObject({
      status: "stale", issues: [{ code: "SOURCE_DATA_CHANGED" }],
    });
  });

  it.each([{ kind: "STOCK_EPISODE", episodeId: "ep-oat" }, { kind: "FORECAST", forecastId: "fc-oat" }] as const)(
    "rebuilds scoped sources for $kind drafts from their saved components", sourceRef => {
      const fx = fixture();
      const store = createPromoArtifactStore();
      const input = { sourceRef, lines: [{ itemId: "oat", requiredQty: 8000 }], idempotencyKey: "po-oat-lines" };
      const draft = prepareProcurementDraft(store, fx, owner("OPS"), input, { now }).data!.draft!;
      const restored = createPromoArtifactStore(store.serialize());
      fx.workspace.items.find(item => item.id === "matcha")!.stock = 485;
      expect(prepareProcurementDraft(restored, fx, owner("OPS"), input, { now })).toMatchObject({ status: "ok", data: { idempotentReplay: true } });
      expect(evaluatePoDraftFreshness(restored, fx, owner("OPS"), draft.id, { now }).status).toBe("ok");
      fx.workspace.items.find(item => item.id === "oat")!.stock = 4500;
      expect(evaluatePoDraftFreshness(restored, fx, owner("OPS"), draft.id, { now })).toMatchObject({
        status: "stale", issues: [{ code: "SOURCE_DATA_CHANGED" }],
      });
    },
  );

  it.each(["freshness", "replay"] as const)("keeps STALE terminal after source restoration via %s", route => {
    const { store, fx, draft } = seeded();
    const original = structuredClone(fx);
    fx.workspace.policy.spendingLimitIdr = 250000;
    const check = (source: unknown) => route === "freshness"
      ? evaluatePoDraftFreshness(store, source, owner("OPS"), draft.id, { now })
      : prepareProcurementDraft(store, source, owner("OPS"), poInput(), { now });
    expect(check(fx)).toMatchObject({ status: "stale", issues: [{ code: "SOURCE_DATA_CHANGED" }] });
    const restoredStore = createPromoArtifactStore(store.serialize());
    expect(restoredStore.state.poDrafts[0].status).toBe("STALE");
    expect(evaluatePoDraftFreshness(restoredStore, original, owner("OPS"), draft.id, { now })).toMatchObject({
      status: "stale", data: { expired: false, sourceChanged: false }, issues: [{ code: "DRAFT_STALE" }],
    });
    expect(prepareProcurementDraft(restoredStore, original, owner("OPS"), poInput(), { now })).toMatchObject({
      status: "stale", data: { idempotentReplay: true, draft: { status: "STALE" } }, issues: [{ code: "DRAFT_STALE" }],
    });
    expect(restoredStore.state.poDrafts).toHaveLength(1);
  });

  it("returns stale for a superseded idempotent replay, preserving its status", () => {
    const { store, fx, draft } = seeded();
    prepareProcurementDraft(store, fx, owner("OPS"), poInput({ idempotencyKey: "revision-replay-2", targetQty: 49 }), { now });
    expect(prepareProcurementDraft(store, fx, owner("OPS"), poInput(), { now })).toMatchObject({
      status: "stale", data: { idempotentReplay: true, draft: { id: draft.id, status: "SUPERSEDED" } }, issues: [{ code: "DRAFT_SUPERSEDED" }],
    });
    expect(store.state.poDrafts).toHaveLength(2);
  });

  describe.each(["freshness", "replay"] as const)("TTL via %s", route => {
    it.each([
      [-1, "ok", "PENDING_OWNER_APPROVAL", undefined],
      [0, "stale", "STALE", [{ code: "DRAFT_EXPIRED" }]],
      [1, "stale", "STALE", [{ code: "DRAFT_EXPIRED" }]],
    ] as const)("checks a fresh draft at expiresAt %+i ms", (offset, status, draftStatus, issues) => {
      const { store, fx, draft } = seeded();
      const opts = { now: () => new Date(Date.parse(draft.expiresAt) + offset) };
      const result = route === "freshness"
        ? evaluatePoDraftFreshness(store, fx, owner("OPS"), draft.id, opts)
        : prepareProcurementDraft(store, fx, owner("OPS"), poInput(), opts);
      expect(result).toMatchObject({ status, data: { draft: { id: draft.id, status: draftStatus, poApproved: false },
        ...(route === "freshness" ? { expired: offset >= 0, sourceChanged: false } : { idempotentReplay: true }) } });
      expect(result.issues).toEqual(issues);
      expect(createPromoArtifactStore(store.serialize()).state.poDrafts).toMatchObject([{ id: draft.id, status: draftStatus, poApproved: false }]);
    });
  });

  it("reports both source change and expiry on replay while preserving payload conflicts", () => {
    const { store, fx, draft } = seeded();
    fx.workspace.policy.marginThresholdPct = 40;
    const opts = { now: () => new Date(draft.expiresAt) };
    expect(prepareProcurementDraft(store, fx, owner("OPS"), poInput(), opts)).toMatchObject({
      status: "stale", issues: [{ code: "DRAFT_EXPIRED" }, { code: "SOURCE_DATA_CHANGED" }], data: { idempotentReplay: true },
    });
    expect(prepareProcurementDraft(store, fx, owner("OPS"), poInput({ targetQty: 49 }), opts)).toMatchObject({ status: "conflict", issues: [{ code: "IDEMPOTENCY_CONFLICT" }] });
  });

  it("finds the affordable quantity quickly even for a target of 100,000", () => {
    const fx = fixture();
    fx.workspace.policy.spendingLimitIdr = 200000;
    // Keep the oat shortage as the only purchasing constraint at this scale.
    for (const item of fx.workspace.items) if (item.id !== "oat") item.stock = 1_000_000_000;
    const start = performance.now();
    const result = prepareProcurementDraft(createPromoArtifactStore(), fx, owner("OPS"), poInput({ targetQty: 100_000 }), { now });
    expect(result).toMatchObject({ status: "blocked", data: { tradeOffs: { maxAffordableTargetQty: 43 } } });
    expect(performance.now() - start).toBeLessThan(500);
  });
});
