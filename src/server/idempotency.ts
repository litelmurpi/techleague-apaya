import { and, eq } from "drizzle-orm";
import { idempotencyRecords } from "@/db/schema";
import type { Tx } from "@/db/types";
import { idempotencyConflict } from "./validate";

export type IdempotentRequest = { scope: string; key: string; requestHash: string };

/**
 * The stored answer for this key, or null when the request is new. The same key with other content is 409.
 * Call it under the outlet lock, so two copies of a request cannot both find nothing.
 */
export async function findReplay<T>(tx: Tx, outletId: string, request: IdempotentRequest): Promise<T | null> {
  const [row] = await tx
    .select()
    .from(idempotencyRecords)
    .where(and(eq(idempotencyRecords.outletId, outletId), eq(idempotencyRecords.scope, request.scope), eq(idempotencyRecords.key, request.key)));
  if (!row) return null;
  if (row.requestHash !== request.requestHash) throw idempotencyConflict();
  return row.responseJson as T;
}

/** Stores the answer in the transaction of the write itself: both are kept or neither. */
export async function saveReplay(tx: Tx, outletId: string, request: IdempotentRequest, response: unknown, now: Date): Promise<void> {
  await tx.insert(idempotencyRecords).values({ outletId, ...request, responseJson: response, createdAt: now });
}
