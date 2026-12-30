import { auditEvents } from "@/db/schema";
import type { Executor } from "@/db/types";
import type { ActorScope } from "./session";

export type AuditInput = {
  /** SYSTEM = a schedule did it, nobody was signed in. */
  actor: Pick<ActorScope, "userId" | "role" | "outletId"> | { userId: null; role: "SYSTEM"; outletId: string };
  action: string;
  entityType: string;
  entityId: string;
  /** Free-form, human readable. Never put secrets in here. */
  payload?: Record<string, unknown>;
};

/** Append-only. Callers inside a transaction pass the `tx` so the audit row commits or rolls back with the change. */
export async function writeAudit(ex: Executor, input: AuditInput): Promise<void> {
  await ex.insert(auditEvents).values({
    outletId: input.actor.outletId,
    actorId: input.actor.userId,
    actorRole: input.actor.role,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    payloadJson: input.payload ?? null,
  });
}
