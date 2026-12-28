import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { z } from "zod";
import {
  buildSourceSnapshot, calculateOfferHpp, calculateStockAndPoDrafts, computeSourceDataHash, evaluateCampaign, evaluateMargin, formatPct, formatRupiah, hashSnapshot,
  type BaseUnit, type CampaignEvaluation, type CatalogOffer, type SourceSnapshot,
} from "../umkm-engine";
import type { Role } from "../workspace-model";
import { parseScopedFixture, type ScopedFixture } from "./context";
import { recordPromoOutcome } from "./learning";
import type { MemoryStore, ServiceEnvelope, ServiceIssue, TrustedScope, TypedRef } from "./memory";
import type { AgentRole } from "./models";

// Deterministic, role-scoped promo and staff tools (T-205 / T-211, AT-04/14/16/21).
// Every money figure comes from umkm-engine. No tool approves a PO, pays or mutates stock.

export type ToolScope = { workspaceId: string; outletId: string; actorRole: Role; agentRole: AgentRole; actorId?: string };
type Opts = { now?: () => Date };

const PO_DRAFT_TTL_MS = 24 * 3_600_000;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const idempotencyKey = z.string().min(8).max(128);
const isoDate = z.iso.date();

const hashJson = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const clone = <T>(value: T): T => structuredClone(value);
const fail = (status: ServiceEnvelope["status"], code: string, message?: string): ServiceEnvelope<never> =>
  ({ status, issues: [{ code, ...(message ? { message } : {}) }] });
const zodIssues = (error: z.ZodError): ServiceIssue[] =>
  error.issues.map(issue => ({ code: "INVALID_FIELD", field: issue.path.join("."), message: issue.message }));

/** Role gate plus tenant/outlet gate; returns the scoped fixture or a forbidden/invalid envelope. */
function authorize(scope: ToolScope, fixture: unknown, allowed: { owner: AgentRole[]; staff?: boolean }): { fx: ScopedFixture } | ServiceEnvelope<never> {
  const roleOk = scope?.actorRole === "OWNER" ? allowed.owner.includes(scope.agentRole)
    : scope?.actorRole === "STAFF" && !!allowed.staff && scope.agentRole === "STAFF" && !!scope.actorId?.trim();
  if (!roleOk || !scope.workspaceId?.trim() || !scope.outletId?.trim()) return fail("forbidden", "FORBIDDEN_AGENT");
  try {
    return { fx: parseScopedFixture(fixture, { workspaceId: scope.workspaceId, outletId: scope.outletId }) };
  } catch (error) {
    return error instanceof z.ZodError ? fail("invalid_input", "INVALID_FIXTURE") : fail("forbidden", "SCOPE_DENIED", (error as Error).message);
  }
}

const offerHpp = (fx: ScopedFixture, offerId: string) => {
  const offer = fx.workspace.offers.find(o => o.id === offerId);
  if (!offer) return { status: "not_found" as const };
  const hpp = calculateOfferHpp(offer, fx.workspace.items);
  return hpp.ok ? { status: "ok" as const, offer, hppIdr: hpp.hppIdr } : { status: "missing_data" as const, issues: hpp.issues };
};

// ---------------------------------------------------------------------------
// Artifact store (serializable; swap for DB persistence later)
// ---------------------------------------------------------------------------

export type PoDraftItem = {
  itemId: string; itemName: string; baseUnit: BaseUnit; shortage: number; supplierId: string; supplierName: string;
  excess: number; isPerishable: boolean; perishableWarning: boolean; costVariancePerUnitIdr: number;
  quoteId: string; packLabel: string; packs: number; buyQty: number; pricePerPackIdr: number; totalIdr: number;
};
export type PoDraftRecord = {
  id: string; workspaceId: string; outletId: string; version: number; sourceRef: z.infer<typeof sourceRefSchema>;
  status: "PENDING_OWNER_APPROVAL" | "SUPERSEDED" | "STALE"; poApproved: false; items: PoDraftItem[]; totalIdr: number;
  sourceHash: string; sourceSnapshot?: SourceSnapshot; createdBy: string; createdAt: string; expiresAt: string; idempotencyKey: string; payloadHash: string;
};
export type PosterRecord = {
  id: string; workspaceId: string; outletId: string; planId: string; planVersion: number; offerId: string; priceIdr: number;
  status: "ACTIVE" | "OUTDATED"; copy: { headline: string; priceLabel: string; offerName: string; promoPeriod: string };
  svg: string; pngBase64: string; mimeType: "image/png"; width: number; height: number;
  sourceRefs: TypedRef[]; createdAt: string; outdatedAt?: string;
};
export type CampaignEvaluationRecord = CampaignEvaluation & {
  id: string; workspaceId: string; outletId: string; planId: string; planVersion: number; offerId: string;
  sourceKind: "POS" | "MANUAL"; recommendation: string; payloadHash: string; createdAt: string;
};
export type StaffTask = {
  id: string; workspaceId: string; outletId: string; assigneeId?: string; title: string; itemId?: string;
  status: "OPEN" | "DONE"; version: number; createdAt: string; completedBy?: string; completedAt?: string; observedNote?: string;
  observedStockQty?: number; completionKey?: string; completionHash?: string;
};

type ArtifactState = { poDrafts: PoDraftRecord[]; posters: PosterRecord[]; evaluations: CampaignEvaluationRecord[]; tasks: StaffTask[] };
type ArtifactSnapshot = Omit<ArtifactState, "tasks"> & { tasks: (Omit<StaffTask, "version"> & { version?: number })[] };

// ponytail: in-memory JSON state, persisted via serialize(); move to Postgres rows when the DB layer lands.
/** `disabledTools`: tools the agents are not offered, because nothing persists what they would write into this store. */
export function createPromoArtifactStore(initialSnapshot?: string | ArtifactSnapshot, disabledTools: readonly string[] = []) {
  const raw = typeof initialSnapshot === "string" ? JSON.parse(initialSnapshot) as ArtifactSnapshot : initialSnapshot;
  const snapshot = raw ? clone(raw) : { poDrafts: [], posters: [], evaluations: [], tasks: [] };
  const state: ArtifactState = { ...snapshot, tasks: snapshot.tasks.map(task => ({ ...task, version: task.version ?? 1 })) };
  const inScope = (scope: { workspaceId: string; outletId: string }) => (r: { workspaceId: string; outletId: string }) =>
    r.workspaceId === scope.workspaceId && r.outletId === scope.outletId;
  return { state, disabledTools, inScope, serialize: () => JSON.stringify(state) };
}
export type PromoArtifactStore = ReturnType<typeof createPromoArtifactStore>;

// ---------------------------------------------------------------------------
// AT-04: procurement draft
// ---------------------------------------------------------------------------

const sourceRefSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("PROMO_PLAN"), planId: id, planVersion: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("STOCK_EPISODE"), episodeId: id }),
  z.strictObject({ kind: z.literal("FORECAST"), forecastId: id }),
]);
const qty = z.number().int().positive().safe();
const procurementInputSchema = z.union([
  z.strictObject({
    sourceRef: sourceRefSchema.refine(ref => ref.kind === "PROMO_PLAN"), offerId: id, priceIdr: qty, targetQty: qty, idempotencyKey,
  }),
  z.strictObject({
    sourceRef: sourceRefSchema.refine(ref => ref.kind !== "PROMO_PLAN"),
    /** Required quantity in each item's base unit (from the stock episode or forecast). */
    lines: z.array(z.strictObject({ itemId: id, requiredQty: z.number().positive().finite() })).min(1).max(20),
    idempotencyKey,
  }),
]);
export type ProcurementInput = z.input<typeof procurementInputSchema>;

const sourceKey = (ref: z.infer<typeof sourceRefSchema>) =>
  ref.kind === "PROMO_PLAN" ? `plan:${ref.planId}` : ref.kind === "STOCK_EPISODE" ? `episode:${ref.episodeId}` : `forecast:${ref.forecastId}`;

function isDraftSourceChanged(draft: PoDraftRecord, fx: ScopedFixture): boolean {
  if (!draft.sourceSnapshot) return fx.sourceHash !== draft.sourceHash;
  const { offerId, composition } = draft.sourceSnapshot;
  const { offers, items, quotes, policy } = fx.workspace;
  const offer: (typeof offers)[number] | undefined = draft.sourceRef.kind === "PROMO_PLAN"
    ? offers.find(offer => offer.id === offerId)
    : { id: offerId, name: offerId, isBundle: false, components: composition };
  return !offer || offer.isActive === false || computeSourceDataHash(offer, items, quotes, policy) !== draft.sourceHash;
}

export type ProcurementTradeOffs = {
  spendingLimitIdr: number | null;
  requestedTotalIdr: number;
  maxAffordableTargetQty: number | null;
  alternativeQuotesAvailable: boolean;
  unsourcedItemIds: string[];
  ownerPolicyRequiredForLimitChange: true;
};

export function prepareProcurementDraft(
  store: PromoArtifactStore, fixture: unknown, scope: ToolScope, input: ProcurementInput, opts: Opts = {},
): ServiceEnvelope<{ draft: PoDraftRecord | null; idempotentReplay: boolean; marginPct?: number; tradeOffs?: ProcurementTradeOffs }> {
  const auth = authorize(scope, fixture, { owner: ["OPS", "HQ"] });
  if (!("fx" in auth)) return auth;
  const parsed = procurementInputSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid_input", issues: zodIssues(parsed.error) };
  const p = parsed.data;
  const { workspace } = auth.fx;

  const payloadHash = hashJson(p);
  const replay = store.state.poDrafts.find(d => store.inScope(scope)(d) && d.idempotencyKey === p.idempotencyKey);
  if (replay) {
    if (replay.payloadHash !== payloadHash) return fail("conflict", "IDEMPOTENCY_CONFLICT", "Same idempotencyKey with a different payload.");
    if (replay.status === "SUPERSEDED") return {
      status: "stale", data: { draft: clone(replay), idempotentReplay: true }, issues: [{ code: "DRAFT_SUPERSEDED" }],
    };
    const nowMs = (opts.now ?? (() => new Date()))().getTime();
    const expired = nowMs >= Date.parse(replay.expiresAt);
    const sourceChanged = isDraftSourceChanged(replay, auth.fx);
    if (replay.status === "STALE" || expired || sourceChanged) {
      replay.status = "STALE";
      const issues: ServiceIssue[] = [];
      if (expired) issues.push({ code: "DRAFT_EXPIRED" });
      if (sourceChanged) issues.push({ code: "SOURCE_DATA_CHANGED" });
      if (!expired && !sourceChanged) issues.push({ code: "DRAFT_STALE" });
      return { status: "stale", data: { draft: clone(replay), idempotentReplay: true }, issues };
    }
    return { status: "ok", data: { draft: clone(replay), idempotentReplay: true } };
  }

  let offer: CatalogOffer;
  let targetQty = 1;
  let marginPct: number | undefined;
  if ("offerId" in p) {
    const cost = offerHpp(auth.fx, p.offerId);
    if (cost.status !== "ok") return cost.status === "not_found" ? fail("not_found", "OFFER_NOT_FOUND") : { status: "missing_data", issues: cost.issues.map(i => ({ code: i.reason, field: i.itemId })) };
    if (cost.offer.isActive === false) return fail("blocked", "OFFER_INACTIVE", "Menu atau paket sedang nonaktif.");
    const margin = evaluateMargin(p.priceIdr, cost.hppIdr, workspace.policy.marginThresholdPct);
    if (!margin.passes) return fail("blocked", "MARGIN_BELOW_POLICY", `Margin di bawah ${formatPct(workspace.policy.marginThresholdPct)}; harga minimum ${formatRupiah(margin.minPriceIdr)}.`);
    offer = cost.offer;
    targetQty = p.targetQty;
    marginPct = margin.marginPct;
  } else {
    const unknown = p.lines.find(line => !workspace.items.some(item => item.id === line.itemId));
    if (unknown) return fail("not_found", "ITEM_NOT_FOUND", unknown.itemId);
    offer = { id: sourceKey(p.sourceRef), name: sourceKey(p.sourceRef), isBundle: false, components: p.lines.map(l => ({ itemId: l.itemId, qty: l.requiredQty })) };
  }

  const plan = calculateStockAndPoDrafts({ offer, items: workspace.items, quotes: workspace.quotes, targetQty, policy: workspace.policy });
  if (plan.missingStock.length) return { status: "missing_data", issues: plan.missingStock.map(m => ({ code: "MISSING_STOCK", field: m.itemId })) };
  const blocked = plan.drafts.filter(d => d.status === "BLOCKED");
  if (blocked.length) {
    const unsourcedItemIds = blocked.flatMap(d => d.unsourced.map(u => u.itemId));
    let maxAffordableTargetQty: number | null = null;
    if (p.sourceRef.kind === "PROMO_PLAN" && workspace.policy.spendingLimitIdr !== null && !unsourcedItemIds.length) {
      maxAffordableTargetQty = 0;
      let low = 1;
      let high = targetQty - 1;
      while (low <= high) {
        const candidate = low + Math.floor((high - low) / 2);
        const subPlan = calculateStockAndPoDrafts({ offer, items: workspace.items, quotes: workspace.quotes, targetQty: candidate, policy: workspace.policy });
        if (subPlan.totalIdr <= workspace.policy.spendingLimitIdr && !subPlan.drafts.some(d => d.status === "BLOCKED")) {
          maxAffordableTargetQty = candidate;
          low = candidate + 1;
        } else {
          high = candidate - 1;
        }
      }
    }
    return {
      status: "blocked",
      issues: blocked.flatMap(d => d.blockReasons).map(message => ({ code: plan.overLimit ? "SPENDING_LIMIT_EXCEEDED" : "UNSOURCED_ITEM", message })),
      data: { draft: null, idempotentReplay: false, marginPct, tradeOffs: {
        spendingLimitIdr: workspace.policy.spendingLimitIdr, requestedTotalIdr: plan.totalIdr, maxAffordableTargetQty,
        alternativeQuotesAvailable: plan.drafts.some(d => d.items.some(i => i.alternatives.length > 0)),
        unsourcedItemIds, ownerPolicyRequiredForLimitChange: true,
      } },
    };
  }
  if (plan.drafts.length === 0) return { status: "ok", data: { draft: null, idempotentReplay: false, marginPct }, issues: [{ code: "NO_SHORTAGE" }] };

  const now = (opts.now ?? (() => new Date()))();
  const chain = store.state.poDrafts.filter(d => store.inScope(scope)(d) && sourceKey(d.sourceRef) === sourceKey(p.sourceRef));
  const version = chain.length + 1;
  const sourceSnapshot = buildSourceSnapshot(offer, workspace.items, workspace.quotes, workspace.policy);
  const draft: PoDraftRecord = {
    id: `po_${hashJson([scope.workspaceId, scope.outletId, sourceKey(p.sourceRef), version]).slice(0, 20)}`,
    workspaceId: scope.workspaceId, outletId: scope.outletId, version, sourceRef: p.sourceRef,
    status: "PENDING_OWNER_APPROVAL", poApproved: false,
    items: plan.drafts.flatMap(d => d.items.map(i => ({
      itemId: i.itemId, itemName: i.itemName, baseUnit: i.baseUnit, shortage: i.shortage, supplierId: i.supplierId, supplierName: i.supplierName,
      excess: i.excess, isPerishable: i.isPerishable, perishableWarning: i.excess > 0 && i.isPerishable,
      costVariancePerUnitIdr: i.costVariancePerUnitIdr,
      quoteId: i.quoteId, packLabel: i.packLabel, packs: i.packs, buyQty: i.buyQty, pricePerPackIdr: i.pricePerPackIdr, totalIdr: i.totalIdr,
    }))),
    totalIdr: plan.totalIdr, sourceHash: hashSnapshot(sourceSnapshot), sourceSnapshot, createdBy: scope.actorId ?? scope.agentRole,
    createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + PO_DRAFT_TTL_MS).toISOString(),
    idempotencyKey: p.idempotencyKey, payloadHash,
  };
  for (const prior of chain) if (prior.status === "PENDING_OWNER_APPROVAL") prior.status = "SUPERSEDED";
  store.state.poDrafts.push(draft);
  return { status: "ok", data: { draft: clone(draft), idempotentReplay: false, marginPct } };
}

/** Checks an owner-visible draft against its TTL and the current committed fixture. */
export function evaluatePoDraftFreshness(
  store: PromoArtifactStore, fixture: unknown, scope: ToolScope, draftId: string, opts: Opts = {},
): ServiceEnvelope<{ draft: PoDraftRecord; expired: boolean; sourceChanged: boolean }> {
  const auth = authorize(scope, fixture, { owner: ["OPS", "HQ", "FINANCE"] });
  if (!("fx" in auth)) return auth;
  const draft = store.state.poDrafts.find(d => store.inScope(scope)(d) && d.id === draftId);
  if (!draft) return fail("not_found", "DRAFT_NOT_FOUND");
  if (draft.status === "SUPERSEDED") return {
    status: "stale", data: { draft: clone(draft), expired: false, sourceChanged: false }, issues: [{ code: "DRAFT_SUPERSEDED" }],
  };
  const nowMs = (opts.now ?? (() => new Date()))().getTime();
  const expired = nowMs >= Date.parse(draft.expiresAt);
  const sourceChanged = isDraftSourceChanged(draft, auth.fx);
  if (draft.status === "STALE" || expired || sourceChanged) {
    draft.status = "STALE";
    const issues: ServiceIssue[] = [];
    if (expired) issues.push({ code: "DRAFT_EXPIRED" });
    if (sourceChanged) issues.push({ code: "SOURCE_DATA_CHANGED" });
    if (!expired && !sourceChanged) issues.push({ code: "DRAFT_STALE" });
    return { status: "stale", data: { draft: clone(draft), expired, sourceChanged }, issues };
  }
  return { status: "ok", data: { draft: clone(draft), expired: false, sourceChanged: false } };
}

// ---------------------------------------------------------------------------
// AT-14: promo poster
// ---------------------------------------------------------------------------

const posterInputSchema = z.strictObject({
  offerId: id, planId: id, planVersion: z.number().int().positive(), priceIdr: qty,
  promoPeriod: z.strictObject({ start: isoDate, end: isoDate }).refine(p => p.start <= p.end, "start must be <= end"),
});
export type PosterInput = z.input<typeof posterInputSchema>;

const escapeXml = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

function renderPosterSvg(copy: PosterRecord["copy"], outletName: string, version: number) {
  const t = (y: number, size: number, weight: number, text: string) =>
    `<text x="540" y="${y}" text-anchor="middle" font-family="sans-serif" font-size="${size}" font-weight="${weight}" fill="#1f1a17">${escapeXml(text)}</text>`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350" data-version="${version}">`,
    `<rect width="1080" height="1350" fill="#f6efe6"/>`,
    t(300, 72, 700, copy.headline), t(620, 160, 800, copy.priceLabel), t(820, 48, 500, copy.offerName),
    t(1100, 36, 400, copy.promoPeriod), t(1220, 32, 400, outletName),
    `</svg>`,
  ].join("");
}

// Minimal PNG encoder: RGB 8-bit, no ancillary chunks, so nothing beyond the pixels is embedded.
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
export const crc32 = (buf: Uint8Array) => {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function pngChunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
function encodePng(width: number, height: number, rgb: Uint8Array) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height); // each row starts with filter byte 0
  for (let y = 0; y < height; y++) raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor RGB
  return Buffer.concat([PNG_SIGNATURE, pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
}

// 5x7 bitmap font: one base-32 digit per row, its 5 bits are the pixels left to right.
const GLYPHS: Record<string, string> = {
  "0": "ehjlphe", "1": "4c4444e", "2": "eh1248v", "3": "v2421he", "4": "26aiv22", "5": "vgu11he", "6": "68guhhe", "7": "v124888",
  "8": "ehhehhe", "9": "ehhf12c", A: "ehhvhhh", B: "uhhuhhu", C: "ehggghe", D: "sihhhis", E: "vgguggv", F: "vgguggg", G: "ehgnhhf",
  H: "hhhvhhh", I: "e44444e", J: "72222ic", K: "hikokih", L: "ggggggv", M: "hrllhhh", N: "hhpljhh", O: "ehhhhhe", P: "uhhuggg",
  Q: "ehhhlid", R: "uhhukih", S: "fgge11u", T: "v444444", U: "hhhhhhe", V: "hhhhha4", W: "hhhllla", X: "hha4ahh", Y: "hhha444",
  Z: "v1248gv", ".": "00000cc", "-": "000v000", "/": "01248g0", ":": "0cc0cc0", " ": "0000000",
};
const POSTER_W = 360;
const POSTER_H = 450;
type Rgb = readonly [number, number, number];
const CREAM: Rgb = [246, 239, 230];
const INK: Rgb = [31, 26, 23];
const ACCENT: Rgb = [176, 82, 46];

function renderPosterPng(copy: PosterRecord["copy"], outletName: string) {
  const px = new Uint8Array(POSTER_W * POSTER_H * 3);
  const rect = (x0: number, y0: number, w: number, h: number, color: Rgb) => {
    for (let y = Math.max(0, y0); y < Math.min(POSTER_H, y0 + h); y++) {
      for (let x = Math.max(0, x0); x < Math.min(POSTER_W, x0 + w); x++) px.set(color, (y * POSTER_W + x) * 3);
    }
  };
  /** Centered line; shrinks from maxScale to fit and truncates only at scale 1. */
  const text = (raw: string, y: number, maxScale: number, color: Rgb) => {
    const usable = POSTER_W - 32;
    const width = (len: number, s: number) => len * 6 * s - s;
    let line = raw.toUpperCase();
    let scale = maxScale;
    while (scale > 1 && width(line.length, scale) > usable) scale--;
    if (width(line.length, 1) > usable) line = line.slice(0, Math.floor((usable + 1) / 6));
    let x = Math.round((POSTER_W - width(line.length, scale)) / 2);
    for (const ch of line) {
      const rows = GLYPHS[ch] ?? GLYPHS[" "];
      for (let row = 0; row < 7; row++) {
        const bits = parseInt(rows[row], 32);
        for (let col = 0; col < 5; col++) if (bits & (16 >> col)) rect(x + col * scale, y + row * scale, scale, scale, color);
      }
      x += 6 * scale;
    }
  };
  rect(0, 0, POSTER_W, POSTER_H, CREAM);
  rect(0, 0, POSTER_W, 90, INK);
  text("PROMO", 24, 6, CREAM);
  text(copy.offerName, 130, 4, INK);
  text(copy.priceLabel, 200, 8, ACCENT);
  text(copy.promoPeriod, 310, 2, INK);
  rect(0, 390, POSTER_W, 60, ACCENT);
  text(outletName, 410, 3, CREAM);
  return { pngBase64: encodePng(POSTER_W, POSTER_H, px).toString("base64"), mimeType: "image/png" as const, width: POSTER_W, height: POSTER_H };
}

export function generatePromoPoster(
  store: PromoArtifactStore, fixture: unknown, scope: ToolScope, input: PosterInput, opts: Opts = {},
): ServiceEnvelope<{ poster: PosterRecord; outdatedPosterIds: string[]; idempotentReplay: boolean }> {
  const auth = authorize(scope, fixture, { owner: ["CREATIVE", "HQ"] });
  if (!("fx" in auth)) return auth;
  const parsed = posterInputSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid_input", issues: zodIssues(parsed.error) };
  const p = parsed.data;
  const { workspace, sourceHash } = auth.fx;

  const cost = offerHpp(auth.fx, p.offerId);
  if (cost.status === "not_found") return fail("not_found", "OFFER_NOT_FOUND");
  if (cost.status === "missing_data") return fail("missing_data", "MISSING_COST");
  if (cost.offer.isActive === false) return fail("blocked", "OFFER_INACTIVE", "Menu atau paket sedang nonaktif.");
  if (!evaluateMargin(p.priceIdr, cost.hppIdr, workspace.policy.marginThresholdPct).passes) {
    return fail("blocked", "MARGIN_BELOW_POLICY", "Harga promo tidak lolos kebijakan margin outlet.");
  }

  const posterId = `poster_${hashJson([scope.workspaceId, scope.outletId, p.planId, p.planVersion, p.offerId, p.priceIdr, p.promoPeriod]).slice(0, 20)}`;
  const existing = store.state.posters.find(x => x.id === posterId);
  if (existing) {
    return existing.status === "ACTIVE"
      ? { status: "ok", data: { poster: clone(existing), outdatedPosterIds: [], idempotentReplay: true } }
      : fail("stale", "POSTER_OUTDATED", "This plan version/price was superseded.");
  }
  if (store.state.posters.some(x => store.inScope(scope)(x) && x.planId === p.planId && x.status === "ACTIVE" && x.planVersion > p.planVersion)) {
    return fail("stale", "PLAN_VERSION_STALE", "A newer plan version already has an active poster.");
  }

  const copy = {
    headline: `Promo ${cost.offer.name}`,
    priceLabel: formatRupiah(p.priceIdr),
    offerName: cost.offer.name,
    promoPeriod: p.promoPeriod.start === p.promoPeriod.end ? p.promoPeriod.start : `${p.promoPeriod.start} s.d. ${p.promoPeriod.end}`,
  };
  const now = (opts.now ?? (() => new Date()))().toISOString();
  const poster: PosterRecord = {
    id: posterId, workspaceId: scope.workspaceId, outletId: scope.outletId, planId: p.planId, planVersion: p.planVersion,
    offerId: p.offerId, priceIdr: p.priceIdr, status: "ACTIVE", copy, svg: renderPosterSvg(copy, workspace.outletName, p.planVersion),
    ...renderPosterPng(copy, workspace.outletName),
    sourceRefs: [
      { entityType: "promo_plan", id: p.planId, version: p.planVersion, sourceKind: "synthetic", sourceHash },
      { entityType: "offer", id: p.offerId, sourceKind: "synthetic", sourceHash },
    ],
    createdAt: now,
  };
  // AT-14: a new plan version or price outdates every prior ACTIVE poster of the same plan in one step.
  const outdated = store.state.posters.filter(x => store.inScope(scope)(x) && x.planId === p.planId && x.status === "ACTIVE");
  for (const prior of outdated) Object.assign(prior, { status: "OUTDATED", outdatedAt: now });
  store.state.posters.push(poster);
  return { status: "ok", data: { poster: clone(poster), outdatedPosterIds: outdated.map(x => x.id), idempotentReplay: false }, sourceRefs: clone(poster.sourceRefs) };
}

// ---------------------------------------------------------------------------
// AT-16: campaign evaluation
// ---------------------------------------------------------------------------

const evaluationInputSchema = z.strictObject({
  offerId: id, planId: id, planVersion: z.number().int().positive(), priceIdr: qty, targetQty: qty,
  actualUnits: z.number().int().nonnegative().safe(), sourceKind: z.enum(["POS", "MANUAL"]), asOf: z.iso.datetime(),
});
export type EvaluationInput = z.input<typeof evaluationInputSchema>;

function recommend(e: CampaignEvaluation, thresholdPct: number) {
  const pct = formatPct(e.achievementPct, 0);
  if (e.actualUnitsSold >= e.targetQty) return `Target tercapai (${pct}). Pertimbangkan target lebih tinggi pada siklus berikutnya dengan harga yang sama.`;
  return `Pencapaian ${pct} (${e.unitVariance} paket dari target). Siklus berikutnya: turunkan target ke ±${e.actualUnitsSold} paket agar stok tidak berlebih, tetap jaga margin minimal ${formatPct(thresholdPct, 0)}.`;
}

export function evaluatePromoCampaign(
  store: PromoArtifactStore, fixture: unknown, scope: ToolScope, input: EvaluationInput,
  opts: Opts & { memoryStore?: MemoryStore; trustedScope?: TrustedScope } = {},
): ServiceEnvelope<{ evaluation: CampaignEvaluationRecord; idempotentReplay: boolean; memoryStatus?: ServiceEnvelope["status"] }> {
  const auth = authorize(scope, fixture, { owner: ["FINANCE", "HQ"] });
  if (!("fx" in auth)) return auth;
  const parsed = evaluationInputSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid_input", issues: zodIssues(parsed.error) };
  const p = parsed.data;

  const cost = offerHpp(auth.fx, p.offerId);
  if (cost.status === "not_found") return fail("not_found", "OFFER_NOT_FOUND");
  if (cost.status === "missing_data") return fail("missing_data", "MISSING_COST");

  if (opts.trustedScope && (opts.trustedScope.workspaceId !== scope.workspaceId || opts.trustedScope.outletId !== scope.outletId)) {
    return fail("forbidden", "SCOPE_DENIED", "Trusted scope differs from the tool scope.");
  }
  // asOf is observation time, not identity: a retry with a later timestamp replays the same evaluation.
  const payloadHash = hashJson({ ...p, asOf: undefined, hppIdr: cost.hppIdr });
  const evalId = `eval_${hashJson([scope.workspaceId, scope.outletId, p.planId, p.planVersion, p.sourceKind]).slice(0, 20)}`;
  const existing = store.state.evaluations.find(e => e.id === evalId);
  if (existing) {
    return existing.payloadHash === payloadHash
      ? { status: "ok", data: { evaluation: clone(existing), idempotentReplay: true } }
      : fail("conflict", "IDEMPOTENCY_CONFLICT", "Different evaluation for the same plan version and source.");
  }

  const evaluation = evaluateCampaign(p.targetQty, p.actualUnits, p.priceIdr, cost.hppIdr);
  const record: CampaignEvaluationRecord = {
    ...evaluation, id: evalId, workspaceId: scope.workspaceId, outletId: scope.outletId, planId: p.planId, planVersion: p.planVersion,
    offerId: p.offerId, sourceKind: p.sourceKind, recommendation: recommend(evaluation, auth.fx.workspace.policy.marginThresholdPct),
    payloadHash, createdAt: (opts.now ?? (() => new Date()))().toISOString(),
  };
  store.state.evaluations.push(record);

  let memoryStatus: ServiceEnvelope["status"] | undefined;
  if (opts.memoryStore && opts.trustedScope) {
    const sourceKind = auth.fx.synthetic ? "synthetic" as const : "actual" as const;
    memoryStatus = recordPromoOutcome(opts.memoryStore, opts.trustedScope, {
      offerId: p.offerId, planId: p.planId, planVersion: p.planVersion, targetQty: p.targetQty, actualUnitsSold: p.actualUnits,
      priceIdr: p.priceIdr, hppIdr: cost.hppIdr, asOf: p.asOf, sourceKind,
      sourceRefs: [{ entityType: "plan", id: p.planId, version: p.planVersion, sourceKind }],
      recommendationSummary: record.recommendation,
    }, () => fixture).status;
  }
  return { status: "ok", data: { evaluation: clone(record), idempotentReplay: false, ...(memoryStatus ? { memoryStatus } : {}) } };
}

// ---------------------------------------------------------------------------
// AT-21: staff operational tools
// ---------------------------------------------------------------------------

const taskInputSchema = z.strictObject({ taskId: id, assigneeId: id.optional(), title: z.string().min(1).max(200), itemId: id.optional() });
const completeInputSchema = z.strictObject({
  taskId: id, observedNote: z.string().trim().min(1).max(1000), observedStockQty: z.number().nonnegative().finite().optional(), idempotencyKey,
  expectedVersion: z.number().int().positive().safe(),
});

export type ActivePromotion = { offerId: string; offerName: string; priceIdr: number; headline: string; promoPeriod: string; posterStatus: "ACTIVE" };

const WIB_OFFSET_MS = 7 * 3_600_000;
const PERIOD = /^(\d{4}-\d{2}-\d{2})(?:\s*(?:\.\.|to|s\.d\.)\s*(\d{4}-\d{2}-\d{2}))?$/;
/** False only when the period parses as an ISO date range that excludes today (WIB). */
const inPromoWindow = (period: string, at: Date) => {
  const match = PERIOD.exec(period.trim());
  if (!match) return true;
  const today = new Date(at.getTime() + WIB_OFFSET_MS).toISOString().slice(0, 10);
  return match[1] <= today && today <= (match[2] ?? match[1]);
};

export function createStaffOperationalTools(store: PromoArtifactStore, fixture: unknown, scope: ToolScope, opts: Opts = {}) {
  const auth = authorize(scope, fixture, { owner: ["OPS", "HQ"], staff: true });
  const denied = "fx" in auth ? null : auth;
  const clock = opts.now ?? (() => new Date());
  const now = () => clock().toISOString();
  const visibleTask = (t: StaffTask) => store.inScope(scope)(t) && (scope.actorRole === "OWNER" || !t.assigneeId || t.assigneeId === scope.actorId);

  return {
    getActivePromotions(): ServiceEnvelope<ActivePromotion[]> {
      if (denied) return denied;
      const at = clock();
      const data = store.state.posters.filter(p => store.inScope(scope)(p) && p.status === "ACTIVE" && inPromoWindow(p.copy.promoPeriod, at)).map(p => ({
        offerId: p.offerId, offerName: p.copy.offerName, priceIdr: p.priceIdr, headline: p.copy.headline,
        promoPeriod: p.copy.promoPeriod, posterStatus: "ACTIVE" as const,
      }));
      return { status: "ok", data };
    },

    getMyTasks(): ServiceEnvelope<StaffTask[]> {
      if (denied) return denied;
      return { status: "ok", data: store.state.tasks.filter(visibleTask).map(t => clone(t)) };
    },

    /** An owner queues a check in this outlet or assigns it to a staff member. */
    assignStaffTask(input: z.input<typeof taskInputSchema>): ServiceEnvelope<{ task: StaffTask; idempotentReplay: boolean }> {
      if (denied) return denied;
      if (scope.actorRole !== "OWNER") return fail("forbidden", "FORBIDDEN_AGENT");
      const parsed = taskInputSchema.safeParse(input);
      if (!parsed.success) return { status: "invalid_input", issues: zodIssues(parsed.error) };
      const p = parsed.data;
      // Task ids are unique per (workspace, outlet); another tenant's id is invisible here.
      const existing = store.state.tasks.find(t => store.inScope(scope)(t) && t.id === p.taskId);
      if (existing) {
        const same = (existing.assigneeId ?? undefined) === p.assigneeId && existing.title === p.title && existing.itemId === p.itemId;
        return same ? { status: "ok", data: { task: clone(existing), idempotentReplay: true } } : fail("conflict", "TASK_ID_CONFLICT");
      }
      if (p.itemId && !(auth as { fx: ScopedFixture }).fx.workspace.items.some(i => i.id === p.itemId)) return fail("not_found", "ITEM_NOT_FOUND");
      if (p.itemId && store.state.tasks.some(t => store.inScope(scope)(t) && t.status === "OPEN" && t.itemId === p.itemId)) {
        return fail("conflict", "OPEN_ITEM_TASK_EXISTS");
      }
      const task: StaffTask = { id: p.taskId, workspaceId: scope.workspaceId, outletId: scope.outletId, title: p.title,
        ...(p.assigneeId ? { assigneeId: p.assigneeId } : {}), ...(p.itemId ? { itemId: p.itemId } : {}),
        status: "OPEN", version: 1, createdAt: now() };
      store.state.tasks.push(task);
      return { status: "ok", data: { task: clone(task), idempotentReplay: false } };
    },

    /** Records the observation only; stock changes need a separate authorized stock transaction. */
    completeStaffTask(input: z.input<typeof completeInputSchema>): ServiceEnvelope<{ task: StaffTask; idempotentReplay: boolean; stockMutated: false }> {
      if (denied) return denied;
      const parsed = completeInputSchema.safeParse(input);
      if (!parsed.success) return { status: "invalid_input", issues: zodIssues(parsed.error) };
      const p = parsed.data;
      const actorIdentifier = scope.actorId ?? scope.agentRole;
      const task = store.state.tasks.find(t => store.inScope(scope)(t) && t.id === p.taskId);
      // Other outlets' and other staff members' tasks are indistinguishable from missing ones.
      if (!task || !visibleTask(task)) return fail("not_found", "TASK_NOT_FOUND");
      if (task.assigneeId && scope.actorRole !== "OWNER" && task.assigneeId !== scope.actorId) return fail("forbidden", "NOT_TASK_ASSIGNEE");
      const completionHash = hashJson(p);
      const currentVersion = task.version ?? 1;
      if (task.status === "DONE") {
        return task.completionKey === p.idempotencyKey && task.completionHash === completionHash && task.completedBy === actorIdentifier
          ? { status: "ok", data: { task: clone(task), idempotentReplay: true, stockMutated: false } }
          : fail("conflict", "TASK_ALREADY_COMPLETED");
      }
      if (p.expectedVersion !== currentVersion) return fail("conflict", "VERSION_CONFLICT");
      Object.assign(task, {
        status: "DONE", version: currentVersion + 1, completedBy: actorIdentifier, completedAt: now(), observedNote: p.observedNote,
        ...(p.observedStockQty !== undefined ? { observedStockQty: p.observedStockQty } : {}),
        completionKey: p.idempotencyKey, completionHash,
      });
      return { status: "ok", data: { task: clone(task), idempotentReplay: false, stockMutated: false } };
    },
  };
}
