import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { presetKedaiKopiSenja } from "../workspace-model";
import { createMemoryStore, createTrustedScope } from "./memory";
import {
  crc32, createPromoArtifactStore, createStaffOperationalTools, evaluatePromoCampaign, generatePromoPoster, prepareProcurementDraft,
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
    expect(draft.sourceHash).toMatch(/^[a-f0-9]{64}$/);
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
    expect(mine.completeStaffTask({ taskId: "task-oat-1", observedNote: "Ada 3", idempotencyKey: "done-task-oat-1" }).status).toBe("ok");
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
    const input = { taskId: "task-oat-1", observedNote: "Sisa 4 botol", observedStockQty: 4000, idempotencyKey: "done-task-oat-1" };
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
});
