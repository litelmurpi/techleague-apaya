import { generateText, isStepCount, tool } from "ai";
import { marginInputSchema, type FixtureContext, type MarginInput } from "./context";
import type { ResolvedAgentModel } from "./models";
import { noProgress, type Progress } from "./progress";

type MarginResult = ReturnType<FixtureContext["evaluateMargin"]>;
type FinanceTrace = {
  agent: "FINANCE";
  provider: string;
  modelId: string;
  tool: "evaluate_margin";
  status: MarginResult["status"];
  durationMs: number;
};

export async function runFinanceCheck(model: ResolvedAgentModel, context: FixtureContext, message: string, trustedInput?: MarginInput, abortSignal?: AbortSignal, progress: Progress = noProgress) {
  if (model.role !== "FINANCE" || context.agent !== "FINANCE") throw new Error("Finance access denied.");
  if (!message.trim() || message.length > 500) throw new Error("Message must contain 1–500 characters.");

  const trace: FinanceTrace[] = [];
  const results: MarginResult[] = [];
  const outlet = context.getOutletContext();
  progress.agent("FINANCE", model.modelId);

  try {
    await generateText({
      model: model.model,
      instructions: "Anda Finance Agent. Gunakan ID menu dari data outlet. Panggil evaluate_margin dengan harga jual dan jumlah yang diminta pengguna; jangan mengarang biaya, menu, jumlah, atau harga. Jika data tidak jelas, jangan menebak. Semua angka margin berasal dari tool. Anda tidak dapat menyetujui pembelian atau mengubah data.",
      prompt: `Data outlet sintetis: ${JSON.stringify(outlet)}\nPermintaan pengguna: ${message}`,
      tools: {
        evaluate_margin: tool({
          description: "Hitung HPP dan margin memakai resep dan kebijakan outlet. Harga adalah Rupiah per unit.",
          inputSchema: marginInputSchema,
          execute: async input => {
            if (trustedInput && (input.offerId !== trustedInput.offerId || input.targetQty !== trustedInput.targetQty || input.priceIdr !== trustedInput.priceIdr)) {
              throw new Error("Finance delegation input mismatch.");
            }
            const started = Date.now();
            const ended = progress.tool({ agent: "FINANCE", modelId: model.modelId, tool: "evaluate_margin" });
            const result = context.evaluateMargin(input);
            const durationMs = Date.now() - started;
            results.push(result);
            trace.push({ agent: "FINANCE", provider: model.provider, modelId: model.modelId,
              tool: "evaluate_margin", status: result.status, durationMs });
            ended(result.status, durationMs);
            return result;
          },
        }),
      },
      stopWhen: isStepCount(1),
      maxRetries: 0,
      timeout: 45_000,
      abortSignal,
    });
  } catch {
    return { status: "FAILED" as const, reason: "MODEL_OR_TOOL_FAILED", trace };
  }

  if (results.length === 0) return trustedInput
    ? { status: "FAILED" as const, reason: "DELEGATION_NOT_EXECUTED", trace }
    : { status: "AWAITING_INPUT" as const, reason: "NEEDS_CLARIFICATION", trace };
  if (results.length !== 1) return { status: "FAILED" as const, reason: "AMBIGUOUS_TOOL_RESULT", trace };
  const result = results[0];
  const status = result.status === "ok" && result.data.passes
    ? "COMPLETED" : "AWAITING_INPUT";
  return { status, result, trace };
}
