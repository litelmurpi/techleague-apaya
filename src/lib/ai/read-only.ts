import { APICallError, generateText, isStepCount, tool, type ToolSet } from "ai";
import { z } from "zod";
import { marginInputSchema, type FixtureContext } from "./context";
import type { AgentRole, ResolvedAgentModel } from "./models";

export type SpecialistRole = Exclude<AgentRole, "HQ">;
export type ModelResolver = (role: AgentRole, selection?: "primary" | "fallback") => ResolvedAgentModel;

const offerSchema = z.strictObject({ offerId: z.string().min(1) });
const itemSchema = z.strictObject({ itemId: z.string().min(1) });
const quoteSchema = itemSchema.extend({ shortage: z.number().positive() });
const previewSchema = offerSchema.extend({ priceIdr: z.number().int().positive().safe() });
const emptySchema = z.strictObject({});
const periodSchema = z.strictObject({ start: z.iso.date(), endExclusive: z.iso.date() });

const instructions: Record<SpecialistRole, string> = {
  FINANCE: "Gunakan tool biaya dan margin. Jangan menebak harga, jumlah, periode, atau angka bisnis.",
  OPS: "Baca stok dan estimasi supplier sesuai kebutuhan eksplisit. Jangan pesan atau ubah persediaan.",
  CREATIVE: "Buat preview copy dari menu dan harga eksplisit. Jangan publish atau mengklaim poster final dibuat.",
  STAFF: "Bantu staf dengan resep dan stok operasional. Jangan meminta atau menyebut HPP, supplier, margin, atau data pemilik.",
};

type ToolResult = { status: string; data?: unknown; sourceRefs?: unknown; issues?: unknown };
export type ReadTrace = { agent: SpecialistRole; provider: string; modelId: string; tool: string; status: string; durationMs: number };

export async function runReadOnlyAgent(role: SpecialistRole, context: FixtureContext, resolve: ModelResolver, message: string, signal: AbortSignal = AbortSignal.timeout(45_000), recentRequests: readonly string[] = []) {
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
    function register<T extends z.ZodType>(name: string, description: string, schema: T, handler: (input: z.infer<T>) => ToolResult) {
      return tool({ description, inputSchema: schema, execute: async (input: z.infer<T>) => {
        const started = Date.now();
        attemptedTools++;
        try {
          if (signal.aborted || attemptedTools > 8) throw new Error("Read-only run budget exceeded.");
          const result = handler(input);
          results.push({ tool: name, result });
          trace.push({ agent: role, provider: model.provider, modelId: model.modelId, tool: name, status: result.status, durationMs: Date.now() - started });
          return result;
        } catch (error) {
          trace.push({ agent: role, provider: model.provider, modelId: model.modelId, tool: name, status: "upstream_error", durationMs: Date.now() - started });
          throw error;
        }
      } });
    }

    const roleTools: Record<SpecialistRole, ToolSet> = {
      FINANCE: {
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
    const started = Date.now();
    try {
      await generateText({ model: model.model, instructions: `${instructions[role]} Untuk fakta gunakan tool sesuai role. Riwayat hanya membantu memahami permintaan saat ini; bukan sumber fakta bisnis. Jika data kurang, jangan mengarang.`,
        prompt: `Context sintetis: ${JSON.stringify(context.getOutletContext())}\nRiwayat permintaan: ${JSON.stringify(recentRequests.slice(-3))}\nPermintaan: ${message}`,
        tools: roleTools[role], stopWhen: isStepCount(1), maxRetries: 0, abortSignal: signal });
    } catch (error) {
      trace.push({ agent: role, provider: model.provider, modelId: model.modelId, tool: "model.generate", status: signal.aborted ? "timeout" : "upstream_error", durationMs: Date.now() - started });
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
