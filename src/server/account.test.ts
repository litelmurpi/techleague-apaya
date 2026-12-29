import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { insertPreset } from "@/db/presets";
import { auditEvents, memberships, outlets, users } from "@/db/schema";
import type { Database } from "@/db/types";
import { hashPassword, updateProfile } from "./auth";
import { createHandlers } from "./handlers";
import { RUN_LIMIT } from "./rate-limit";

// The signed-in person's own account, and the name of their business (review of PR #34).

let db: Database;
let h: ReturnType<typeof createHandlers>;
beforeAll(async () => {
  db = await createPgliteDb();
  h = createHandlers(async () => db);
});

type Handler = (r: Request) => Promise<Response>;
const PASSWORD = "uji-lama-123";

/** One browser: it keeps the cookie the server sets. */
function browser() {
  let cookie = "";
  // Response bodies are asserted field by field, so they are typed loosely on purpose.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return async (handler: Handler, body?: unknown): Promise<{ status: number; data?: any; error?: any }> => {
    const res = await handler(new Request("http://localhost/api", {
      method: body === undefined ? "GET" : "POST",
      headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return { status: res.status, ...(await res.json()) };
  };
}

let next = 0;
async function realBusiness() {
  const n = ++next;
  const { workspaceId, outletId } = await insertPreset(db, "kedai-kopi-senja", { isDemo: false });
  const [owner, staff] = await db.insert(users).values([
    { email: `owner${n}@kedai.test`, name: "Rani", passwordHash: hashPassword(PASSWORD) },
    { email: `staf${n}@kedai.test`, name: "Dimas", passwordHash: hashPassword(PASSWORD) },
  ]).returning();
  await db.insert(memberships).values([
    { userId: owner.id, workspaceId, outletId, role: "OWNER" },
    { userId: staff.id, workspaceId, outletId, role: "STAFF" },
  ]);
  const signIn = async (email: string, password = PASSWORD) => {
    const call = browser();
    return { call, status: (await call(h.authLogin, { email, password })).status };
  };
  return { owner, staff, outletId, signIn };
}

describe("PATCH /api/auth/profile", () => {
  it("changes the name, and the email only with the current password", async () => {
    const { owner, staff, outletId, signIn } = await realBusiness();
    const { call } = await signIn(owner.email);
    expect((await call(h.sessionGet)).data.account).toEqual({ name: "Rani", email: owner.email });
    expect(await call(h.profileUpdate, { name: "  Rani   Putri " })).toMatchObject({ status: 200, data: { name: "Rani Putri", email: owner.email } });

    const email = "rani.baru@kedai.test";
    expect(await call(h.profileUpdate, { email })).toMatchObject({ status: 400, error: { fieldErrors: { currentPassword: expect.any(String) } } });
    expect(await call(h.profileUpdate, { email, currentPassword: "salah" })).toMatchObject({ status: 422, error: { code: "WRONG_PASSWORD" } });
    expect(await call(h.profileUpdate, { email: staff.email.toUpperCase(), currentPassword: PASSWORD })).toMatchObject({ status: 409, error: { code: "EMAIL_TAKEN" } });
    expect((await call(h.sessionGet)).data.account.email).toBe(owner.email);
    expect(await call(h.profileUpdate, { email: ` ${email.toUpperCase()} `, currentPassword: PASSWORD })).toMatchObject({ status: 200, data: { email } });
    expect((await signIn(owner.email)).status).toBe(401);
    expect((await signIn(email)).status).toBe(200);

    const log = JSON.stringify(await db.select().from(auditEvents).where(eq(auditEvents.outletId, outletId)));
    expect(log).toContain("PROFILE_UPDATED");
    expect(log).not.toContain(email);
  });

  it("writes only the fields that were sent, also when another change is saved in between", async () => {
    const { owner } = await realBusiness();
    const [m] = await db.select().from(memberships).where(eq(memberships.userId, owner.id));
    const actor = { userId: owner.id, workspaceId: m.workspaceId, outletId: m.outletId, role: "OWNER" as const, isDemo: false };
    const stored = async () => (await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, owner.id)))[0];
    /** The database, with `first` saved between the reads of a request and its transaction. */
    const after = (first: () => Promise<unknown>) => {
      let waiting = true;
      return new Proxy(db, {
        get(target, key) {
          const value = Reflect.get(target, key);
          if (key !== "transaction") return typeof value === "function" ? value.bind(target) : value;
          return async (run: Parameters<Database["transaction"]>[0]) => {
            if (waiting) { waiting = false; await first(); }
            return target.transaction(run);
          };
        },
      });
    };
    const email = `pindah-${owner.email}`;
    const moved = () => updateProfile(db, actor, { email, currentPassword: PASSWORD });
    expect(await updateProfile(after(moved), actor, { name: "Rani Putri" })).toEqual({ name: "Rani Putri", email });
    expect(await stored()).toEqual({ name: "Rani Putri", email });

    // An old page sends the address it knows. That is no longer the current one, and nobody typed a password for it.
    const again = `lagi-${owner.email}`;
    const movedAgain = () => updateProfile(db, actor, { email: again, currentPassword: PASSWORD });
    await expect(updateProfile(after(movedAgain), actor, { name: "Nama Lama", email })).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });
    expect(await stored()).toEqual({ name: "Rani Putri", email: again });
  });

  it("refuses bad input and somebody who is not signed in", async () => {
    const { staff, signIn } = await realBusiness();
    const { call } = await signIn(staff.email); // staff have a profile too
    for (const body of [{ name: "R" }, { name: "x".repeat(61) }, { name: 5 }, { email: "bukan-email" }, { email: null }]) {
      expect((await call(h.profileUpdate, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await browser()(h.profileUpdate, { name: "Tamu" })).status).toBe(401);
  });
});

describe("POST /api/auth/password", () => {
  it("ends the other sessions of this person, and nobody else's", async () => {
    const { owner, staff, signIn } = await realBusiness();
    const [here, elsewhere, colleague] = [await signIn(owner.email), await signIn(owner.email), await signIn(staff.email)];
    const newPassword = "uji-baru-456";
    expect(await here.call(h.passwordChange, { currentPassword: "salah", newPassword })).toMatchObject({ status: 422, error: { code: "WRONG_PASSWORD" } });
    expect((await elsewhere.call(h.sessionGet)).status).toBe(200);

    const changed = await here.call(h.passwordChange, { currentPassword: PASSWORD, newPassword });
    expect(changed).toMatchObject({ status: 200, data: { actor: { userId: owner.id } } });
    expect(JSON.stringify(changed)).not.toMatch(/scrypt|uji-/);
    expect((await here.call(h.sessionGet)).status).toBe(200);
    expect((await elsewhere.call(h.sessionGet)).status).toBe(401);
    expect((await colleague.call(h.sessionGet)).status).toBe(200);
    expect((await signIn(owner.email)).status).toBe(401);
    expect((await signIn(owner.email, newPassword)).status).toBe(200);
  });

  it("refuses a short, long, equal or missing password", async () => {
    const { owner, signIn } = await realBusiness();
    const { call } = await signIn(owner.email);
    for (const body of [{ currentPassword: PASSWORD, newPassword: "pendek" }, { currentPassword: PASSWORD, newPassword: "x".repeat(129) }, { currentPassword: PASSWORD, newPassword: PASSWORD }, { currentPassword: PASSWORD }, { newPassword: "uji-baru-456" }]) {
      expect((await call(h.passwordChange, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await signIn(owner.email)).status).toBe(200);
  });

  it("stops guessing, also with the right password afterwards", async () => {
    const { owner, signIn } = await realBusiness();
    const { call } = await signIn(owner.email);
    for (let i = 0; i < RUN_LIMIT; i++) expect((await call(h.passwordChange, { currentPassword: `tebak-${i}`, newPassword: "uji-baru-456" })).status).toBe(422);
    expect(await call(h.passwordChange, { currentPassword: PASSWORD, newPassword: "uji-baru-456" })).toMatchObject({ status: 429, error: { code: "RATE_LIMITED" } });
    expect((await call(h.profileUpdate, { email: "lain@kedai.test", currentPassword: PASSWORD })).status).toBe(429); // one count for both
    expect((await call(h.profileUpdate, { name: "Rani P" })).status).toBe(200);
  });
});

describe("a demo account", () => {
  it("has no profile or password", async () => {
    const call = browser();
    expect((await call(h.demoCreate, {})).data.account).toBeNull();
    expect((await call(h.profileUpdate, { name: "Siapa" })).status).toBe(403);
    expect((await call(h.passwordChange, { currentPassword: "!", newPassword: "uji-baru-456" })).status).toBe(403);
  });
});

describe("PATCH /api/business", () => {
  it("renames the business the visitor made, everywhere the name is shown", async () => {
    const call = browser();
    await call(h.demoBusiness, { name: "Kopi Teras", businessType: "FNB", marginMinPct: 35, spendingLimitIdr: null });
    expect(await call(h.businessRename, { name: "Teras  Baru" })).toMatchObject({ status: 200, data: { name: "Teras Baru" } });
    expect((await call(h.sessionGet)).data).toMatchObject({ workspace: { name: "Teras Baru" }, outlet: { name: "Teras Baru" }, ownBusiness: { name: "Teras Baru" } });
    expect((await call(h.auditList)).data.items[0]).toMatchObject({ action: "BUSINESS_RENAMED" });
    expect((await call(h.businessRename, { name: "ab" })).status).toBe(400);

    await call(h.demoRole, { role: "STAFF" });
    expect((await call(h.businessRename, { name: "Punya Staf" })).status).toBe(403);
    expect((await call(h.sessionGet)).data.workspace.name).toBe("Teras Baru");
  });

  it("keeps the name of an example business, and an outlet name of its own", async () => {
    const visitor = browser();
    await visitor(h.demoCreate, {});
    expect((await visitor(h.businessRename, { name: "Kedai Lain" })).status).toBe(403);

    const { owner, outletId, signIn } = await realBusiness();
    await db.update(outlets).set({ name: "Cabang Dago" }).where(eq(outlets.id, outletId));
    const { call } = await signIn(owner.email);
    expect((await call(h.businessRename, { name: "Kedai Rani" })).status).toBe(200);
    expect((await call(h.sessionGet)).data).toMatchObject({ workspace: { name: "Kedai Rani" }, outlet: { name: "Cabang Dago" } });
  });
});
