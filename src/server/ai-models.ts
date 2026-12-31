import { getDb } from "@/db";
import type { Database } from "@/db/types";
import { createModelResolver } from "@/lib/ai/models";
import { createCreditLedger, type CreditLedger } from "./ai-credits";

type Environment = Record<string, string | undefined>;

/** Room for one chat turn over HQ, Finance and Ops with the models of .env.example, also on a longer menu. */
export const TURN_CREDITS = 0.1;

/** The models of this server with the budget of the paid ones. Chat and cron workers use this, so they share one budget. */
export function createServerModels(env: Environment = process.env, getDatabase: () => Promise<Database> = getDb, clock = () => new Date()) {
  let ledger: CreditLedger | undefined;
  try {
    ledger = createCreditLedger(
      getDatabase,
      { account: "adaption:default", dailyCredits: Number(env.ADAPTION_DAILY_CREDITS || 1), totalCredits: Number(env.ADAPTION_TOTAL_CREDITS || 10), turnCredits: TURN_CREDITS },
      clock
    );
  } catch (error) {
    console.error("Adaption models stay off:", error); // the resolver refuses them without a ledger; other providers still work
  }
  const chatUsesAdaption = ["HQ", "FINANCE", "OPS", "STAFF"].some((role) => env[`AI_${role}_MODEL`]?.trim().startsWith("adaption:"));
  return {
    resolve: createModelResolver(env, {}, ledger),
    /** For the chat only: an empty Adaption budget must not stop a chat that runs on another provider. */
    chatCredits: chatUsesAdaption ? ledger : undefined,
  };
}
