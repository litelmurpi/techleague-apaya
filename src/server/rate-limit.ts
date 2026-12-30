import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { rateLimits } from "@/db/schema";
import type { Database, Tx } from "@/db/types";
import { secretKey, type ActorScope } from "./session";

/** PRD §7: at most 15 agent runs per hour, per session and per network address. */
export const RUN_LIMIT = 15;
export const RUN_WINDOW_MS = 60 * 60 * 1000;

export const userBucket = (userId: string) => `ai.run:user:${userId}`;

/**
 * The buckets one run counts in. "Reset demo" makes a new user, so a demo also counts per address; a real account
 * only counts per person. The address is stored as a keyed hash, and is unknown on a local server.
 */
export function runBuckets(actor: ActorScope, request: Request): string[] {
  const person = userBucket(actor.userId);
  const address = addressOf(request);
  if (!actor.isDemo || !address) return [person];
  return [person, `ai.run:ip:${keyed(address)}`];
}

/** Set by Vercel itself, a client cannot choose it there. */
const addressOf = (request: Request) => request.headers.get("x-forwarded-for")?.split(",")[0].trim();
const keyed = (value: string) => createHmac("sha256", secretKey()).update(value).digest("hex");

/** Wrong passwords for one email per hour from every address together. Well above RUN_LIMIT, so one stranger cannot lock the owner out. */
export const LOGIN_EMAIL_LIMIT = 100;

/**
 * Counts one login attempt, before the password is checked, so attempts at the same time cannot pass the limit.
 * Returns when to try again, or `undo` for a login that turned out right: only wrong ones stay counted.
 */
export async function takeLogin(db: Database, request: Request, email: string, now: Date): Promise<{ retryAt: string } | { undo: () => Promise<void> }> {
  const byAddress = `auth.login:ip:${keyed(addressOf(request) ?? "unknown")}`;
  const byEmail = `auth.login:email:${keyed(email)}`;
  // The address first: when it is full, made-up emails leave no rows behind.
  const retryAt = await db.transaction(async (tx) => (await takeQuota(tx, [byAddress], now)) ?? takeQuota(tx, [byEmail], now, LOGIN_EMAIL_LIMIT));
  if (retryAt) return { retryAt };
  return {
    undo: () =>
      db.transaction(async (tx) => {
        for (const bucket of [byAddress, byEmail]) {
          const [row] = await tx.select({ hits: rateLimits.hitsJson }).from(rateLimits).where(eq(rateLimits.bucket, bucket)).for("update");
          const at = row?.hits.indexOf(now.toISOString()) ?? -1;
          if (at >= 0) await tx.update(rateLimits).set({ hitsJson: row.hits.toSpliced(at, 1) }).where(eq(rateLimits.bucket, bucket));
        }
      }),
  };
}

/**
 * Counts one attempt in every bucket and returns null. When one of them is full it counts nowhere, and returns the
 * moment there is a place in all of them. The rows stay locked until the caller's transaction ends.
 */
export async function takeQuota(tx: Tx, buckets: string[], now: Date, limit = RUN_LIMIT): Promise<string | null> {
  const since = now.getTime() - RUN_WINDOW_MS;
  const counted: { bucket: string; recent: string[] }[] = [];
  for (const bucket of [...buckets].sort()) { // one order for everybody, so two requests never wait for each other
    const [row] = await tx
      .insert(rateLimits)
      .values({ bucket, updatedAt: now })
      .onConflictDoUpdate({ target: rateLimits.bucket, set: { updatedAt: now } })
      .returning({ hits: rateLimits.hitsJson });
    counted.push({ bucket, recent: row.hits.filter((at) => Date.parse(at) > since) });
  }
  const free = counted.filter((c) => c.recent.length >= limit).map((c) => Date.parse(c.recent[c.recent.length - limit]) + RUN_WINDOW_MS);
  if (free.length) return new Date(Math.max(...free)).toISOString();
  for (const { bucket, recent } of counted) await tx.update(rateLimits).set({ hitsJson: [...recent, now.toISOString()] }).where(eq(rateLimits.bucket, bucket));
  return null;
}
