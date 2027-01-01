import { randomUUID } from "node:crypto";
import { generateText, isStepCount, tool } from "ai";
import { z } from "zod";
import { promptDate, createFixtureContext, marginInputSchema, parseScopedFixture, type MarginInput } from "./context";
import { parsePrompt } from "../workspace-model";
import { runFinanceCheck } from "./finance";
import { canonicalId, type MemoryStore, type PromoOutcomeSummary } from "./memory";
import { noProgress, type Progress } from "./progress";
import { generatePromoPoster, prepareProcurementDraft, type PromoArtifactStore } from "./promo-tools";
import { runReadOnlyAgent, type ModelResolver } from "./read-only";

type Trace = Awaited<ReturnType<typeof runFinanceCheck>>["trace"][number] | {
  agent: "HQ" | "OPS" | "CREATIVE";
  provider: string;
  modelId: string;
  tool: "delegate_finance" | "check_stock" | "delegate_read" | "prepare_po_draft" | "generate_promo_poster";
  status: string;
  durationMs: number;
};
export type PromoPlan = {
  id: string;
  version: number;
  sourceHash: string;
  input: MarginInput;
  options: number[];
  budgetIdr?: number | null;
  replaces?: OpenPromoPlan | null;
};
export type OpenPromoPlan = { planId: string; version: number };
/** A plan that passed margin and stock, for the store to calculate again and persist with the run. */
export type CompletedPromoPlan = MarginInput & { budgetIdr: number | null; replaces: OpenPromoPlan | null };

const selectPriceSchema = z.strictObject({
  type: z.literal("SELECT_PRICE"), planId: z.string().min(1),
  version: z.number().int().positive(), priceIdr: z.number().int().positive().safe(),
});

const priorText = (priors: PromoOutcomeSummary[]) =>
  priors.length ? `\nHasil promo menu ini sebelumnya (historis, advisory; bukan izin mengulang): ${JSON.stringify(priors)}` : "";

export function validatePromoSelection(
  fixture: unknown, scope: { workspaceId: string; outletId?: string }, plan: PromoPlan, priceIdr: number,
  open?: OpenPromoPlan | null,
) {
  if (open !== undefined && (open?.planId !== plan.replaces?.planId || open?.version !== plan.replaces?.version)) return "PLAN_CHANGED";
  const finance = createFixtureContext(fixture, { ...scope, actorRole: "OWNER", agent: "FINANCE" });
  const margin = finance.evaluateMargin({ ...plan.input, priceIdr });
  return margin.status === "ok" && margin.data.passes ? null : "STALE_ACTION";
}

export const priceAction = (plan: PromoPlan) => ({
  type: "SELECT_PRICE" as const, planId: plan.id, version: plan.version, options: plan.options,
});

export function createPromoSession(
  readFixture: () => unknown,
  workspaceId: string,
  resolve: ModelResolver,
  options: { memoryStore?: MemoryStore; outletId?: string; artifactStore?: PromoArtifactStore; clock?: () => number; getOpenPlan?: (offerId: string) => Promise<OpenPromoPlan | null>; progress?: Progress } = {},
) {
  const progress = options.progress ?? noProgress;
  let pending: PromoPlan | undefined;
  let busy = false;

  const contextFor = (fixture: unknown, agent: "HQ" | "FINANCE" | "OPS") =>
    createFixtureContext(fixture, { workspaceId, outletId: options.outletId, actorRole: "OWNER", agent });

  /** Typed outcome refs for one offer, projected for the receiving agent. Memory denial is an explicit failure, never an empty history. */
  function priorsFor(fixture: unknown, agentRole: "HQ" | "FINANCE" | "OPS", offerId: string): { ok: true; priors: PromoOutcomeSummary[] } | { ok: false; reason: string } {
    if (!options.memoryStore) return { ok: true, priors: [] };
    if (!canonicalId.safeParse(offerId).success) return { ok: false, reason: "INVALID_OFFER_ID" };
    const { outletId } = parseScopedFixture(fixture, { workspaceId, outletId: options.outletId });
    const listed = options.memoryStore.listPromoOutcomeSummaries({ workspaceId, outletId, actorRole: "OWNER", agentRole }, { offerId, limit: 5 });
    return listed.status === "ok" ? { ok: true, priors: listed.data ?? [] } : { ok: false, reason: `MEMORY_${listed.status.toUpperCase()}` };
  }

  /** Deterministic follow-ups for a plan that passed margin and stock: Ops PO draft on shortage, Creative poster. Neither approves or publishes. */
  function planArtifacts(fixture: unknown, plan: PromoPlan, shortageIdr: number, trace: Trace[]) {
    const store = options.artifactStore!;
    const now = new Date((options.clock ?? Date.now)());
    const { outletId } = parseScopedFixture(fixture, { workspaceId, outletId: options.outletId });
    const scope = (agentRole: "OPS" | "CREATIVE") => ({ workspaceId, outletId, actorRole: "OWNER" as const, agentRole });
    const step = <T extends { status: string }>(agent: "OPS" | "CREATIVE", name: "prepare_po_draft" | "generate_promo_poster", run: () => T) => {
      const started = Date.now();
      const ended = progress.tool({ agent, modelId: "promo-tools", tool: name });
      const result = run();
      const durationMs = Date.now() - started;
      trace.push({ agent, provider: "deterministic", modelId: "promo-tools", tool: name, status: result.status, durationMs });
      ended(result.status, durationMs);
      return result;
    };
    const { offerId, priceIdr, targetQty } = plan.input;
    const poDraft = shortageIdr > 0 ? step("OPS", "prepare_po_draft", () => prepareProcurementDraft(store, fixture, scope("OPS"), {
      sourceRef: { kind: "PROMO_PLAN", planId: plan.id, planVersion: plan.version }, offerId, priceIdr, targetQty,
      idempotencyKey: `po:${plan.id}:v${plan.version}`,
    }, { now: () => now })) : undefined;
    // ponytail: HQ does not carry a promo period yet, so the poster covers 7 WIB days from the run date; take it from the plan once HQ asks for it.
    const start = new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
    const end = new Date(Date.parse(start) + 6 * 86_400_000).toISOString().slice(0, 10);
    const poster = step("CREATIVE", "generate_promo_poster", () => generatePromoPoster(store, fixture, scope("CREATIVE"), {
      offerId, planId: plan.id, planVersion: plan.version, priceIdr, promoPeriod: { start, end },
    }, { now: () => now }));
    return { ...(poDraft ? { poDraft } : {}), poster };
  }

  async function evaluatePlan(fixture: unknown, input: MarginInput, signal: AbortSignal, previous?: PromoPlan, budgetIdr: number | null = previous?.budgetIdr ?? null) {
    if (budgetIdr !== null) {
      const fx = parseScopedFixture(fixture, { workspaceId, outletId: options.outletId });
      const { policy } = fx.workspace;
      fixture = { ...fx, workspace: { ...fx.workspace, policy: { ...policy, spendingLimitIdr: Math.min(policy.spendingLimitIdr ?? budgetIdr, budgetIdr) } } };
    }
    const trace: Trace[] = [];
    const financePriors = priorsFor(fixture, "FINANCE", input.offerId);
    if (!financePriors.ok) return { status: "FAILED" as const, reason: financePriors.reason, trace };
    const opsPriors = priorsFor(fixture, "OPS", input.offerId);
    if (!opsPriors.ok) return { status: "FAILED" as const, reason: opsPriors.reason, trace };
    const priorOutcomes = options.memoryStore ? { priorOutcomes: financePriors.priors } : {};

    const finance = resolve("FINANCE");
    const context = contextFor(fixture, "FINANCE");
    // Priors ride in Finance's structured outlet context, not the 500-char user message.
    const financeContext = financePriors.priors.length
      ? { ...context, getOutletContext: () => ({ ...context.getOutletContext(), priorPromoOutcomes: financePriors.priors }) }
      : context;
    const result = await runFinanceCheck(finance, financeContext, `Periksa margin sesuai input terverifikasi: ${JSON.stringify(input)}`, input, signal, progress);
    trace.push(...result.trace);
    if (!("result" in result) || result.result?.status !== "ok") {
      return { status: result.status, reason: "MARGIN_CHECK_INCOMPLETE", trace, finance: result, ...priorOutcomes };
    }
    const margin = result.result.data;
    const replaces = previous ? previous.replaces ?? null : await options.getOpenPlan?.(input.offerId) ?? null;
    const plan: PromoPlan = { id: previous?.id ?? randomUUID(), version: (previous?.version ?? 0) + 1,
      sourceHash: context.sourceHash, input, budgetIdr, replaces, options: margin.options.map(option => option.priceIdr) };
    if (!margin.passes) {
      pending = plan;
      return { status: "AWAITING_INPUT" as const, finance: result, trace, ...priorOutcomes,
        pendingAction: priceAction(plan) };
    }

    if (!previous && replaces) {
      // The owner decides: picking this price replaces the open plan, with the budget and version kept here.
      pending = { ...plan, options: [input.priceIdr] };
      return { status: "AWAITING_INPUT" as const, reason: "OPEN_PLAN_EXISTS", finance: result, trace, ...priorOutcomes, pendingAction: priceAction(pending) };
    }

    const ops = resolve("OPS");
    if (ops.role !== "OPS") throw new Error("Ops model mismatch.");
    progress.agent("OPS", ops.modelId);
    const opsContext = contextFor(fixture, "OPS");
    const stockResults: ReturnType<typeof opsContext.checkStock>[] = [];
    try {
      await generateText({
        model: ops.model,
        instructions: "Anda Ops Agent. Panggil check_stock dengan input rencana terverifikasi persis. Hasil adalah simulasi kebutuhan dan estimasi supplier. Jangan mengubah stok, menyetujui PO, atau membuat pesanan.",
        prompt: `Rencana terverifikasi: ${JSON.stringify(input)}${priorText(opsPriors.priors)}`,
        tools: {
          check_stock: tool({
            description: "Periksa stok dan estimasi kebutuhan pembelian sesuai rencana Finance.",
            inputSchema: marginInputSchema,
            execute: async proposed => {
              if (proposed.offerId !== input.offerId || proposed.targetQty !== input.targetQty || proposed.priceIdr !== input.priceIdr) {
                throw new Error("Ops delegation input mismatch.");
              }
              const started = Date.now();
              const ended = progress.tool({ agent: "OPS", modelId: ops.modelId, tool: "check_stock" });
              const stock = opsContext.checkStock(input);
              const durationMs = Date.now() - started;
              stockResults.push(stock);
              trace.push({ agent: "OPS", provider: ops.provider, modelId: ops.modelId, tool: "check_stock", status: stock.status, durationMs });
              ended(stock.status, durationMs);
              return stock;
            },
          }),
        },
        stopWhen: isStepCount(1), maxRetries: 0, abortSignal: signal,
      });
    } catch {
      return { status: "FAILED" as const, reason: "OPS_MODEL_OR_TOOL_FAILED", finance: result, trace, ...priorOutcomes };
    }
    if (stockResults.length !== 1) return { status: "FAILED" as const, reason: "STOCK_CHECK_INCOMPLETE", finance: result, trace, ...priorOutcomes };
    const stock = stockResults[0];
    const artifacts = stock.status === "ok" && options.artifactStore ? planArtifacts(fixture, plan, stock.data.totalIdr, trace) : {};
    if (stock.status !== "ok") return { status: "AWAITING_INPUT" as const, finance: result, stock, trace, ...priorOutcomes };
    const completed: CompletedPromoPlan = { ...input, budgetIdr, replaces };
    return { status: "COMPLETED" as const, plan: completed, finance: result, stock, trace, ...priorOutcomes, ...artifacts };
  }

  return {
    async start(message: string) {
      if (busy || pending) return { status: "FAILED" as const, reason: "SESSION_BUSY_OR_WAITING", trace: [] };
      if (!message.trim() || message.length > 500) return { status: "FAILED" as const, reason: "INVALID_MESSAGE", trace: [] };
      busy = true;
      const trace: Trace[] = [];
      try {
        const fixture = readFixture();
        let activeOffers;
        try {
          activeOffers = parseScopedFixture(fixture, { workspaceId, outletId: options.outletId }).workspace.offers.filter(offer => offer.isActive !== false);
        } catch {
          return { status: "FAILED" as const, reason: "FIXTURE_SCOPE_DENIED", trace };
        }
        const hqContext = contextFor(fixture, "HQ");
        const hq = resolve("HQ");
        if (hq.role !== "HQ") throw new Error("HQ model mismatch.");
        progress.agent("HQ", hq.modelId);
        const delegated = (name: "delegate_finance" | "delegate_read", started: number) => {
          const durationMs = Date.now() - started;
          trace.push({ agent: "HQ", provider: hq.provider, modelId: hq.modelId, tool: name, status: "ok", durationMs });
          progress.tool({ agent: "HQ", modelId: hq.modelId, tool: name })("ok", durationMs);
        };
        const signal = AbortSignal.timeout(45_000);
        const requests: MarginInput[] = [];
        const readRequests: ("FINANCE" | "OPS" | "CREATIVE")[] = [];
        const context = hqContext.getOutletContext();
        const activeIds = new Set(activeOffers.map(offer => offer.id));
        const outlet = { ...context, offers: context.offers.filter(offer => activeIds.has(offer.id)) };
        // Prior outcomes reach HQ only when the request names exactly one catalog offer.
        const text = message.toLowerCase();
        const inPlay = outlet.offers.filter(offer => text.includes(offer.name.toLowerCase()) || text.includes(offer.id.toLowerCase()));
        const hqPriors = inPlay.length === 1 ? priorsFor(fixture, "HQ", inPlay[0].id) : { ok: true as const, priors: [] };
        if (!hqPriors.ok) return { status: "FAILED" as const, reason: hqPriors.reason, trace };
        await generateText({
          model: hq.model,
          instructions: "Anda HQ coffee shop. Untuk rencana promo lintas agent gunakan delegate_finance dengan menu ID, harga jual per unit dan target eksplisit. Untuk pertanyaan informasi satu divisi gunakan delegate_read. Jika ambigu jangan menebak. Jangan memilih harga baru, menyetujui PO atau mengubah data.",
          prompt: `${promptDate((options.clock ?? Date.now)())}\nKatalog dan kebijakan: ${JSON.stringify(outlet)}${priorText(hqPriors.priors)}\nTujuan: ${message}`,
          tools: {
            delegate_finance: tool({
              description: "Teruskan rencana promo yang eksplisit ke Finance Agent.", inputSchema: marginInputSchema,
              execute: async input => {
                const started = Date.now();
                requests.push(input);
                delegated("delegate_finance", started);
                return { status: "accepted_for_validation" };
              },
            }),
            delegate_read: tool({
              description: "Delegasikan pertanyaan read-only ke satu divisi yang relevan.",
              inputSchema: z.strictObject({ agent: z.enum(["FINANCE", "OPS", "CREATIVE"]) }),
              execute: async ({ agent }) => {
                const started = Date.now();
                readRequests.push(agent);
                delegated("delegate_read", started);
                return { status: "accepted_for_validation" };
              },
            }),
          }, stopWhen: isStepCount(1), maxRetries: 0, abortSignal: signal,
        });
        if (requests.length + readRequests.length !== 1) return { status: "AWAITING_INPUT" as const, reason: "NEEDS_ONE_CLEAR_REQUEST", trace };
        if (readRequests.length === 1) {
          const role = readRequests[0];
          const result = await runReadOnlyAgent(role, createFixtureContext(fixture, { workspaceId, outletId: options.outletId, actorRole: "OWNER", agent: role }), resolve, message, signal, [],
            options.artifactStore ? { fixture, workspaceId, outletId: options.outletId, artifactStore: options.artifactStore, memoryStore: options.memoryStore, clock: options.clock } : undefined, progress);
          return { ...result, trace: [...trace, ...result.trace] };
        }
        if (!activeIds.size) return { status: "AWAITING_INPUT" as const, reason: "NO_PROMO_MENU", trace };
        if (!activeIds.has(requests[0].offerId)) return { status: "AWAITING_INPUT" as const, reason: "PROMO_MENU_UNKNOWN", trace };
        const said = parsePrompt(message, activeOffers);
        // The model passes on one menu; it must not drop another one, or mix up their quantities.
        if (said.ambiguousMenu) return { status: "AWAITING_INPUT" as const, reason: "ONE_MENU_PER_PLAN", trace };
        const request = requests[0];
        if (said.offerId !== request.offerId || said.targetQty !== request.targetQty || said.priceIdr !== request.priceIdr || said.ambiguousMoney) {
          return { status: "AWAITING_INPUT" as const, reason: "PROMO_INPUT_UNCLEAR", trace };
        }
        const result = await evaluatePlan(fixture, request, signal, undefined, said.budgetIdr);
        return { ...result, trace: [...trace, ...result.trace] };
      } catch {
        return { status: "FAILED" as const, reason: "PROMO_RUN_FAILED", trace };
      } finally {
        busy = false;
      }
    },
    getPendingPlan: () => pending ? structuredClone(pending) : null,
    async selectPrice(action: unknown, restoredPlan?: PromoPlan) {
      const parsed = selectPriceSchema.safeParse(action);
      const plan = restoredPlan ?? pending;
      if (!parsed.success || busy || !plan) return { status: "FAILED" as const, reason: "INVALID_OR_STALE_ACTION", trace: [] };
      const selection = parsed.data;
      if (selection.planId !== plan.id || selection.version !== plan.version || !plan.options.includes(selection.priceIdr)) {
        return { status: "FAILED" as const, reason: "INVALID_OR_STALE_ACTION", trace: [] };
      }
      busy = true;
      try {
        const fixture = readFixture();
        const stale = validatePromoSelection(fixture, { workspaceId, outletId: options.outletId }, plan, selection.priceIdr);
        if (stale) {
          pending = undefined;
          return { status: "FAILED" as const, reason: stale, trace: [] };
        }
        pending = undefined;
        const result = await evaluatePlan(fixture, { ...plan.input, priceIdr: selection.priceIdr }, AbortSignal.timeout(45_000), plan);
        if (result.status === "FAILED") {
          pending = plan;
          return { ...result, status: "AWAITING_INPUT" as const, pendingAction: priceAction(plan) };
        }
        return result;
      } catch {
        pending = plan;
        return { status: "AWAITING_INPUT" as const, reason: "PROMO_RUN_FAILED", trace: [], pendingAction: priceAction(plan) };
      } finally {
        busy = false;
      }
    },
  };
}
