import { getDb } from "@/db";
import type { Database } from "@/db/types";
import { createModelResolver } from "@/lib/ai/models";
import { createCreditLedger, type CreditLedger } from "./ai-credits";

type Environment = Record<string, string | undefined>;

/** Room for one chat turn over HQ, Finance and Ops. A promo on the example menu reserves 3.83; the rest is for a longer menu (about 8 KB more for HQ). */
export const TURN_CREDITS = 5.1;

/** The models of this server with the budget of the paid ones. Chat and cron workers use this, so they share one budget. */
export function createServerModels(env: Environment = process.env, getDatabase: () => Promise<Database> = getDb, clock = () => new Date()) {
  let ledger: CreditLedger | undefined;
  try {
    ledger = createCreditLedger(
      getDatabase,
      { account: "kie:default", dailyCredits: Number(env.KIE_DAILY_CREDITS || 20), totalCredits: Number(env.KIE_TOTAL_CREDITS || 600), turnCredits: TURN_CREDITS },
      clock
    );
  } catch (error) {
    console.error("Kie models stay off:", error); // the resolver refuses them without a ledger; other providers still work
  }
  const chatUsesKie = ["HQ", "FINANCE", "OPS", "STAFF"].some((role) => env[`AI_${role}_MODEL`]?.trim().startsWith("kie:"));
  return {
    resolve: createModelResolver(env, {}, ledger),
    /** For the chat only: an empty Kie budget must not stop a chat that runs on another provider. */
    chatCredits: chatUsesKie ? ledger : undefined,
  };
}
