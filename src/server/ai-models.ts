import { getDb } from "@/db";
import type { Database } from "@/db/types";
import { createModelResolver, type AgentRole } from "@/lib/ai/models";
import { createCreditLedger, type CreditLedger } from "./ai-credits";

type Environment = Record<string, string | undefined>;

/** Room for one chat turn over HQ, Finance and Ops with the models of .env.example, also on a longer menu. */
export const TURN_CREDITS = 0.1;

/** The agents one chat turn calls, and whether another model can take over from one that is out of credits. */
export type ChatTurn = { roles: AgentRole[]; hasFallback: boolean };
export type ChatCredits = { hasRoom(turn: ChatTurn): Promise<boolean> };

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
  /** Some agent of this turn can only run on Adaption. One that has another provider, also as fallback, goes on without credits. */
  const needsAdaption = ({ roles, hasFallback }: ChatTurn) =>
    roles.some((role) => {
      const usable = [env[`AI_${role}_MODEL`], hasFallback ? env[`AI_${role}_FALLBACK_MODEL`] : undefined].flatMap((model) => model?.trim() || []);
      return usable.length > 0 && usable.every((model) => model.startsWith("adaption:"));
    });
  const chatCredits: ChatCredits = { hasRoom: async (turn) => !ledger || !needsAdaption(turn) || ledger.hasRoom() };
  return {
    resolve: createModelResolver(env, {}, ledger),
    /** For the chat only: an empty Adaption budget stops only the turns that need it. */
    chatCredits,
  };
}
