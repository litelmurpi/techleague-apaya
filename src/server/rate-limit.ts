import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { rateLimits } from "@/db/schema";
import type { Tx } from "@/db/types";
import { secretKey, type ActorScope } from "./session";

/** PRD §7: at most 15 agent runs per hour, per session and per network address. */
export const RUN_LIMIT = 15;
export const RUN_WINDOW_MS = 60 * 60 * 1000;

export const userBucket = (userId: string) => `ai.run:user:${userId}`;
/** Checks of the current password by somebody who is signed in, with the same limit and window. */
export const passwordBucket = (userId: string) => `auth.password:user:${userId}`;

/**
 * The buckets one run counts in. "Reset demo" makes a new user, so a demo also counts per address; a real account
 * only counts per person. The address is stored as a keyed hash, and is unknown on a local server.
 */
export function runBuckets(actor: ActorScope, request: Request): string[] {
  const person = userBucket(actor.userId);
  const address = request.headers.get("x-forwarded-for")?.split(",")[0].trim(); // set by Vercel itself, a client cannot choose it there
  if (!actor.isDemo || !address) return [person];
  return [person, `ai.run:ip:${createHmac("sha256", secretKey()).update(address).digest("hex")}`];
}

/**
 * Counts one attempt in every bucket and returns null. When one of them is full it counts nowhere, and returns the
 * moment there is a place in all of them. The rows stay locked until the caller's transaction ends.
 */
export async function takeQuota(tx: Tx, buckets: string[], now: Date): Promise<string | null> {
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
  const free = counted.filter((c) => c.recent.length >= RUN_LIMIT).map((c) => Date.parse(c.recent[c.recent.length - RUN_LIMIT]) + RUN_WINDOW_MS);
  if (free.length) return new Date(Math.max(...free)).toISOString();
  for (const { bucket, recent } of counted) await tx.update(rateLimits).set({ hitsJson: [...recent, now.toISOString()] }).where(eq(rateLimits.bucket, bucket));
  return null;
}
