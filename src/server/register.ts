import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { memberships, outlets, users, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { writeAudit } from "./audit";
import { hashPassword } from "./auth";
import type { IssuedSession } from "./demo";
import { ApiError } from "./errors";
import { takeQuota } from "./rate-limit";
import { ensureAutomations } from "./reports";
import { secretKey, signSession } from "./session";

export const MIN_PASSWORD = 8;
export const PER_ADDRESS = 20; // new accounts per hour from one network address; people at one event share it
const PER_DEPLOYMENT = 60;

const text = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");
export const emailTaken = () => new ApiError(409, "EMAIL_TAKEN", "Email ini sudah terdaftar. Masuk dengan akun itu.", { fieldErrors: { email: "Sudah terdaftar." } });

/** The address and password of a new account, or a 400 that names what is wrong. `others` are errors found before. */
export function readAccount(body: Record<string, unknown>, others: Record<string, string> = {}): { email: string; password: string } {
  const email = text(body.email).toLowerCase(), password = typeof body.password === "string" ? body.password : "", fieldErrors = { ...others };
  if (email.length > 254 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}$/.test(email)) fieldErrors.email = "Periksa lagi alamat emailnya.";
  if (password.length < MIN_PASSWORD || password.length > 128) fieldErrors.password = `Password ${MIN_PASSWORD} sampai 128 karakter.`;
  const first = Object.values(fieldErrors)[0];
  if (first) throw new ApiError(400, "INVALID_INPUT", first, { fieldErrors });
  return { email, password };
}

/** Counted in its own transaction, so a refused attempt still counts. */
export async function countNewAccount(db: Database, request: Request, now: Date): Promise<void> {
  const address = request.headers.get("x-forwarded-for")?.split(",")[0].trim();
  const retryAt = await db.transaction(async (tx) =>
    (address ? await takeQuota(tx, [`register:ip:${createHmac("sha256", secretKey()).update(address).digest("hex")}`], now, PER_ADDRESS) : null) ?? (await takeQuota(tx, ["register:all"], now, PER_DEPLOYMENT)));
  if (retryAt) throw new ApiError(429, "RATE_LIMITED", "Terlalu banyak akun dibuat. Coba lagi dalam satu jam.", { details: { retryAt } });
}

/**
 * A real account: the person, an empty coffee shop with the default limits, and a session. Unlike a demo it does not
 * expire. The address is not confirmed yet, so nothing is ever mailed to it: report emails ask for their own code.
 */
export async function register(db: Database, request: Request, body: Record<string, unknown>, now = new Date()): Promise<IssuedSession> {
  const name = text(body.name), businessName = text(body.businessName), fieldErrors: Record<string, string> = {};
  if (name.length < 2 || name.length > 60) fieldErrors.name = "Isi namamu, 2 sampai 60 huruf.";
  if (businessName.length < 3 || businessName.length > 60) fieldErrors.businessName = "Isi nama usahanya, 3 sampai 60 huruf.";
  const { email, password } = readAccount(body, fieldErrors);
  await countNewAccount(db, request, now);
  const [known] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (known) throw emailTaken();

  const passwordHash = hashPassword(password);
  const actor = await db.transaction(async (tx) => {
    const [user] = await tx.insert(users).values({ email, name, passwordHash }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
    if (!user) throw emailTaken(); // the same address, a moment earlier
    const [workspace] = await tx.insert(workspaces).values({ name: businessName, isDemo: false }).returning({ id: workspaces.id });
    const [outlet] = await tx.insert(outlets).values({ workspaceId: workspace.id, name: businessName, businessType: "FNB" }).returning({ id: outlets.id });
    await tx.insert(memberships).values({ userId: user.id, workspaceId: workspace.id, outletId: outlet.id, role: "OWNER" });
    await ensureAutomations(tx, outlet.id, true, now);
    const owner = { userId: user.id, workspaceId: workspace.id, outletId: outlet.id, role: "OWNER" as const, isDemo: false };
    await writeAudit(tx, { actor: owner, action: "BUSINESS_CREATED", entityType: "outlet", entityId: outlet.id, payload: { name: businessName } });
    return owner;
  });
  return { token: await signSession({ uid: actor.userId, wid: actor.workspaceId, oid: actor.outletId }), actor };
}
