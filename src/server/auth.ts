import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { memberships, users, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { ApiError } from "./errors";
import { takeLogin } from "./rate-limit";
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

const invalidLogin = (message = "Email atau kata sandi salah.") => new ApiError(401, "INVALID_CREDENTIALS", message);

/** Checks a password under the limit on wrong ones. Throws, or returns `undo`, which stops counting a right one. */
export async function provePassword(
  db: Database,
  request: Request,
  input: { email: string; password: string; stored?: string },
  now: Date,
  message?: string
): Promise<() => Promise<void>> {
  const attempt = await takeLogin(db, request, input.email, now);
  if ("retryAt" in attempt) throw new ApiError(429, "RATE_LIMITED", "Terlalu banyak percobaan masuk. Coba lagi nanti.", { details: attempt });
  if (!verifyPassword(input.password, input.stored ?? DUMMY_HASH)) throw invalidLogin(message);
  return attempt.undo;
}

/** Password login for real (non-demo) accounts, with a limit on wrong passwords (`takeLogin`). Picks the user's first membership unless `outletId` is given. */
export async function login(
  db: Database,
  request: Request,
  input: { email: string; password: string; outletId?: string },
  now = new Date()
): Promise<IssuedSession> {
  const email = input.email.trim().toLowerCase();
  const [user] = await db.select().from(users).where(eq(users.email, email));
  const undo = await provePassword(db, request, { email, password: input.password, stored: user?.passwordHash }, now);
  if (!user) throw invalidLogin();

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
  await undo();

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
