import { and, eq, inArray, lte } from "drizzle-orm";
import { insertPreset, type PresetKey } from "@/db/presets";
import { memberships, rateLimits, users, workspaces } from "@/db/schema";
import type { Database, Executor } from "@/db/types";
import { seedDemoHistory } from "./demo-history";
import { forbidden, notFound } from "./errors";
import { RUN_WINDOW_MS } from "./rate-limit";
import { ensureAutomations } from "./reports";
import { signSession, type ActorScope, type Role } from "./session";

export const DEMO_TTL_MS = 24 * 60 * 60 * 1000;

export type IssuedSession = { token: string; actor: ActorScope };

type DemoWorkspace = { workspaceId: string; outletId: string; ownerId: string; staffId: string };

/** Demo users cannot sign in with a password: "!" never matches a scrypt hash. */
const NO_PASSWORD = "!";

async function insertDemoWorkspace(ex: Executor, presetKey: PresetKey, now: Date): Promise<DemoWorkspace> {
  const preset = await insertPreset(ex, presetKey, { isDemo: true, expiresAt: new Date(now.getTime() + DEMO_TTL_MS) });
  const tag = preset.workspaceId.slice(0, 8);
  const [owner, staff] = await ex
    .insert(users)
    .values([
      { email: `owner-${preset.workspaceId}@demo.invalid`, name: `Pemilik Demo ${tag}`, passwordHash: NO_PASSWORD },
      { email: `staff-${preset.workspaceId}@demo.invalid`, name: `Staf Demo ${tag}`, passwordHash: NO_PASSWORD },
    ])
    .returning();
  await ex.insert(memberships).values([
    { userId: owner.id, workspaceId: preset.workspaceId, outletId: preset.outletId, role: "OWNER" },
    { userId: staff.id, workspaceId: preset.workspaceId, outletId: preset.outletId, role: "STAFF" },
  ]);
  const demo = { workspaceId: preset.workspaceId, outletId: preset.outletId, ownerId: owner.id, staffId: staff.id };
  await seedDemoHistory(ex, demo, presetKey, now);
  await ensureAutomations(ex, demo.outletId, true, now);
  return demo;
}

async function issue(demo: DemoWorkspace, role: Role): Promise<IssuedSession> {
  const userId = role === "OWNER" ? demo.ownerId : demo.staffId;
  const token = await signSession({ uid: userId, wid: demo.workspaceId, oid: demo.outletId });
  return { token, actor: { userId, workspaceId: demo.workspaceId, outletId: demo.outletId, role, isDemo: true } };
}

/** "Coba Demo": a fresh, isolated workspace cloned from a preset. The caller starts as its OWNER. */
export async function createDemoSession(db: Database, presetKey: PresetKey, now = new Date()): Promise<IssuedSession> {
  const demo = await db.transaction((tx) => insertDemoWorkspace(tx, presetKey, now));
  return issue(demo, "OWNER");
}

/** Demo only: flip between the workspace's OWNER and STAFF users to show server-side role enforcement. */
export async function switchDemoRole(db: Database, actor: ActorScope, role: Role): Promise<IssuedSession> {
  if (!actor.isDemo) throw forbidden("Ganti peran hanya tersedia di sesi demo.");
  const rows = await db
    .select({ userId: memberships.userId, role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.workspaceId, actor.workspaceId), eq(memberships.outletId, actor.outletId)));
  const target = rows.find((r) => r.role === role);
  if (!target) throw notFound("Pengguna demo");
  const token = await signSession({ uid: target.userId, wid: actor.workspaceId, oid: actor.outletId });
  return { token, actor: { ...actor, userId: target.userId, role } };
}

async function deleteWorkspaces(ex: Executor, workspaceIds: string[]): Promise<void> {
  if (workspaceIds.length === 0) return;
  const members = await ex
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(inArray(memberships.workspaceId, workspaceIds));
  await ex.delete(workspaces).where(inArray(workspaces.id, workspaceIds)); // cascades outlets, catalog, drafts, POs, audit
  const userIds = [...new Set(members.map((m) => m.userId))];
  if (userIds.length > 0) await ex.delete(users).where(inArray(users.id, userIds));
}

/** "Reset Demo": drops only the caller's workspace and clones a fresh one from the same preset. */
export async function resetDemo(db: Database, actor: ActorScope, now = new Date()): Promise<IssuedSession> {
  if (!actor.isDemo) throw forbidden("Reset hanya tersedia di sesi demo.");
  const fresh = await db.transaction(async (tx) => {
    const [ws] = await tx
      .select({ presetKey: workspaces.presetKey, isDemo: workspaces.isDemo })
      .from(workspaces)
      .where(eq(workspaces.id, actor.workspaceId));
    if (!ws || !ws.isDemo || !ws.presetKey) throw notFound("Workspace demo");
    await deleteWorkspaces(tx, [actor.workspaceId]);
    return insertDemoWorkspace(tx, ws.presetKey as PresetKey, now);
  });
  return issue(fresh, actor.role);
}

/** Housekeeping for demo workspaces older than their TTL (PRD §7). Safe to run from a cron route. */
export async function purgeExpiredDemos(db: Database, now = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const expired = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(and(eq(workspaces.isDemo, true), lte(workspaces.expiresAt, now)));
    await deleteWorkspaces(tx, expired.map((w) => w.id));
    await tx.delete(rateLimits).where(lte(rateLimits.updatedAt, new Date(now.getTime() - RUN_WINDOW_MS)));
    return expired.length;
  });
}
