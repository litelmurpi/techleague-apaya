import { APICallError } from "ai";
import { z } from "zod";
import type { CreditLedger } from "@/server/ai-credits";

const tokens = z.number().int().nonnegative().safe();
const usage = z.object({ prompt_tokens: tokens, completion_tokens: tokens });

/** Adaption credits per million tokens, input and output (docs.adaptionlabs.ai/inference-stacks/models, 31 Dec 2026). */
export const rates = {
  "glm-5.2": [1.4, 4.4],
  "qwen3.5-397b": [0.55, 3.5],
  "qwen-SEA-LION-v5-397b-a17b-plus": [0.55, 3.5],
  "deepseek-v4.1-flash-1017": [0.3, 1.2],
  "glm-5.3-flash": [0.15, 0.5],
  "gemma-4-31b-it": [0.09, 0.34],
  "nemotron-SEA-LION-v4.8-120b-a12b": [0.08, 0.45],
  "gemma-4-26b-a4b-it": [0.077, 0.26],
  "qwen4-35b-a3b": [0.06, 0.36],
} as const;

export type AdaptionCredits = Pick<CreditLedger, "reserve" | "settle">;

/** Reserves the highest cost of a call before it goes out, and replaces it by the reported usage. */
export function budgetedFetch(model: string, credits: AdaptionCredits | undefined) {
  if (!Object.hasOwn(rates, model)) throw new Error("Adaption model has no configured tariff.");
  if (!credits) throw new Error("Adaption needs a credit ledger.");
  const [inputRate, outputRate] = rates[model as keyof typeof rates];

  return async (url: RequestInfo | URL, init?: RequestInit) => {
    const body = String(init?.body);
    const payload = JSON.parse(body);
    if (payload.stream || payload.model !== model || !payload.max_completion_tokens) throw new Error("Unsupported Adaption budget request.");
    // A token is at least one byte, and the output limit includes reasoning.
    const reserved = await credits.reserve(Buffer.byteLength(body) * inputRate + payload.max_completion_tokens * outputRate);
    // Nothing was sent. Reported like a provider that is down (503), so an agent tries its fallback model and a job runs again later.
    if (!reserved) throw new APICallError({ message: "Adaption credit budget exceeded.", url: String(url), requestBodyValues: {}, statusCode: 503, isRetryable: true });
    const response = await fetch(url, { ...init, redirect: "error" }); // no answer: the reservation stays counted
    if (!response.ok) {
      await credits.settle(reserved, 0);
      return response;
    }
    const parsed = usage.safeParse((await response.clone().json().catch(() => null))?.usage);
    // ponytail: cached input counts at the full price, so the ledger is never below the bill.
    if (parsed.success) await credits.settle(reserved, parsed.data.prompt_tokens * inputRate + parsed.data.completion_tokens * outputRate);
    return response;
  };
}
