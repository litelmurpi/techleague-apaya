import { randomUUID } from "node:crypto";
import { generateText, isStepCount, tool } from "ai";
import { z } from "zod";
import { createFixtureContext, marginInputSchema, type MarginInput } from "./context";
import { runFinanceCheck } from "./finance";
import { runReadOnlyAgent, type ModelResolver } from "./read-only";

type Trace = Awaited<ReturnType<typeof runFinanceCheck>>["trace"][number] | {
  agent: "HQ" | "OPS";
  provider: string;
  modelId: string;
  tool: "delegate_finance" | "check_stock" | "delegate_read";
  status: string;
  durationMs: number;
};
type PromoPlan = {
  id: string;
  version: number;
  sourceHash: string;
  input: MarginInput;
  options: number[];
};

const selectPriceSchema = z.strictObject({
  type: z.literal("SELECT_PRICE"), planId: z.string().min(1),
  version: z.number().int().positive(), priceIdr: z.number().int().positive().safe(),
});

export function createPromoSession(readFixture: () => unknown, workspaceId: string, resolve: ModelResolver) {
  let pending: PromoPlan | undefined;
  let busy = false;

  const contextFor = (fixture: unknown, agent: "HQ" | "FINANCE" | "OPS") =>
    createFixtureContext(fixture, { workspaceId, actorRole: "OWNER", agent });

  async function evaluatePlan(fixture: unknown, input: MarginInput, signal: AbortSignal, previous?: PromoPlan) {
    const trace: Trace[] = [];
    const finance = resolve("FINANCE");
    const context = contextFor(fixture, "FINANCE");
    const result = await runFinanceCheck(finance, context, `Periksa margin sesuai input terverifikasi: ${JSON.stringify(input)}`, input, signal);
    trace.push(...result.trace);
    if (!("result" in result) || result.result?.status !== "ok") {
      return { status: result.status, reason: "MARGIN_CHECK_INCOMPLETE", trace, finance: result };
    }
    const margin = result.result.data;
    const plan = { id: previous?.id ?? randomUUID(), version: (previous?.version ?? 0) + 1,
      sourceHash: context.sourceHash, input, options: margin.options.map(option => option.priceIdr) };
    if (!margin.passes) {
      pending = plan;
      return { status: "AWAITING_INPUT" as const, finance: result, trace,
        pendingAction: { type: "SELECT_PRICE" as const, planId: plan.id, version: plan.version, options: plan.options } };
    }

    const ops = resolve("OPS");
    if (ops.role !== "OPS") throw new Error("Ops model mismatch.");
    const opsContext = contextFor(fixture, "OPS");
    const stockResults: ReturnType<typeof opsContext.checkStock>[] = [];
    try {
      await generateText({
        model: ops.model,
        instructions: "Anda Ops Agent. Panggil check_stock dengan input rencana terverifikasi persis. Hasil adalah simulasi kebutuhan dan estimasi supplier. Jangan mengubah stok, menyetujui PO, atau membuat pesanan.",
        prompt: `Rencana terverifikasi: ${JSON.stringify(input)}`,
        tools: {
          check_stock: tool({
            description: "Periksa stok dan estimasi kebutuhan pembelian sesuai rencana Finance.",
            inputSchema: marginInputSchema,
            execute: async proposed => {
              if (proposed.offerId !== input.offerId || proposed.targetQty !== input.targetQty || proposed.priceIdr !== input.priceIdr) {
                throw new Error("Ops delegation input mismatch.");
              }
              const started = Date.now();
              const stock = opsContext.checkStock(input);
              stockResults.push(stock);
              trace.push({ agent: "OPS", provider: ops.provider, modelId: ops.modelId, tool: "check_stock", status: stock.status, durationMs: Date.now() - started });
              return stock;
            },
          }),
        },
        stopWhen: isStepCount(1), maxRetries: 0, abortSignal: signal,
      });
    } catch {
      return { status: "FAILED" as const, reason: "OPS_MODEL_OR_TOOL_FAILED", finance: result, trace };
    }
    if (stockResults.length !== 1) return { status: "FAILED" as const, reason: "STOCK_CHECK_INCOMPLETE", finance: result, trace };
    const stock = stockResults[0];
    return { status: stock.status === "ok" ? "COMPLETED" as const : "AWAITING_INPUT" as const, finance: result, stock, trace };
  }

  return {
    async start(message: string) {
      if (busy || pending) return { status: "FAILED" as const, reason: "SESSION_BUSY_OR_WAITING", trace: [] };
      if (!message.trim() || message.length > 500) return { status: "FAILED" as const, reason: "INVALID_MESSAGE", trace: [] };
      busy = true;
      const trace: Trace[] = [];
      try {
        const fixture = readFixture();
        const hqContext = contextFor(fixture, "HQ");
        const hq = resolve("HQ");
        if (hq.role !== "HQ") throw new Error("HQ model mismatch.");
        const signal = AbortSignal.timeout(45_000);
        const requests: MarginInput[] = [];
        const readRequests: ("FINANCE" | "OPS" | "CREATIVE")[] = [];
        await generateText({
          model: hq.model,
          instructions: "Anda HQ coffee shop. Untuk rencana promo lintas agent gunakan delegate_finance dengan menu ID, harga jual per unit dan target eksplisit. Untuk pertanyaan informasi satu divisi gunakan delegate_read. Jika ambigu jangan menebak. Jangan memilih harga baru, menyetujui PO atau mengubah data.",
          prompt: `Katalog dan kebijakan: ${JSON.stringify(hqContext.getOutletContext())}\nTujuan: ${message}`,
          tools: {
            delegate_finance: tool({
              description: "Teruskan rencana promo yang eksplisit ke Finance Agent.", inputSchema: marginInputSchema,
              execute: async input => {
                const started = Date.now();
                requests.push(input);
                trace.push({ agent: "HQ", provider: hq.provider, modelId: hq.modelId, tool: "delegate_finance", status: "ok", durationMs: Date.now() - started });
                return { status: "accepted_for_validation" };
              },
            }),
            delegate_read: tool({
              description: "Delegasikan pertanyaan read-only ke satu divisi yang relevan.",
              inputSchema: z.strictObject({ agent: z.enum(["FINANCE", "OPS", "CREATIVE"]) }),
              execute: async ({ agent }) => {
                const started = Date.now();
                readRequests.push(agent);
                trace.push({ agent: "HQ", provider: hq.provider, modelId: hq.modelId, tool: "delegate_read", status: "ok", durationMs: Date.now() - started });
                return { status: "accepted_for_validation" };
              },
            }),
          }, stopWhen: isStepCount(1), maxRetries: 0, abortSignal: signal,
        });
        if (requests.length + readRequests.length !== 1) return { status: "AWAITING_INPUT" as const, reason: "NEEDS_ONE_CLEAR_REQUEST", trace };
        if (readRequests.length === 1) {
          const role = readRequests[0];
          const result = await runReadOnlyAgent(role, createFixtureContext(fixture, { workspaceId, actorRole: "OWNER", agent: role }), resolve, message, signal);
          return { ...result, trace: [...trace, ...result.trace] };
        }
        const result = await evaluatePlan(fixture, requests[0], signal);
        return { ...result, trace: [...trace, ...result.trace] };
      } catch {
        return { status: "FAILED" as const, reason: "PROMO_RUN_FAILED", trace };
      } finally {
        busy = false;
      }
    },
    async selectPrice(action: unknown) {
      const parsed = selectPriceSchema.safeParse(action);
      if (!parsed.success || busy || !pending) return { status: "FAILED" as const, reason: "INVALID_OR_STALE_ACTION", trace: [] };
      const plan = pending;
      const selection = parsed.data;
      if (selection.planId !== plan.id || selection.version !== plan.version || !plan.options.includes(selection.priceIdr)) {
        return { status: "FAILED" as const, reason: "INVALID_OR_STALE_ACTION", trace: [] };
      }
      busy = true;
      try {
        const fixture = readFixture();
        if (contextFor(fixture, "HQ").sourceHash !== plan.sourceHash) {
          pending = undefined;
          return { status: "FAILED" as const, reason: "SOURCE_CHANGED_RESTART_REQUIRED", trace: [] };
        }
        pending = undefined;
        const result = await evaluatePlan(fixture, { ...plan.input, priceIdr: selection.priceIdr }, AbortSignal.timeout(45_000), plan);
        if (result.status === "FAILED") pending = plan;
        return result;
      } catch {
        pending = plan;
        return { status: "FAILED" as const, reason: "PROMO_RUN_FAILED", trace: [] };
      } finally {
        busy = false;
      }
    },
  };
}
