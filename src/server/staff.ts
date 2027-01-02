import { createHash, randomBytes } from "node:crypto";
import { and, asc, count, eq, gt, isNull } from "drizzle-orm";
import { memberships, outlets, staffInvites, users } from "@/db/schema";
import type { Database } from "@/db/types";
import type { StaffList } from "@/lib/staff-view";
import { writeAudit } from "./audit";
import { hashPassword, provePassword } from "./auth";
import type { IssuedSession } from "./demo";
import { ApiError, forbidden, notFound } from "./errors";
import { countNewAccount, emailTaken, readAccount } from "./register";
import { signSession, type ActorScope } from "./session";
import { isUuid } from "./validate";

// A real owner invites staff with a link. The token is random, shown once, stored as a hash, and works for one person.

const INVITE_TTL_MS = 7 * 24 * 60 * 60_000;
const MAX_STAFF = 20; // members and open invitations together

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const invalidInvite = () => new ApiError(404, "INVITE_INVALID", "Undangan ini sudah dipakai, dibatalkan, atau kedaluwarsa. Minta tautan baru ke Pemilik.");
const isOpen = (now: Date) => and(isNull(staffInvites.usedAt), gt(staffInvites.expiresAt, now));

function requireOwner(actor: ActorScope): void {
  if (actor.role !== "OWNER") throw forbidden("Hanya Pemilik yang dapat mengatur staf.");
}
function requireRealShop(actor: ActorScope): void {
  requireOwner(actor);
  if (actor.isDemo) throw forbidden("Undangan staf tersedia setelah kamu membuat akun.");
}

export async function listStaff(db: Database, actor: ActorScope, now = new Date()): Promise<StaffList> {
  requireOwner(actor);
  if (actor.isDemo) return { items: [], invites: [] }; // the staff of a demo is a stand-in without an address
  const items = await db.select({ id: memberships.id, name: users.name, email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.outletId, actor.outletId), eq(memberships.role, "STAFF"))).orderBy(asc(users.name));
  const invites = await db.select({ id: staffInvites.id, name: staffInvites.name, expiresAt: staffInvites.expiresAt }).from(staffInvites)
    .where(and(eq(staffInvites.outletId, actor.outletId), isOpen(now))).orderBy(asc(staffInvites.createdAt));
  return { items, invites: invites.map((i) => ({ ...i, expiresAt: i.expiresAt.toISOString() })) };
}

/** The only moment the token exists in readable form is this reply. */
export async function inviteStaff(db: Database, actor: ActorScope, body: Record<string, unknown>, now = new Date()): Promise<{ id: string; token: string }> {
  requireRealShop(actor);
  const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
  if (name.length < 2 || name.length > 60) throw new ApiError(400, "INVALID_INPUT", "Isi nama stafnya, 2 sampai 60 huruf.", { fieldErrors: { name: "2 sampai 60 huruf." } });
  const token = randomBytes(32).toString("base64url");
  return db.transaction(async (tx) => {
    await tx.select({ id: outlets.id }).from(outlets).where(eq(outlets.id, actor.outletId)).for("update");
    const [members] = await tx.select({ n: count() }).from(memberships).where(and(eq(memberships.outletId, actor.outletId), eq(memberships.role, "STAFF")));
    const [open] = await tx.select({ n: count() }).from(staffInvites).where(and(eq(staffInvites.outletId, actor.outletId), isOpen(now)));
    if (members.n + open.n >= MAX_STAFF) throw new ApiError(422, "TOO_MANY_STAFF", `Maksimal ${MAX_STAFF} staf dan undangan.`);
    const [saved] = await tx.insert(staffInvites).values({ outletId: actor.outletId, name, tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + INVITE_TTL_MS), createdAt: now }).returning({ id: staffInvites.id });
    await writeAudit(tx, { actor, action: "STAFF_INVITED", entityType: "staff_invite", entityId: saved.id, payload: { name } });
    return { id: saved.id, token };
  });
}

export async function cancelInvite(db: Database, actor: ActorScope, id: string): Promise<{ id: string }> {
  requireRealShop(actor);
  return db.transaction(async (tx) => {
    const [gone] = isUuid(id) ? await tx.delete(staffInvites).where(and(eq(staffInvites.id, id), eq(staffInvites.outletId, actor.outletId), isNull(staffInvites.usedAt))).returning({ name: staffInvites.name }) : [];
    if (!gone) throw notFound("Undangan");
    await writeAudit(tx, { actor, action: "STAFF_INVITE_CANCELLED", entityType: "staff_invite", entityId: id, payload: { name: gone.name } });
    return { id };
  });
}

/** Ends the access at once: every request reads the membership again, so an open session stops working too. */
export async function removeStaff(db: Database, actor: ActorScope, id: string): Promise<{ id: string }> {
  requireRealShop(actor);
  return db.transaction(async (tx) => {
    const [gone] = isUuid(id) ? await tx.delete(memberships).where(and(eq(memberships.id, id), eq(memberships.outletId, actor.outletId), eq(memberships.role, "STAFF"))).returning({ userId: memberships.userId }) : [];
    if (!gone) throw notFound("Staf");
    const [user] = await tx.select({ name: users.name }).from(users).where(eq(users.id, gone.userId));
    await writeAudit(tx, { actor, action: "STAFF_REMOVED", entityType: "user", entityId: gone.userId, payload: { name: user.name } });
    return { id };
  });
}

async function findInvite(db: Pick<Database, "select">, token: unknown, now: Date) {
  if (typeof token !== "string" || !/^[\w-]{43}$/.test(token)) throw invalidInvite();
  const [found] = await db.select({ invite: staffInvites, outlet: outlets }).from(staffInvites).innerJoin(outlets, eq(outlets.id, staffInvites.outletId)).where(and(eq(staffInvites.tokenHash, hashToken(token)), isOpen(now)));
  if (!found) throw invalidInvite();
  return found;
}

/** Without a session: what the person who opens the link sees before making a password. */
export async function readInvite(db: Database, body: Record<string, unknown>, now = new Date()): Promise<{ name: string; businessName: string }> {
  const { invite, outlet } = await findInvite(db, body.token, now);
  return { name: invite.name, businessName: outlet.name };
}

/**
 * An address that is already known keeps its name and password: anybody can open a shop and invite any address, so
 * only its own password lets that person in. Somebody whose access was removed comes back this way.
 */
export async function acceptInvite(db: Database, request: Request, body: Record<string, unknown>, now = new Date()): Promise<IssuedSession> {
  const { invite } = await findInvite(db, body.token, now);
  const { email, password } = readAccount(body);
  await countNewAccount(db, request, now);
  const [known] = await db.select({ id: users.id, passwordHash: users.passwordHash }).from(users).where(eq(users.email, email));
  if (known) {
    const [member] = await db.select({ n: count() }).from(memberships).where(eq(memberships.userId, known.id));
    if (member.n) throw emailTaken();
    const undo = await provePassword(db, request, { email, password, stored: known.passwordHash }, now, "Email ini sudah punya akun. Masukkan password akun itu.");
    await undo();
  }
  const passwordHash = known ? known.passwordHash : hashPassword(password);
  const actor = await db.transaction(async (tx) => {
    const [open] = await tx.update(staffInvites).set({ usedAt: now }).where(and(eq(staffInvites.id, invite.id), isOpen(now))).returning({ id: staffInvites.id });
    if (!open) throw invalidInvite(); // used a moment earlier
    const [outlet] = await tx.select({ id: outlets.id, workspaceId: outlets.workspaceId }).from(outlets).where(eq(outlets.id, invite.outletId));
    let user: { id: string } | undefined;
    if (known) {
      // Locked and compared again: two invitations at once open one shop, and a password changed meanwhile counts.
      [user] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, known.id), eq(users.passwordHash, passwordHash))).for("update");
      const [member] = await tx.select({ n: count() }).from(memberships).where(eq(memberships.userId, known.id));
      if (member.n) throw emailTaken();
    } else [user] = await tx.insert(users).values({ email, name: invite.name, passwordHash }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
    if (!user) throw emailTaken(); // the same address, a moment earlier
    await tx.insert(memberships).values({ userId: user.id, workspaceId: outlet.workspaceId, outletId: outlet.id, role: "STAFF" });
    const staff = { userId: user.id, workspaceId: outlet.workspaceId, outletId: outlet.id, role: "STAFF" as const, isDemo: false };
    await writeAudit(tx, { actor: staff, action: "STAFF_JOINED", entityType: "user", entityId: user.id, payload: { name: invite.name } });
    return staff;
  });
  return { token: await signSession({ uid: actor.userId, wid: actor.workspaceId, oid: actor.outletId }), actor };
}
