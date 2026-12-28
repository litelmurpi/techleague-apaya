import { SignJWT, jwtVerify } from "jose";
import { and, eq } from "drizzle-orm";
import { memberships, users, workspaces } from "@/db/schema";
import type { Executor } from "@/db/types";
import { unauthenticated } from "./errors";

export type Role = "OWNER" | "STAFF";

/** Trusted identity for one request. Always derived from the signed cookie plus a live membership lookup. */
export type ActorScope = {
  userId: string;
  workspaceId: string;
  outletId: string;
  role: Role;
  isDemo: boolean;
};

export const SESSION_COOKIE = "aihq_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24;

const DEV_FALLBACK_SECRET = "dev-only-insecure-session-secret-change-me";

export function secretKey(): Uint8Array {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === "production") throw new Error("SESSION_SECRET environment variable is not set");
    return new TextEncoder().encode(DEV_FALLBACK_SECRET);
  }
  if (secret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  return new TextEncoder().encode(secret);
}

/** `sv` is the session version of the user. Tokens from before it existed count as 1. */
type SessionClaims = { uid: string; wid: string; oid: string; sv?: number };

/** The token carries only who and where. Role and demo status are re-read from the database on every request. */
export async function signSession(claims: SessionClaims, nowMs = Date.now()): Promise<string> {
  return new SignJWT({ wid: claims.wid, oid: claims.oid, sv: claims.sv ?? 1 })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.uid)
    .setIssuedAt(Math.floor(nowMs / 1000))
    .setExpirationTime(Math.floor(nowMs / 1000) + SESSION_TTL_SECONDS)
    .sign(secretKey());
}

export async function verifySession(token: string): Promise<SessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey(), { algorithms: ["HS256"] });
    if (typeof payload.sub !== "string" || typeof payload.wid !== "string" || typeof payload.oid !== "string") return null;
    return { uid: payload.sub, wid: payload.wid, oid: payload.oid, sv: typeof payload.sv === "number" ? payload.sv : 1 };
  } catch {
    return null;
  }
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

export function sessionCookieHeader(token: string): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secure}`;
}

export function clearSessionCookieHeader(): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

/**
 * Resolves the caller or throws 401. The outlet in the token is a selector, never authority: the membership
 * must still exist, an expired demo workspace no longer authenticates, and a new password ends the older sessions.
 */
export async function resolveActor(db: Executor, request: Request, now = new Date()): Promise<ActorScope> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) throw unauthenticated();
  const claims = await verifySession(token);
  if (!claims) throw unauthenticated();

  const [row] = await db
    .select({ role: memberships.role, isDemo: workspaces.isDemo, expiresAt: workspaces.expiresAt })
    .from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(users.sessionVersion, claims.sv ?? 1),
        eq(memberships.userId, claims.uid),
        eq(memberships.workspaceId, claims.wid),
        eq(memberships.outletId, claims.oid)
      )
    );
  if (!row) throw unauthenticated();
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) throw unauthenticated();
  if (row.role !== "OWNER" && row.role !== "STAFF") throw unauthenticated();

  return { userId: claims.uid, workspaceId: claims.wid, outletId: claims.oid, role: row.role, isDemo: row.isDemo };
}
