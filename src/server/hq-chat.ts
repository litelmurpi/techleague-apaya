import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { outlets, promoArtifacts, promoPlans } from "@/db/schema";
import type { Database, Executor } from "@/db/types";
import { evaluateMargin, formatRupiah } from "@/lib/umkm-engine";
import {
  createCustomWorkspace,
  priceChoiceText,
  runHq,
  runPlanFromChat,
  type BusinessType,
  type Card,
  type ChatMessage,
  type OpenPlan,
  type PlanStatus,
  type PromoPlan,
  type Route,
  type Workspace,
} from "@/lib/workspace-model";
import { writeAudit } from "./audit";
import { ApiError, forbidden } from "./errors";
import { findReplay, saveReplay } from "./idempotency";
import { loadOutletData, type OutletData } from "./outlet-data";
import { createPlan, supersedePlans, validatePlanInput } from "./plans";
import type { ActorScope } from "./session";
import { hashRequest, isUuid, requireIdempotencyKey } from "./validate";

const ROUTES: Route[] = ["HQ", "FINANCE", "OPS", "CREATIVE"];
/** What the rule-based HQ refuses or stops on is evidence too (AT-13), so it reaches the server audit log. */
const AUDITED = ["GUARDRAIL_BLOCKED", "PLAN_MARGIN_FAILED", "PLAN_AWAITING_INPUT"];

export type HqChatReply = {
  /** The owner's turn, then the agent's reply. Approval cards carry the ids of the stored drafts. */
  messages: ChatMessage[];
  /** The plan this message stored, or null when it only read data, asked, or was refused. */
  plan: PromoPlan | null;
};

type Replaces = Pick<OpenPlan, "planId" | "version">;
type Turn = { route: Route; message: string } | { offerId: string; targetQty: number; priceIdr: number; budgetIdr: number | null; replaces: Replaces | null };

const invalid = (field: string, message: string) => new ApiError(400, "INVALID_INPUT", message, { fieldErrors: { [field]: message } });

function parseTurn(input: { route?: unknown; message?: unknown; action?: unknown }): Turn {
  if (input.action !== undefined) {
    const a = (typeof input.action === "object" ? input.action : null) as Record<string, unknown> | null;
    if (a?.type !== "SELECT_PRICE") throw invalid("action", "Aksi tidak dikenal.");
    if (typeof a.offerId !== "string" || !isUuid(a.offerId)) throw invalid("offerId", "Paket tidak valid.");
    const targetQty = a.targetQty as number;
    const priceIdr = a.priceIdr as number;
    validatePlanInput({ targetQty, priceIdr });
    const budgetIdr = (a.budgetIdr ?? null) as number | null;
    if (budgetIdr !== null && !(Number.isSafeInteger(budgetIdr) && budgetIdr > 0)) throw invalid("budgetIdr", "Batas belanja harus Rupiah bulat lebih dari Rp0.");
    const r = (a.replaces ?? null) as Record<string, unknown> | null;
    if (r !== null && !(typeof r.planId === "string" && isUuid(r.planId) && Number.isSafeInteger(r.version))) throw invalid("replaces", "Rencana yang digantikan tidak valid.");
    return { offerId: a.offerId, targetQty, priceIdr, budgetIdr, replaces: r && { planId: r.planId as string, version: r.version as number } };
  }
  const route = input.route ?? "HQ";
  if (!ROUTES.includes(route as Route)) throw invalid("route", "Rute agen tidak dikenal.");
  const message = typeof input.message === "string" ? input.message.trim() : "";
  if (!message || message.length > 500) throw invalid("message", "Pesan harus 1 sampai 500 karakter.");
  return { route: route as Route, message };
}

const PLAN_STATUS: Record<string, PlanStatus> = {
  READY: "READY",
  EXECUTED: "EXECUTED",
  COMPLETED: "EXECUTED",
  STALE: "STALE",
  REJECTED: "REJECTED",
  SUPERSEDED: "SUPERSEDED",
};

/** The committed outlet data in the shape the rule-based HQ reads. */
async function loadWorkspace(ex: Executor, actor: ActorScope, data: OutletData, now: Date): Promise<Workspace> {
  const [outlet] = await ex.select({ businessType: outlets.businessType }).from(outlets).where(eq(outlets.id, actor.outletId));
  const rows = await ex.select().from(promoPlans).where(eq(promoPlans.outletId, actor.outletId)).orderBy(asc(promoPlans.createdAt));
  const plans = rows.flatMap((p): PromoPlan[] =>
    p.offerId
      ? [
          {
            id: p.id,
            version: p.version,
            offerId: p.offerId,
            offerName: data.offers.find((o) => o.id === p.offerId)?.name ?? p.title,
            targetQty: p.targetQty,
            priceIdr: p.proposedPriceIdr,
            hppIdr: p.hppIdr,
            hppLines: [],
            margin: evaluateMargin(p.proposedPriceIdr, p.hppIdr, data.policy.marginThresholdPct),
            stock: null,
            budgetIdr: p.budgetIdr,
            status: PLAN_STATUS[p.status] ?? "AWAITING_APPROVAL",
            draftIds: [],
            posterId: null,
            createdAt: p.createdAt.getTime(),
          },
        ]
      : []
  );
  const base = createCustomWorkspace({ name: data.outletName, businessType: outlet.businessType as BusinessType, ...data.policy }, actor.outletId, now.getTime());
  return { ...base, outletName: data.outletName, items: data.items, offers: data.offers, quotes: data.quotes, policy: data.policy, plans, audit: [] };
}

/** The newest plan of this menu that the owner can still decide on. */
function openPlanOf(ws: Workspace, offerId: string): OpenPlan | null {
  const p = ws.plans.filter((x) => x.offerId === offerId && !["EXECUTED", "SUPERSEDED", "REJECTED"].includes(x.status)).at(-1);
  return p ? { planId: p.id, version: p.version, targetQty: p.targetQty, priceIdr: p.priceIdr } : null;
}

/** A new goal never closes an open plan by itself: the figures are shown, nothing is stored, and the owner chooses. */
function askToReplace(message: ChatMessage, proposed: PromoPlan, open: OpenPlan, isReady: boolean): ChatMessage {
  const { offerId, offerName, targetQty, priceIdr, budgetIdr } = proposed;
  return {
    ...message,
    status: "AWAITING_INPUT",
    text: `${targetQty} ${offerName} seharga ${formatRupiah(priceIdr)} lolos margin, tetapi belum saya simpan karena rencana v${open.version} (${open.targetQty} paket, ${formatRupiah(open.priceIdr)}) masih ${isReady ? "berjalan. Gantikan rencana itu kalau memang mau diubah." : "terbuka. Gantikan rencana itu, atau putuskan dulu di Persetujuan."}`,
    steps: message.steps?.filter((s) => !["prepare_po_draft", "generate_promo_poster"].includes(s.tool)),
    cards: [...(message.cards ?? []).filter((c) => c.type !== "approval" && c.type !== "poster"), { type: "replace", offerId, offerName, targetQty, priceIdr, budgetIdr: budgetIdr ?? null, replaces: open }],
  };
}

/** Data Usaha still edits the browser simulation, so sending the owner there would not unblock a server answer. */
function withoutSimulationLinks(message: ChatMessage): ChatMessage {
  if (!message.cards?.some((c) => c.type === "clarify" && c.href)) return message;
  return {
    ...message,
    text: `${message.text} Catatan: isian di Data Usaha masih simulasi dan belum mengubah data server.`,
    cards: message.cards.map((c) => (c.type === "clarify" ? { type: "clarify", missing: c.missing } : c)),
  };
}

/**
 * One Chat HQ turn on committed data. The rules decide the reply; a plan that passes margin is stored through
 * `createPlan` in the same transaction, so the figures in the chat are the figures of the draft in Persetujuan.
 * It never approves: drafts wait for the owner. `/api/chat` (Ilyas) can store its plans the same way.
 * `clientMessageId` names the owner's message: sending it again returns the first reply and stores nothing. The
 * conversation is private, so the id counts per person: another owner of the outlet never gets this reply.
 */
export async function runHqChat(
  db: Database,
  actor: ActorScope,
  input: { clientMessageId?: unknown; route?: unknown; message?: unknown; action?: unknown },
  now = new Date()
): Promise<HqChatReply & { replayed: boolean }> {
  if (actor.role !== "OWNER") {
    await writeAudit(db, { actor, action: "HQ_CHAT_DENIED", entityType: "outlet", entityId: actor.outletId, payload: { reason: "Hanya OWNER yang dapat memakai Chat HQ." } });
    throw forbidden();
  }
  const key = requireIdempotencyKey(input.clientMessageId, "clientMessageId");
  const turn = parseTurn(input);
  const request = { scope: `hq.chat:${actor.userId}`, key, requestHash: hashRequest(turn) };

  return db.transaction(async (tx) => {
    // Same lock as approvals and stock changes: what the reply reads cannot change before the draft is stored.
    await tx.select({ id: outlets.id }).from(outlets).where(eq(outlets.id, actor.outletId)).for("update");
    const replay = await findReplay<HqChatReply>(tx, actor.outletId, request);
    if (replay) return { ...replay, replayed: true };
    const data = await loadOutletData(tx, actor.outletId);
    const before = await loadWorkspace(tx, actor, data, now);
    if (!("message" in turn)) {
      const open = openPlanOf(before, turn.offerId);
      if (open?.planId !== turn.replaces?.planId || open?.version !== turn.replaces?.version) {
        throw new ApiError(409, "PLAN_CHANGED", "Rencana paket ini sudah berubah sejak kartu ini dibuat, jadi tidak ada yang diganti. Kirim ulang tujuan promonya untuk memakai rencana terbaru.");
      }
    }
    const run = { role: "OWNER" as const, now: now.getTime() };
    const after =
      "message" in turn
        ? runHq(before, turn.message, turn.route, run)
        : runPlanFromChat(before, turn, priceChoiceText(turn.priceIdr, turn.targetQty, data.offers.find((o) => o.id === turn.offerId)?.name ?? "paket", turn.replaces), run);

    for (const event of after.audit.filter((e) => AUDITED.includes(e.action))) {
      await writeAudit(tx, { actor, action: event.action, entityType: "outlet", entityId: actor.outletId, payload: { source: "Chat HQ", reason: `${event.target}: ${event.detail}` } });
    }

    const proposed = after.plans.slice(before.plans.length).find((p) => p.posterId); // a poster exists only once margin and stock data passed
    const conflict = proposed && "message" in turn ? openPlanOf(before, proposed.offerId) : null;
    const plan = proposed && !conflict ? await storePlan(tx, actor, before, proposed, "message" in turn ? null : turn.replaces, now) : null;
    if (proposed && conflict) {
      const reason = `${proposed.offerName}: rencana v${conflict.version} masih terbuka`;
      await writeAudit(tx, { actor, action: "PLAN_AWAITING_INPUT", entityType: "promo_plan", entityId: conflict.planId, payload: { source: "Chat HQ", reason } });
    }
    const messages = after.chat.map((raw) => {
      const m = proposed && conflict && raw.role === "agent" ? askToReplace(raw, proposed, conflict, before.plans.find((p) => p.id === conflict.planId)?.status === "READY") : raw;
      const cards = m.cards?.map((c): Card => {
        if (c.type === "pricing") return { ...c, replaces: openPlanOf(before, c.offerId) };
        if (!plan) return c;
        if (c.type === "approval") return { ...c, draftIds: plan.draftIds };
        return c.type === "poster" ? { ...c, posterId: plan.posterId! } : c;
      });
      return withoutSimulationLinks({ ...m, id: `msg-${randomUUID()}`, ...(cards ? { cards } : {}) });
    });
    const reply: HqChatReply = { messages, plan };
    await saveReplay(tx, actor.outletId, request, reply, now);
    return { ...reply, replayed: false };
  });
}

/** Stores the proposed plan as the next version for its menu and closes the one the owner chose to replace. */
async function storePlan(tx: Executor, actor: ActorScope, before: Workspace, proposed: PromoPlan, replaces: Replaces | null, now: Date): Promise<PromoPlan> {
  const earlier = before.plans.filter((p) => p.offerId === proposed.offerId);
  const replaced = replaces ? [replaces.planId] : [];
  const latest = earlier.at(-1);
  const created = await createPlan(
    tx,
    actor,
    {
      offerId: proposed.offerId,
      targetQty: proposed.targetQty,
      priceIdr: proposed.priceIdr,
      budgetIdr: proposed.budgetIdr,
      supersedes: latest ? { planId: latest.id, version: proposed.version - 1 } : undefined,
    },
    now
  );
  if (created.status !== "CREATED") throw new Error(`Chat and plan service disagree: ${created.status}`); // same engine, same data: rolls back

  await supersedePlans(tx, actor, replaced, now);
  if (replaced.length) await tx.update(promoArtifacts).set({ status: "OUTDATED" }).where(and(inArray(promoArtifacts.promoPlanId, replaced), eq(promoArtifacts.status, "CURRENT")));
  await writeAudit(tx, {
    actor,
    action: "PLAN_CREATED",
    entityType: "promo_plan",
    entityId: created.planId,
    payload: {
      source: "Chat HQ",
      targetQty: proposed.targetQty,
      price: formatRupiah(proposed.priceIdr),
      newVersion: created.version,
      drafts: created.draftIds.length,
      total: formatRupiah(created.stock.totalIdr),
    },
  });
  return { ...proposed, id: created.planId, draftIds: created.draftIds, posterId: `poster-${created.planId}`, onServer: true };
}
