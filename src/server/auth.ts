import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { memberships, users, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { ApiError } from "./errors";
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
  const token = await signSession({ uid: user.id, wid: m.workspaceId, oid: m.outletId });
  return { token, actor };
}
