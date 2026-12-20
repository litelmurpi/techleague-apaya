import { z } from "zod";
import type { Role } from "../workspace-model";
import { createFixtureContext } from "./context";
import { runReadOnlyAgent, type ModelResolver, type SpecialistRole } from "./read-only";
import { createPromoSession } from "./runtime";

const specialist = z.enum(["FINANCE", "OPS", "CREATIVE"]);
const targetSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("HQ"), agents: z.array(specialist).max(0).optional() }),
  z.strictObject({ mode: z.literal("PERSONAL"), agents: z.array(specialist).length(1) }),
  z.strictObject({ mode: z.literal("MULTI_MENTION"), agents: z.array(specialist).min(2).max(3).refine(values => new Set(values).size === values.length) }),
]);

export function createLocalChatSession(readFixture: () => unknown, scope: { workspaceId: string; actorRole: Role }, resolve: ModelResolver) {
  const { workspaceId, actorRole } = scope;
  if (actorRole !== "OWNER" && actorRole !== "STAFF") throw new Error("Invalid actor role.");
  const promo = actorRole === "OWNER" ? createPromoSession(readFixture, workspaceId, resolve) : undefined;
  const recentRequests = new Map<SpecialistRole, string[]>();
  let busy = false;

  return {
    async send(message: string, target?: unknown) {
      if (busy || !message.trim() || message.length > 500) return { status: "FAILED" as const, reason: "INVALID_OR_BUSY", trace: [] };
      if (actorRole === "STAFF" && target !== undefined) return { status: "FAILED" as const, reason: "FORBIDDEN_TARGET", trace: [] };
      const parsed = targetSchema.safeParse(target ?? { mode: "HQ" });
      if (!parsed.success) return { status: "FAILED" as const, reason: "INVALID_TARGET", trace: [] };
      busy = true;
      try {
        if (actorRole === "OWNER" && parsed.data.mode === "HQ") return await promo!.start(message);
        const fixture = readFixture();
        const agents = actorRole === "STAFF" ? ["STAFF" as const] : parsed.data.agents ?? [];
        const signal = AbortSignal.timeout(45_000);
        const replies = [];
        for (const agent of agents) {
          const context = createFixtureContext(fixture, { workspaceId, actorRole, agent });
          const history = recentRequests.get(agent) ?? [];
          const result = await runReadOnlyAgent(agent, context, resolve, message, signal, history);
          if (result.status !== "FAILED") recentRequests.set(agent, [...history, message].slice(-3));
          replies.push({ agent, ...result });
          if (signal.aborted) break;
        }
        const status = replies.length !== agents.length || replies.some(reply => reply.status === "FAILED") ? "FAILED" as const
          : replies.some(reply => reply.status === "AWAITING_INPUT") ? "AWAITING_INPUT" as const : "COMPLETED" as const;
        return { status, replies, trace: replies.flatMap(reply => reply.trace) };
      } catch {
        return { status: "FAILED" as const, reason: "CONTEXT_OR_ROUTING_FAILED", trace: [] };
      } finally {
        busy = false;
      }
    },
    async selectPrice(action: unknown) {
      if (!promo || busy) return { status: "FAILED" as const, reason: "FORBIDDEN_OR_BUSY", trace: [] };
      busy = true;
      try {
        return await promo.selectPrice(action);
      } finally {
        busy = false;
      }
    },
  };
}
