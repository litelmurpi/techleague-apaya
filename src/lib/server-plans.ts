import { evaluateMargin, type CampaignEvaluation, type DraftStatus, type RecordedSales } from "./umkm-engine";
import { makePoster, type ChatMessage, type PlanStatus, type PromoPlan, type Workspace } from "./workspace-model";

// Brings plans stored on the server into the browser workspace, where Promo, Evaluasi and Ringkasan read them.

/** One row of GET /api/plans, newest first. */
export type ServerPlan = {
  id: string;
  version: number;
  offerName: string;
  targetQty: number;
  priceIdr: number;
  hppIdr: number;
  budgetIdr: number | null;
  status: string;
  supersedesPlanId: string | null;
  draftIds: string[];
  posSales: RecordedSales & { transactions: number; ref: string };
  /** Newest first. */
  evaluations: (CampaignEvaluation & { id: string; planId: string; planVersion: number; source: "POS" | "MANUAL"; posUnits: number; isSynthetic: boolean; createdAt: string })[];
  createdAt: string;
};

const SETTLED: Record<string, PlanStatus> = { READY: "READY", EXECUTED: "EXECUTED", COMPLETED: "EXECUTED", SUPERSEDED: "SUPERSEDED", REJECTED: "REJECTED" };

/** Drafts are reported STALE when viewed, before the stored plan status catches up, so they decide first. */
function statusOf(plan: ServerPlan, drafts: { planId: string; status: DraftStatus }[]): PlanStatus {
  const has = (status: DraftStatus) => drafts.some((d) => d.planId === plan.id && d.status === status);
  return SETTLED[plan.status] ?? (has("STALE") ? "STALE" : has("BLOCKED") ? "BLOCKED" : "AWAITING_APPROVAL");
}

/** The browser catalog has its own ids; the menu name is what both sides share. */
const localOfferId = (ws: Workspace, name: string, fallback: string) => ws.offers.find((o) => o.name === name)?.id ?? fallback;

const posterIdOf = (planId: string) => `poster-${planId}`;

function addPlan(ws: Workspace, plan: PromoPlan) {
  ws.plans.push(plan);
  if (!ws.posters.some((p) => p.id === posterIdOf(plan.id))) makePoster(ws, plan, plan.createdAt, posterIdOf(plan.id));
  plan.posterId = posterIdOf(plan.id);
}

export function mergeServerPlans(input: Workspace, plans: ServerPlan[], drafts: { planId: string; status: DraftStatus }[]): Workspace {
  const ws = structuredClone(input);
  const gone = new Set(ws.plans.filter((p) => p.onServer && !plans.some((s) => s.id === p.id)).map((p) => p.id));
  ws.plans = ws.plans.filter((p) => !gone.has(p.id));
  ws.posters = ws.posters.filter((p) => !gone.has(p.planId));

  for (const s of [...plans].reverse()) {
    const status = statusOf(s, drafts);
    let plan = ws.plans.find((p) => p.id === s.id);
    if (!plan) {
      plan = {
        id: s.id,
        version: s.version,
        offerId: localOfferId(ws, s.offerName, s.offerName),
        offerName: s.offerName,
        targetQty: s.targetQty,
        priceIdr: s.priceIdr,
        hppIdr: s.hppIdr,
        hppLines: [], // the recipe breakdown is only in the chat reply that made the plan
        margin: evaluateMargin(s.priceIdr, s.hppIdr, ws.policy.marginThresholdPct),
        stock: null,
        budgetIdr: s.budgetIdr,
        status,
        draftIds: s.draftIds,
        posterId: null,
        createdAt: Date.parse(s.createdAt),
        onServer: true,
      };
      addPlan(ws, plan);
    }
    plan.status = status;
    plan.draftIds = s.draftIds;
    plan.posSales = s.posSales;
    // One valid poster per menu: the newest plan's, as long as that plan still stands.
    const newest = plans.find((p) => p.offerName === s.offerName)!.id === s.id;
    const poster = ws.posters.find((p) => p.id === posterIdOf(s.id));
    if (poster) poster.status = newest && !["STALE", "REJECTED", "SUPERSEDED"].includes(status) ? "CURRENT" : "OUTDATED";
  }
  const stored = plans.flatMap((s) => s.evaluations.map((e) => ({ ...e, offerName: s.offerName, recommendations: [], createdAt: Date.parse(e.createdAt) })));
  ws.evaluations = [
    ...ws.evaluations.filter((e) => !gone.has(e.planId) && !plans.some((s) => s.id === e.planId)),
    ...stored.sort((a, b) => a.createdAt - b.createdAt),
  ];
  return ws;
}

const stored = (m: ChatMessage): ChatMessage => ({ ...m, onServer: true });

/** The conversations stored on the server. They replace what came from there before, so nothing of an older demo stays. */
export function mergeServerChat(ws: Workspace, messages: ChatMessage[]): Workspace {
  const chat = [...ws.chat.filter((m) => !m.onServer), ...messages.map(stored)];
  return { ...ws, chat: chat.sort((a, b) => a.at - b.at) }; // stable: both messages of a turn have the same time
}

/** Adds one server chat turn. The reply's plan is richer (recipe, stock) than the listed one, so it fills that in. */
export function addChatReply(input: Workspace, reply: { messages: ChatMessage[]; plan: PromoPlan | null }): Workspace {
  const ws = structuredClone(input);
  ws.chat.push(...reply.messages.filter((m) => !ws.chat.some((x) => x.id === m.id)).map(stored));
  if (reply.plan) {
    const { hppLines, margin, stock } = reply.plan;
    const known = ws.plans.find((p) => p.id === reply.plan!.id);
    if (known) Object.assign(known, { hppLines, margin, stock });
    else addPlan(ws, { ...reply.plan, offerId: localOfferId(ws, reply.plan.offerName, reply.plan.offerId) });
  }
  return ws;
}
