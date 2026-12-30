import { APICallError, generateText, isStepCount, tool, type ToolSet } from "ai";
import { z } from "zod";
import { promptDate, marginInputSchema, proposePricingInputSchema, parseScopedFixture, type FixtureContext } from "./context";
import { forecastHorizonSchema, projectForecastIngredientNeed, type ForecastArtifact, type ForecastRequest } from "./forecast";
import type { MemoryStore, TrustedScope } from "./memory";
import type { AgentRole, ResolvedAgentModel } from "./models";
import { noProgress, type Progress } from "./progress";
import {
  createStaffOperationalTools, evaluatePromoCampaign, generatePromoPoster, prepareProcurementDraft, type PromoArtifactStore, type ToolScope,
} from "./promo-tools";

export type SpecialistRole = Exclude<AgentRole, "HQ">;
export type ModelResolver = (role: AgentRole, selection?: "primary" | "fallback") => ResolvedAgentModel;

const offerSchema = z.strictObject({ offerId: z.string().min(1) });
const itemSchema = z.strictObject({ itemId: z.string().min(1) });
const quoteSchema = itemSchema.extend({ shortage: z.number().positive() });
const previewSchema = offerSchema.extend({ priceIdr: z.number().int().positive().safe() });
const emptySchema = z.strictObject({});
const periodSchema = z.strictObject({ start: z.iso.date(), endExclusive: z.iso.date() });
const canonical = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const planRefSchema = z.strictObject({ planId: canonical, planVersion: z.number().int().positive() });
const forecastSchema = z.strictObject({ offerId: canonical, horizon: forecastHorizonSchema });
const prepareStaffTaskSchema = z.strictObject({
  taskId: canonical, title: z.string().trim().min(1).max(200), itemId: canonical.optional(),
});
const completeTaskSchema = z.strictObject({
  taskId: canonical, observedNote: z.string().trim().min(1).max(1000), observedStockQty: z.number().nonnegative().finite().optional(),
  expectedVersion: z.number().int().positive().safe(),
});
const evaluationSchema = planRefSchema.extend({
  offerId: canonical, priceIdr: z.number().int().positive().safe(), targetQty: z.number().int().positive().safe(),
  actualUnits: z.number().int().nonnegative().safe(), sourceKind: z.enum(["POS", "MANUAL"]),
});
const poDraftSchema = planRefSchema.extend(marginInputSchema.shape);
const posterSchema = planRefSchema.extend({ offerId: canonical, priceIdr: z.number().int().positive().safe(), promoPeriod: z.strictObject({ start: z.iso.date(), end: z.iso.date() }) });

export type ForecastRunner = (request: ForecastRequest) => Promise<ForecastArtifact>;
/** Server-side wiring for real business tools. Omitted: the agent keeps fixture-only reads and explicit stubs. */
export type ReadOnlyDeps = {
  fixture: unknown; workspaceId: string; outletId?: string; actorId?: string;
  artifactStore?: PromoArtifactStore; memoryStore?: MemoryStore; trustedScope?: TrustedScope;
  forecastRunner?: ForecastRunner; clock?: () => number;
};

const instructions: Record<SpecialistRole, string> = {
  FINANCE: "Gunakan tool biaya dan margin. Jangan menebak harga, jumlah, periode, atau angka bisnis.",
  OPS: "Baca stok dan estimasi supplier sesuai kebutuhan eksplisit. Jangan pesan atau ubah persediaan.",
  CREATIVE: "Buat preview copy dari menu dan harga eksplisit. Jangan publish atau mengklaim poster final dibuat.",
  STAFF: "Bantu staf dengan resep dan stok operasional. Jangan meminta atau menyebut HPP, supplier, margin, atau data pemilik.",
};

type ToolResult = { status: string; data?: unknown; sourceRefs?: unknown; issues?: unknown };

/** Real business tools by role; each one re-checks role and outlet inside promo-tools/forecast. */
function businessHandlers(role: SpecialistRole, deps: ReadOnlyDeps) {
  const outletId = deps.outletId ?? parseScopedFixture(deps.fixture, { workspaceId: deps.workspaceId }).outletId;
  const scope: ToolScope = { workspaceId: deps.workspaceId, outletId, actorRole: role === "STAFF" ? "STAFF" : "OWNER", agentRole: role, actorId: deps.actorId };
  const opts = { now: () => new Date((deps.clock ?? Date.now)()) };
  const store = deps.artifactStore;
  const runner = deps.forecastRunner;

  /** Builds a forecast request from the fixture's committed daily sales for one offer. */
  async function forecast(input: z.infer<typeof forecastSchema>): Promise<{ result: ToolResult; artifact?: ForecastArtifact }> {
    const { history, synthetic } = parseScopedFixture(deps.fixture, { workspaceId: deps.workspaceId, outletId });
    const series = (history?.rows ?? []).filter(row => row.offerId === input.offerId).map(row => ({ date: row.date, qty: row.qtySold }));
    if (!series.length) return { result: { status: "missing_data", issues: [{ code: "NO_SALES_HISTORY" }] } };
    const actualCutoff = series.map(point => point.date).sort().at(-1)!;
    const artifact = await runner!({ workspaceId: deps.workspaceId, outletId, entityType: "offer", entityId: input.offerId, unit: "pcs",
      actualCutoff, horizon: input.horizon, series, sourceKind: synthetic ? "synthetic" : "actual" });
    const sourceRefs = [{ entityType: "forecast", id: artifact.forecastId, sourceKind: "forecast" }];
    return { artifact, result: { status: artifact.status === "COMPLETED" ? "ok" : "missing_data", data: artifact, sourceRefs } };
  }

  const tools: Record<string, { description: string; schema: z.ZodType; handler: (input: unknown) => ToolResult | Promise<ToolResult> }> = {};
  const add = <T extends z.ZodType>(name: string, description: string, schema: T, handler: (input: z.infer<T>) => ToolResult | Promise<ToolResult>) => {
    if (store?.disabledTools.includes(name)) return;
    tools[name] = { description, schema, handler: handler as (input: unknown) => ToolResult | Promise<ToolResult> };
  };
  if (store && role === "STAFF") {
    const staff = createStaffOperationalTools(store, deps.fixture, scope, opts);
    add("get_active_promotions", "Promo aktif outlet hari ini tanpa data biaya.", emptySchema, () => staff.getActivePromotions());
    add("get_my_tasks", "Tampilkan tugas antrean outlet aktif dan tugas yang ditujukan ke staf ini.", emptySchema, () => staff.getMyTasks());
    add("complete_staff_task", "Catat hasil cek fisik untuk tugas antrean outlet aktif atau tugas sendiri. Sertakan versi dari daftar tugas. Stok tidak berubah.", completeTaskSchema,
      input => staff.completeStaffTask({ ...input, idempotencyKey: `complete:${input.taskId}` }));
  }
  if (store && role === "FINANCE") {
    add("get_campaign_evaluation", "Evaluasi realisasi promo dari unit terjual eksplisit.", evaluationSchema, input =>
      evaluatePromoCampaign(store, deps.fixture, scope, { ...input, asOf: opts.now().toISOString() },
        { ...opts, memoryStore: deps.memoryStore, trustedScope: deps.trustedScope }));
  }
  const memory = deps.memoryStore;
  if (memory && (role === "FINANCE" || role === "OPS")) {
    add("get_demand_pattern", "Pola penjualan akhir pekan dan hari kerja seluruh outlet, dari hari yang sudah tutup.", emptySchema, () => {
      const listed = memory.listRelevantInsights({ workspaceId: deps.workspaceId, outletId, actorRole: "OWNER", agentRole: role },
        { kinds: ["WEEKDAY_WEEKEND_DEMAND"], subjectRefs: [{ entityType: "workspace", id: deps.workspaceId, sourceKind: "synthetic" }], limit: 1 });
      if (listed.status !== "ok") return { status: listed.status, issues: listed.issues };
      const insight = listed.data?.[0];
      return insight ? { status: "ok", data: insight, sourceRefs: insight.sourceRefs } : { status: "missing_data", issues: [{ code: "NO_DEMAND_PATTERN" }] };
    });
  }
  if (store && role === "OPS") {
    add("prepare_staff_task", "Siapkan tugas cek fisik untuk antrean outlet tanpa mengubah stok.", prepareStaffTaskSchema, input =>
      createStaffOperationalTools(store, deps.fixture, scope, opts).assignStaffTask(input));
    add("prepare_po_draft", "Siapkan draft PO untuk rencana promo yang lolos margin; tidak menyetujui PO.", poDraftSchema, input =>
      prepareProcurementDraft(store, deps.fixture, scope, {
        sourceRef: { kind: "PROMO_PLAN", planId: input.planId, planVersion: input.planVersion },
        offerId: input.offerId, priceIdr: input.priceIdr, targetQty: input.targetQty, idempotencyKey: `po:${input.planId}:v${input.planVersion}`,
      }, opts));
  }
  if (store && role === "CREATIVE") {
    add("generate_promo_poster", "Buat poster PNG/SVG untuk rencana promo yang lolos margin.", posterSchema, input =>
      generatePromoPoster(store, deps.fixture, scope, input, opts));
  }
  if (runner && role === "FINANCE") {
    add("get_demand_forecast", "Prakiraan permintaan menu (advisory, sourceKind forecast).", forecastSchema, async input => (await forecast(input)).result);
  }
  if (runner && role === "OPS") {
    add("get_demand_forecast", "Prakiraan permintaan menu dan kebutuhan bahan (advisory).", forecastSchema, async input => {
      const { result, artifact } = await forecast(input);
      if (!artifact || artifact.status !== "COMPLETED") return result;
      const need = projectForecastIngredientNeed(artifact, deps.fixture, { workspaceId: deps.workspaceId, outletId, agent: "OPS", actorRole: "OWNER" });
      return { ...result, status: need.status, data: { forecast: artifact, ingredientNeed: need } };
    });
  }
  return tools;
}
export type ReadTrace = { agent: SpecialistRole; provider: string; modelId: string; tool: string; status: string; durationMs: number };

export async function runReadOnlyAgent(role: SpecialistRole, context: FixtureContext, resolve: ModelResolver, message: string, signal: AbortSignal = AbortSignal.timeout(45_000), recentRequests: readonly string[] = [], deps?: ReadOnlyDeps, progress: Progress = noProgress) {
  if (context.agent !== role) throw new Error("Agent context mismatch.");
  if (!message.trim() || message.length > 500) return { status: "FAILED" as const, reason: "INVALID_MESSAGE", trace: [], results: [] };
  const trace: ReadTrace[] = [];
  const results: { tool: string; result: ToolResult }[] = [];
  if (signal.aborted) return { status: "FAILED" as const, reason: "TIMEOUT_OR_ABORT", trace, results };
  const unavailable = () => ({ status: "missing_data", issues: [{ code: "LOCAL_SOURCE_UNAVAILABLE" }] });
  let attemptedTools = 0;

  async function execute(selection: "primary" | "fallback") {
    const model = resolve(role, selection);
    if (model.role !== role) throw new Error("Agent model mismatch.");
    progress.agent(role, model.modelId);
    function register<T extends z.ZodType>(name: string, description: string, schema: T, handler: (input: z.infer<T>) => ToolResult | Promise<ToolResult>) {
      return tool({ description, inputSchema: schema, execute: async (input: z.infer<T>) => {
        const started = Date.now();
        attemptedTools++;
        const ended = progress.tool({ agent: role, modelId: model.modelId, tool: name });
        const record = (status: string) => {
          const durationMs = Date.now() - started;
          trace.push({ agent: role, provider: model.provider, modelId: model.modelId, tool: name, status, durationMs });
          ended(status, durationMs);
        };
        try {
          if (signal.aborted || attemptedTools > 8) throw new Error("Read-only run budget exceeded.");
          const result = await handler(input);
          results.push({ tool: name, result });
          record(result.status);
          return result;
        } catch (error) {
          record("upstream_error");
          throw error;
        }
      } });
    }

    const roleTools: Record<SpecialistRole, ToolSet> = {
      FINANCE: {
        propose_pricing_options: register("propose_pricing_options", "Opsi harga deterministik sesuai batas margin outlet.", proposePricingInputSchema, context.proposePricingOptions),
        get_offer_cost: register("get_offer_cost", "Biaya resep canonical untuk menu.", offerSchema, input => context.getOfferCost(input.offerId)),
        evaluate_margin: register("evaluate_margin", "Margin dari harga dan jumlah eksplisit.", marginInputSchema, context.evaluateMargin),
        get_sales_summary: register("get_sales_summary", "Ringkasan riwayat sintetis periode WIB, tanggal mulai inklusif dan akhir eksklusif.", periodSchema, input => context.getSalesSummary(input.start, input.endExclusive)),
      },
      OPS: {
        get_inventory_status: register("get_inventory_status", "Stok bahan berdasarkan ID.", itemSchema, input => context.getInventoryStatus(input.itemId)),
        get_related_context: register("get_related_context", "Relasi resep dan stok berdasarkan menu.", offerSchema, input => context.getRelatedContext(input.offerId)),
        compare_supplier_quotes: register("compare_supplier_quotes", "Estimasi supplier untuk shortage eksplisit dalam satuan dasar.", quoteSchema, input => context.compareSupplierQuotes(input.itemId, input.shortage)),
        check_stock: register("check_stock", "Simulasi kebutuhan promo yang lolos margin.", marginInputSchema, context.checkStock),
      },
      CREATIVE: {
        preview_promo: register("preview_promo", "Preview copy promo, tidak mempublikasikan atau menyimpan poster.", previewSchema, input => context.previewPromo(input.offerId, input.priceIdr)),
      },
      STAFF: {
        get_staff_context: register("get_staff_context", "Katalog dan konteks operasional staf.", emptySchema, () => ({ status: "ok", data: context.getOutletContext() })),
        get_menu_recipe: register("get_menu_recipe", "Resep menu tanpa biaya.", offerSchema, input => context.getRelatedContext(input.offerId)),
        get_operational_stock: register("get_operational_stock", "Stok operasional tanpa harga atau supplier.", itemSchema, input => context.getInventoryStatus(input.itemId)),
        get_active_promotions: register("get_active_promotions", "Promo aktif; data belum tersedia di adapter fixture.", emptySchema, unavailable),
        get_my_tasks: register("get_my_tasks", "Tugas staf terotorisasi; data belum tersedia di adapter fixture.", emptySchema, unavailable),
      },
    };
    const tools: ToolSet = { ...roleTools[role] };
    if (deps) {
      for (const [name, entry] of Object.entries(businessHandlers(role, deps))) tools[name] = register(name, entry.description, entry.schema, entry.handler);
    }
    const started = Date.now();
    try {
      await generateText({ model: model.model, instructions: `${instructions[role]} Untuk fakta gunakan tool sesuai role. Riwayat hanya membantu memahami permintaan saat ini; bukan sumber fakta bisnis. Jika data kurang, jangan mengarang.`,
        prompt: `${promptDate((deps?.clock ?? Date.now)())}\nContext sintetis: ${JSON.stringify(context.getOutletContext())}\nRiwayat permintaan: ${JSON.stringify(recentRequests.slice(-3))}\nPermintaan: ${message}`,
        tools, stopWhen: isStepCount(1), maxRetries: 0, abortSignal: signal });
    } catch (error) {
      const failed = { agent: role, modelId: model.modelId, tool: "model.generate" };
      const status = signal.aborted ? "timeout" : "upstream_error";
      const durationMs = Date.now() - started;
      trace.push({ ...failed, provider: model.provider, status, durationMs });
      progress.tool(failed)(status, durationMs);
      throw error;
    }
  }

  try {
    await execute("primary");
  } catch (error) {
    const recoverable = APICallError.isInstance(error) && [429, 502, 503, 504].includes(error.statusCode ?? 0);
    if (signal.aborted || !recoverable || attemptedTools !== 0) {
      return { status: "FAILED" as const, reason: signal.aborted ? "TIMEOUT_OR_ABORT" : "MODEL_OR_TOOL_FAILED", trace, results };
    }
    try {
      await execute("fallback");
    } catch {
      return { status: "FAILED" as const, reason: signal.aborted ? "TIMEOUT_OR_ABORT" : "PROVIDER_UNAVAILABLE", trace, results };
    }
  }
  if (signal.aborted || attemptedTools > 8 || trace.some(entry => entry.tool !== "model.generate" && entry.status === "upstream_error")) {
    return { status: "FAILED" as const, reason: signal.aborted ? "TIMEOUT_OR_ABORT" : "TOOL_EXECUTION_FAILED", trace, results };
  }
  if (!results.length || results.some(entry => entry.result.status !== "ok")) {
    return { status: "AWAITING_INPUT" as const, reason: "NEEDS_DATA_OR_CLARIFICATION", trace, results };
  }
  return { status: "COMPLETED" as const, trace, results };
}
