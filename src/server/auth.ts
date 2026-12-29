import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { memberships, users, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { writeAudit } from "./audit";
import { invalid, textField } from "./business-data";
import { ApiError, forbidden, unauthenticated } from "./errors";
import { passwordBucket, takeQuota } from "./rate-limit";
import { signSession, type ActorScope } from "./session";
import type { IssuedSession } from "./demo";

const SCRYPT_N = 16384;
const KEY_LEN = 32;

/** Format: scrypt$N$saltHex$hashHex. Demo accounts store "!" and can never match. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEY_LEN, { N: SCRYPT_N });
  return `scrypt$${SCRYPT_N}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, n, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !n || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length, { N: Number(n) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// A throwaway hash so unknown emails cost the same as wrong passwords.
const DUMMY_HASH = hashPassword("not-a-real-password");

const invalidLogin = () => new ApiError(401, "INVALID_CREDENTIALS", "Email atau kata sandi salah.");

/** Password login for real (non-demo) accounts. Picks the user's first membership unless `outletId` is given. */
export async function login(
  db: Database,
  input: { email: string; password: string; outletId?: string }
): Promise<IssuedSession> {
  const [user] = await db.select().from(users).where(eq(users.email, input.email.trim().toLowerCase()));
  const ok = verifyPassword(input.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) throw invalidLogin();

  const rows = await db
    .select({
      workspaceId: memberships.workspaceId,
      outletId: memberships.outletId,
      role: memberships.role,
      isDemo: workspaces.isDemo,
    })
    .from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .where(
      input.outletId
        ? and(eq(memberships.userId, user.id), eq(memberships.outletId, input.outletId))
        : eq(memberships.userId, user.id)
    );
  const m = rows[0];
  if (!m || (m.role !== "OWNER" && m.role !== "STAFF")) throw invalidLogin();

  const actor: ActorScope = {
    userId: user.id,
    workspaceId: m.workspaceId,
    outletId: m.outletId,
    role: m.role,
    isDemo: m.isDemo,
  };
  const token = await signSession({ uid: user.id, wid: m.workspaceId, oid: m.outletId, sv: user.sessionVersion });
  return { token, actor };
}

// ---------------------------------------------------------------------------
// The signed-in person's own account. Demo users share made-up accounts without a password, so they have none of this.
// ---------------------------------------------------------------------------

type Body = Record<string, unknown>;
export type Account = { name: string; email: string };
export const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function getAccount(db: Database, actor: ActorScope): Promise<Account | null> {
  if (actor.isDemo) return null;
  const [user] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, actor.userId));
  return user ?? null;
}

const emailTaken = () => new ApiError(409, "EMAIL_TAKEN", "Email ini sudah dipakai akun lain.", { fieldErrors: { email: "Pakai email lain." } });

/** Throws unless `password` is the current one. Every check counts, and the count stays when the check fails. */
async function requireCurrentPassword(db: Database, actor: ActorScope, password: unknown, now: Date) {
  if (typeof password !== "string" || !password) throw invalid("currentPassword", "Masukkan password sekarang.");
  const retryAt = await db.transaction((tx) => takeQuota(tx, [passwordBucket(actor.userId)], now));
  if (retryAt) throw new ApiError(429, "RATE_LIMITED", "Terlalu banyak percobaan password. Coba lagi nanti.", { details: { retryAt } });
  const [user] = await db.select().from(users).where(eq(users.id, actor.userId));
  if (!user) throw unauthenticated();
  // Not 401: the session itself is still good.
  if (!verifyPassword(password, user.passwordHash)) throw new ApiError(422, "WRONG_PASSWORD", "Password sekarang salah.", { fieldErrors: { currentPassword: "Password sekarang salah." } });
  return user;
}

/** Name and email of the caller. Only the fields that are sent are written; another email needs the current password. */
export async function updateProfile(db: Database, actor: ActorScope, body: Body, now = new Date()): Promise<Account> {
  const account = await getAccount(db, actor);
  if (!account) throw forbidden("Akun demo tidak punya profil yang bisa diubah.");
  const name = body.name === undefined ? undefined : textField(body, "name", "Nama", 2, 60);
  const email = body.email === undefined ? undefined : typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email !== undefined && (email.length > 120 || !EMAIL.test(email))) throw invalid("email", "Periksa lagi alamat emailnya.");
  let checked: { sessionVersion: number } | undefined;
  if (email !== undefined && email !== account.email) {
    checked = await requireCurrentPassword(db, actor, body.currentPassword, now);
    const [other] = await db.select({ id: users.id }).from(users).where(and(eq(users.email, email), ne(users.id, actor.userId)));
    if (other) throw emailTaken();
  }
  return db.transaction(async (tx) => {
    // Compared with the locked row: another request may have saved since the reads above.
    const [before] = await tx.select().from(users).where(eq(users.id, actor.userId)).for("update");
    if (!before) throw unauthenticated();
    const set = { ...(name !== undefined && name !== before.name ? { name } : {}), ...(email !== undefined && email !== before.email ? { email } : {}) };
    const changed = [...(set.name ? ["nama"] : []), ...(set.email ? ["email"] : [])];
    if (changed.length === 0) return { name: before.name, email: before.email };
    if (set.email && checked?.sessionVersion !== before.sessionVersion) throw new ApiError(409, "VERSION_CONFLICT", "Akun ini baru saja diubah dari tempat lain. Muat ulang halaman, lalu coba lagi.");
    const [saved] = await tx.update(users).set(set).where(eq(users.id, actor.userId)).returning({ name: users.name, email: users.email });
    // The owner reads this log, so it names the fields and not the address.
    await writeAudit(tx, { actor, action: "PROFILE_UPDATED", entityType: "user", entityId: actor.userId, payload: { changes: changed } });
    return saved;
  }).catch((error: unknown) => {
    const code = (error as { code?: string; cause?: { code?: string } })?.code ?? (error as { cause?: { code?: string } })?.cause?.code;
    throw code === "23505" ? emailTaken() : error; // somebody took it between the check and the write
  });
}

/** Sets a new password. Every other session of this user ends; the caller gets a new one. */
export async function changePassword(db: Database, actor: ActorScope, body: Body, now = new Date()): Promise<IssuedSession> {
  if (actor.isDemo) throw forbidden("Akun demo tidak punya password.");
  const next = body.newPassword;
  if (typeof next !== "string" || next.length < MIN_PASSWORD || next.length > MAX_PASSWORD) {
    throw invalid("newPassword", `Password baru harus ${MIN_PASSWORD} sampai ${MAX_PASSWORD} karakter.`);
  }
  if (next === body.currentPassword) throw invalid("newPassword", "Password baru harus berbeda dari yang sekarang.");
  const user = await requireCurrentPassword(db, actor, body.currentPassword, now);
  const sv = user.sessionVersion + 1;
  await db.transaction(async (tx) => {
    const saved = await tx
      .update(users)
      .set({ passwordHash: hashPassword(next), sessionVersion: sv })
      .where(and(eq(users.id, user.id), eq(users.sessionVersion, user.sessionVersion)))
      .returning({ id: users.id });
    if (saved.length === 0) throw new ApiError(409, "VERSION_CONFLICT", "Password baru saja diganti dari tempat lain. Masuk lagi.");
    await writeAudit(tx, { actor, action: "PASSWORD_CHANGED", entityType: "user", entityId: user.id });
  });
  return { token: await signSession({ uid: user.id, wid: actor.workspaceId, oid: actor.outletId, sv }), actor };
}
