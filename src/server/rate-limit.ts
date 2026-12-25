import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { rateLimits } from "@/db/schema";
import type { Tx } from "@/db/types";
import { ApiError } from "./errors";
import { secretKey, type ActorScope } from "./session";

/** PRD §7: at most 15 agent runs per hour, per session and per network address. */
export const RUN_LIMIT = 15;
export const RUN_WINDOW_MS = 60 * 60 * 1000;

/**
 * The buckets one run counts in. "Reset demo" makes a new user, so a demo also counts per address; a real account
 * only counts per person. The address is stored as a keyed hash, and is unknown on a local server.
 */
export function runBuckets(actor: ActorScope, request: Request): string[] {
  const person = `ai.run:user:${actor.userId}`;
  const address = request.headers.get("x-forwarded-for")?.split(",")[0].trim(); // set by Vercel itself, a client cannot choose it there
  if (!actor.isDemo || !address) return [person];
  return [person, `ai.run:ip:${createHmac("sha256", secretKey()).update(address).digest("hex")}`];
}

/**
 * Counts one attempt in every bucket, or throws 429 with the moment a place comes free. The caller's transaction then
 * rolls back, so a refused attempt counts nowhere. The rows stay locked until that transaction ends.
 */
export async function takeQuota(tx: Tx, buckets: string[], now: Date): Promise<void> {
  const since = now.getTime() - RUN_WINDOW_MS;
  for (const bucket of [...buckets].sort()) { // one order for everybody, so two requests never wait for each other
    const [row] = await tx
      .insert(rateLimits)
      .values({ bucket, updatedAt: now })
      .onConflictDoUpdate({ target: rateLimits.bucket, set: { updatedAt: now } })
      .returning({ hits: rateLimits.hitsJson });
    const recent = row.hits.filter((at) => Date.parse(at) > since);
    if (recent.length >= RUN_LIMIT) {
      const retryAt = new Date(Date.parse(recent[recent.length - RUN_LIMIT]) + RUN_WINDOW_MS).toISOString();
      throw new ApiError(429, "RATE_LIMITED", "Batas 15 permintaan AI per jam sudah tercapai. Coba lagi nanti.", { retryAt });
    }
    await tx.update(rateLimits).set({ hitsJson: [...recent, now.toISOString()] }).where(eq(rateLimits.bucket, bucket));
  }
}
