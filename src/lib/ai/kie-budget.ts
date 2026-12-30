import { APICallError } from "ai";
import { z } from "zod";
import type { CreditLedger } from "@/server/ai-credits";

const tokens = z.number().int().nonnegative().safe();
const usage = z.object({
  input_tokens: tokens,
  output_tokens: tokens,
  cache_creation_input_tokens: tokens.nullish(),
  cache_read_input_tokens: tokens.nullish(),
});

/** Credits per million tokens, input and output. */
export const rates = {
  "gpt-6-2-sol": [150, 600],
  "deepseek-v4-1-flash": [24, 95],
  "gpt-5-6-luna": [25, 120],
  "claude-haiku-5-5": [12, 60],
} as const;

export type KieCredits = Pick<CreditLedger, "reserve" | "settle">;

/** Reserves the expected cost of a call before it goes out, and replaces it by the reported usage. */
export function budgetedFetch(model: string, credits: KieCredits | undefined) {
  if (!Object.hasOwn(rates, model)) throw new Error("Kie model has no configured tariff.");
  if (!credits) throw new Error("Kie needs a credit ledger.");
  const [inputRate, outputRate] = rates[model as keyof typeof rates];

  return async (url: RequestInfo | URL, init?: RequestInit) => {
    const body = String(init?.body);
    const payload = JSON.parse(body);
    if (payload.stream || payload.model !== model) throw new Error("Unsupported Kie budget request.");
    // A token is at least one byte, so the input is an upper bound. Responses has no documented output cap: 4096 is an estimate there.
    const reserved = await credits.reserve(Buffer.byteLength(body) * inputRate + (payload.max_tokens ?? 4096) * outputRate);
    // Nothing was sent. Reported like a provider that is down (503), so an agent tries its fallback model and a job runs again later.
    if (!reserved) throw new APICallError({ message: "Kie credit budget exceeded.", url: String(url), requestBodyValues: {}, statusCode: 503, isRetryable: true });
    const response = await fetch(url, { ...init, redirect: "error" }); // no answer: the reservation stays counted
    if (!response.ok) {
      await credits.settle(reserved, 0);
      return response;
    }
    const parsed = usage.safeParse((await response.clone().json().catch(() => null))?.usage);
    if (parsed.success) {
      const u = parsed.data;
      const input = u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      await credits.settle(reserved, input * inputRate + u.output_tokens * outputRate);
    }
    return response;
  };
}
