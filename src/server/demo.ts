import { and, asc, eq, gt, inArray, lte, notExists } from "drizzle-orm";
import { OWN_BUSINESS, insertPreset, type PresetKey } from "@/db/presets";
import { memberships, outlets, rateLimits, users, workspaces } from "@/db/schema";
import type { Database, Executor, Tx } from "@/db/types";
import { writeAudit } from "./audit";
import type { NewBusiness } from "./business-data";
import { seedDemoHistory } from "./demo-history";
import { ApiError, forbidden, notFound } from "./errors";
import { RUN_WINDOW_MS } from "./rate-limit";
import { ensureAutomations } from "./reports";
import { signSession, type ActorScope, type Role } from "./session";

export const DEMO_TTL_MS = 24 * 60 * 60 * 1000;

export type IssuedSession = { token: string; actor: ActorScope };

type DemoUsers = { ownerId: string; staffId: string };
type DemoWorkspace = DemoUsers & { workspaceId: string; outletId: string };

/** Demo users cannot sign in with a password: "!" never matches a scrypt hash. */
const NO_PASSWORD = "!";

async function insertDemoUsers(ex: Executor, workspaceId: string): Promise<DemoUsers> {
  const tag = workspaceId.slice(0, 8);
  const [owner, staff] = await ex
    .insert(users)
    .values([
      { email: `owner-${workspaceId}@demo.invalid`, name: `Pemilik Demo ${tag}`, passwordHash: NO_PASSWORD },
      { email: `staff-${workspaceId}@demo.invalid`, name: `Staf Demo ${tag}`, passwordHash: NO_PASSWORD },
    ])
    .returning();
  return { ownerId: owner.id, staffId: staff.id };
}

/** `known`: the users of a visitor who already has another demo. Without them the workspace gets its own two. */
async function insertDemoWorkspace(ex: Executor, presetKey: PresetKey, now: Date, known?: DemoUsers): Promise<DemoWorkspace> {
  const { workspaceId, outletId } = await insertPreset(ex, presetKey, { isDemo: true, expiresAt: new Date(now.getTime() + DEMO_TTL_MS) });
  const demo = await addMembers(ex, { workspaceId, outletId }, known);
  await seedDemoHistory(ex, demo, presetKey, now);
  await ensureAutomations(ex, demo.outletId, true, now);
  return demo;
}

async function addMembers(ex: Executor, place: { workspaceId: string; outletId: string }, known?: DemoUsers): Promise<DemoWorkspace> {
  const people = known ?? (await insertDemoUsers(ex, place.workspaceId));
  await ex.insert(memberships).values([
    { userId: people.ownerId, ...place, role: "OWNER" },
    { userId: people.staffId, ...place, role: "STAFF" },
  ]);
  return { ...place, ...people };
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

/** The two users of a demo, as long as both still exist. */
async function demoUsersOf(ex: Executor, workspaceId: string): Promise<DemoUsers | undefined> {
  const rows = await ex.select({ userId: memberships.userId, role: memberships.role }).from(memberships).where(eq(memberships.workspaceId, workspaceId));
  const ownerId = rows.find((r) => r.role === "OWNER")?.userId;
  const staffId = rows.find((r) => r.role === "STAFF")?.userId;
  return ownerId && staffId ? { ownerId, staffId } : undefined;
}

/**
 * Demo only: moves the visitor to their demo of another preset, in the same role (AT-15). The first visit creates it for
 * the same two users; after that it is found again, so the business they leave keeps its plans, sales and orders.
 */
export async function switchDemoPreset(db: Database, actor: ActorScope, presetKey: PresetKey | typeof OWN_BUSINESS, now = new Date()): Promise<IssuedSession & { created: boolean }> {
  if (!actor.isDemo) throw forbidden("Kamu masih masuk dengan akun usahamu. Keluar dulu dari dashboard untuk mencoba demo.");
  const { demo, created } = await db.transaction(async (tx) => {
    const people = await lockVisitor(tx, actor);
    const found = await findDemo(tx, people.ownerId, presetKey, now);
    if (found) return { demo: { workspaceId: found.workspaceId, outletId: found.outletId, ...people }, created: false };
    if (presetKey === OWN_BUSINESS) throw notFound("Usaha buatanmu");
    return { demo: await insertDemoWorkspace(tx, presetKey, now, people), created: true };
  });
  return { ...(await issue(demo, actor.role)), created };
}

/** The two users of this visitor, locked, so a double click makes one demo. */
async function lockVisitor(tx: Tx, actor: ActorScope): Promise<DemoUsers> {
  const people = await demoUsersOf(tx, actor.workspaceId);
  if (!people) throw notFound("Pengguna demo");
  await tx.select({ id: users.id }).from(users).where(eq(users.id, people.ownerId)).for("update");
  return people;
}

/** The demo of this person with this preset, or the business they made, unless it expired. */
async function findDemo(ex: Executor, userId: string, presetKey: string, now: Date) {
  const [found] = await ex
    .select({ workspaceId: memberships.workspaceId, outletId: memberships.outletId, name: outlets.name, businessType: outlets.businessType })
    .from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .innerJoin(outlets, eq(outlets.id, memberships.outletId))
    .where(and(eq(memberships.userId, userId), eq(workspaces.presetKey, presetKey), eq(workspaces.isDemo, true), gt(workspaces.expiresAt, now)))
    .limit(1);
  return found;
}

/** The business this visitor made, for the list in the sidebar. `id` is its workspace. */
export async function findOwnBusiness(db: Database, actor: ActorScope, now = new Date()): Promise<{ id: string; name: string; businessType: string } | null> {
  const found = actor.isDemo ? await findDemo(db, actor.userId, OWN_BUSINESS, now) : undefined;
  return found ? { id: found.workspaceId, name: found.name, businessType: found.businessType } : null;
}

/**
 * "Buat usaha sendiri": an empty business with the owner's name and limits, for 24 hours like every demo. A visitor with
 * a session keeps their other businesses, one without gets a session. One per visitor; Reset demo removes it again.
 */
export async function createOwnBusiness(db: Database, actor: ActorScope | null, input: NewBusiness, now = new Date()): Promise<IssuedSession> {
  if (actor && !actor.isDemo) throw forbidden("Membuat usaha sendiri hanya tersedia di sesi demo.");
  if (actor?.role === "STAFF") throw forbidden("Hanya Pemilik yang dapat membuat usaha.");
  const demo = await db.transaction(async (tx) => {
    const people = actor ? await lockVisitor(tx, actor) : undefined;
    const known = people && (await findDemo(tx, people.ownerId, OWN_BUSINESS, now));
    if (known) throw new ApiError(409, "BUSINESS_EXISTS", `Kamu sudah punya ${known.name}. Pilih di daftar usaha, atau reset dulu untuk membuat yang baru.`);
    const [workspace] = await tx
      .insert(workspaces)
      .values({ name: input.name, isDemo: true, presetKey: OWN_BUSINESS, expiresAt: new Date(now.getTime() + DEMO_TTL_MS) })
      .returning({ id: workspaces.id });
    const [outlet] = await tx
      .insert(outlets)
      .values({
        workspaceId: workspace.id,
        name: input.name,
        businessType: input.businessType,
        marginThresholdPct: input.marginMinPct.toFixed(2),
        spendingLimitIdr: input.spendingLimitIdr,
      })
      .returning({ id: outlets.id });
    const created = await addMembers(tx, { workspaceId: workspace.id, outletId: outlet.id }, people);
    await ensureAutomations(tx, outlet.id, true, now);
    await writeAudit(tx, {
      actor: { userId: created.ownerId, role: "OWNER", outletId: outlet.id },
      action: "BUSINESS_CREATED",
      entityType: "outlet",
      entityId: outlet.id,
      payload: { name: input.name },
    });
    return created;
  });
  return issue(demo, "OWNER");
}

/** Removes a demo with everything in it, and its users when they belong to nothing else. False when it was already gone. */
async function deleteWorkspace(ex: Executor, workspaceId: string): Promise<boolean> {
  const members = await ex
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(eq(memberships.workspaceId, workspaceId));
  const gone = await ex.delete(workspaces).where(and(eq(workspaces.id, workspaceId), eq(workspaces.isDemo, true))).returning({ id: workspaces.id }); // cascades outlets, catalog, drafts, POs, audit
  const userIds = [...new Set(members.map((m) => m.userId))];
  if (gone.length === 0) return false;
  if (userIds.length > 0) {
    const elsewhere = ex.select({ id: memberships.id }).from(memberships).where(eq(memberships.userId, users.id));
    await ex.delete(users).where(and(inArray(users.id, userIds), notExists(elsewhere)));
  }
  return true;
}

/**
 * "Reset Demo": drops only the caller's workspace and clones a fresh one from the same preset. Their other businesses
 * stay. A business they made has no first state to go back to, so it is removed and the visitor is back at Kedai Kopi Senja.
 */
export async function resetDemo(db: Database, actor: ActorScope, now = new Date()): Promise<IssuedSession & { created: boolean }> {
  if (!actor.isDemo) throw forbidden("Reset hanya tersedia di sesi demo.");
  const { demo, created } = await db.transaction(async (tx) => {
    const [ws] = await tx
      .select({ presetKey: workspaces.presetKey, isDemo: workspaces.isDemo })
      .from(workspaces)
      .where(eq(workspaces.id, actor.workspaceId));
    if (!ws || !ws.isDemo || !ws.presetKey) throw notFound("Workspace demo");
    const people = await demoUsersOf(tx, actor.workspaceId);
    const isOwn = ws.presetKey === OWN_BUSINESS;
    const senja = isOwn && people ? await findDemo(tx, people.ownerId, "kedai-kopi-senja", now) : undefined;
    await deleteWorkspace(tx, actor.workspaceId);
    if (senja && people) return { demo: { workspaceId: senja.workspaceId, outletId: senja.outletId, ...people }, created: false };
    // The users outlive the workspace only when they have another demo, and then they must keep it.
    const [kept] = people ? await tx.select({ id: users.id }).from(users).where(eq(users.id, people.ownerId)) : [];
    return { demo: await insertDemoWorkspace(tx, isOwn ? "kedai-kopi-senja" : (ws.presetKey as PresetKey), now, kept ? people : undefined), created: true };
  });
  return { ...(await issue(demo, actor.role)), created };
}

/**
 * Deletes the demos past their 24 hours (PRD §7), oldest first, and quota rows that no longer count. Safe to repeat and
 * to run twice at once. Each demo is its own transaction: one that fails does not keep the others, and a run that is
 * cut off keeps what it did and leaves the rest to the next one.
 */
export async function purgeExpiredDemos(db: Database, now = new Date()): Promise<{ demosDeleted: number; failedDemos: number }> {
  const expired = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.isDemo, true), lte(workspaces.expiresAt, now)))
    .orderBy(asc(workspaces.expiresAt));
  const total = { demosDeleted: 0, failedDemos: 0 };
  for (const { id } of expired) {
    try {
      if (await db.transaction((tx) => deleteWorkspace(tx, id))) total.demosDeleted++;
    } catch (error) {
      total.failedDemos++;
      console.error("Demo cleanup failed for workspace", id, error);
    }
  }
  await db.delete(rateLimits).where(lte(rateLimits.updatedAt, new Date(now.getTime() - RUN_WINDOW_MS)));
  return total;
}
