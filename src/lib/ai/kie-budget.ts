import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { z } from "zod";

const ledger = z.object({ day: z.iso.date(), daily: z.number().nonnegative(), total: z.number().nonnegative() });
const tokens = z.number().int().nonnegative().safe();
const usage = z.object({ input_tokens: tokens, output_tokens: tokens, cache_creation_input_tokens: tokens.optional() });

export const rates = {
  "gpt-6-2-sol": [150, 600],
  "deepseek-v4-1-flash": [24, 95],
  "gpt-5-6-luna": [25, 120],
  "claude-haiku-5-5": [12, 60],
} as const;

export function budgetedFetch(model: string, env: Record<string, string | undefined>) {
  if (!Object.hasOwn(rates, model)) throw new Error("Kie model has no configured tariff.");
  const [inputRate, outputRate] = rates[model as keyof typeof rates];
  const daily = tokens.positive().parse(Number(env.KIE_DAILY_CREDITS ?? 20));
  const total = tokens.positive().parse(Number(env.KIE_TOTAL_CREDITS ?? 600));
  const file = env.KIE_BUDGET_FILE || ".kie-budget.json";
  const day = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

  function charge(date: string, delta: number, reserve: boolean) {
    // An exclusive lock protects simultaneous workers sharing this directory. A crash leaves the reservation in place.
    mkdirSync(file + ".lock");
    try {
      let state = { day: date, daily: 0, total: 0 };
      try {
        state = ledger.parse(JSON.parse(readFileSync(file, "utf8")));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (state.day < date) state = { ...state, day: date, daily: 0 };
      if (state.day === date) state.daily += delta;
      state.total += delta;
      if (reserve && (state.daily > daily * 1e6 || state.total > total * 1e6)) {
        throw new Error("Kie credit budget exceeded.");
      }
      writeFileSync(file + ".tmp", JSON.stringify(ledger.parse(state)));
      renameSync(file + ".tmp", file);
    } finally {
      rmdirSync(file + ".lock");
    }
  }

  return async (url: RequestInfo | URL, init?: RequestInit) => {
    const body = String(init?.body);
    const payload = JSON.parse(body);
    if (payload.stream || payload.model !== model) throw new Error("Unsupported Kie budget request.");
    const date = day();
    // Responses has no documented output cap. Reserve an estimate in microcredits and settle against provider usage.
    const reserved = Buffer.byteLength(body) * inputRate + (payload.max_tokens ?? 4096) * outputRate;
    charge(date, reserved, true);
    const response = await fetch(url, { ...init, redirect: "error" });
    if (response.ok) {
      const parsed = usage.safeParse((await response.clone().json()).usage);
      if (parsed.success) {
        const u = parsed.data;
        const actual = (u.input_tokens + (u.cache_creation_input_tokens ?? 0)) * inputRate + u.output_tokens * outputRate;
        charge(date, actual - reserved, false);
      }
    }
    return response;
  };
}
