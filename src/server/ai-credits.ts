import { eq, sql } from "drizzle-orm";
import { aiCredits } from "@/db/schema";
import type { Database } from "@/db/types";
import { localDate } from "./local-time";

// The budget of a paid model provider, shared by every server instance. A model call reserves its highest expected cost
// first and is settled with the reported usage afterwards, so calls at the same time cannot spend the same credits.

/** Amounts are whole millionths of a credit: a price per million tokens times a number of tokens. */
export const MICRO = 1_000_000;

export type CreditReservation = { day: string; micro: number };
export type CreditLedger = {
  /** Counts `micro` before the request goes out. Null when the day or the whole budget has no room: do not send it. */
  reserve(micro: number): Promise<CreditReservation | null>;
  /**
   * Replaces the reservation by what the provider charged, 0 when it refused the request. Call it once. Leave it out when
   * the outcome is unknown (a timeout), then the reservation stays counted. Never throws: the answer is already paid for.
   */
  settle(reservation: CreditReservation, actualMicro: number): Promise<void>;
  /** Whether a whole chat turn still fits, to refuse it before a run is reserved. */
  hasRoom(): Promise<boolean>;
};

export type CreditLimits = {
  account: string;
  dailyCredits: number;
  totalCredits: number;
  /** What one chat turn may reserve over all its agents. */
  turnCredits: number;
};

export function createCreditLedger(getDatabase: () => Promise<Database>, limits: CreditLimits, clock = () => new Date()): CreditLedger {
  const { account } = limits;
  const [daily, total, turn] = [limits.dailyCredits, limits.totalCredits, limits.turnCredits].map((credits) => {
    if (!Number.isFinite(credits) || credits <= 0) throw new Error("AI credit limits must be positive numbers.");
    return Math.round(credits * MICRO);
  });
  const today = () => localDate(clock(), "Asia/Jakarta");
  const amount = (micro: number) => {
    if (!Number.isFinite(micro) || micro < 0) throw new Error("An AI credit amount must be zero or more.");
    return Math.ceil(micro);
  };

  return {
    async reserve(input) {
      const micro = amount(input);
      if (micro > daily || micro > total) return null; // the first row is an insert, which has no WHERE
      const db = await getDatabase();
      const usedToday = sql`case when ${aiCredits.day} < excluded.day then 0 else ${aiCredits.dailyMicro} end`;
      const [row] = await db
        .insert(aiCredits)
        .values({ account, day: today(), dailyMicro: micro, totalMicro: micro, updatedAt: clock() })
        .onConflictDoUpdate({
          target: aiCredits.account,
          set: {
            day: sql`greatest(${aiCredits.day}, excluded.day)`,
            dailyMicro: sql`${usedToday} + excluded.daily_micro`,
            totalMicro: sql`${aiCredits.totalMicro} + excluded.total_micro`,
            updatedAt: clock(),
          },
          setWhere: sql`${usedToday} + excluded.daily_micro <= ${daily} and ${aiCredits.totalMicro} + excluded.total_micro <= ${total}`,
        })
        .returning({ day: aiCredits.day });
      return row ? { day: row.day, micro } : null;
    },

    async settle(reservation, actualMicro) {
      try {
        const change = amount(actualMicro) - reservation.micro;
        if (change === 0) return;
        const db = await getDatabase();
        await db
          .update(aiCredits)
          .set({
            // A call that ends after midnight belongs to the day before, which is no longer counted.
            dailyMicro: sql`case when ${aiCredits.day} = ${reservation.day} then greatest(0, ${aiCredits.dailyMicro} + ${change}) else ${aiCredits.dailyMicro} end`,
            totalMicro: sql`greatest(0, ${aiCredits.totalMicro} + ${change})`,
            updatedAt: clock(),
          })
          .where(eq(aiCredits.account, account));
      } catch (error) {
        console.error("AI credits could not be settled; the reservation stays counted", error);
      }
    },

    async hasRoom() {
      const db = await getDatabase();
      const [row] = await db.select().from(aiCredits).where(eq(aiCredits.account, account));
      const usedToday = row && row.day >= today() ? row.dailyMicro : 0;
      return usedToday + turn <= daily && (row?.totalMicro ?? 0) + turn <= total;
    },
  };
}
