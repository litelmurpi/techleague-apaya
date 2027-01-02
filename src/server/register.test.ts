import { afterEach, beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { rateLimits, users, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { login } from "./auth";
import { purgeExpiredDemos } from "./demo";
import type { ApiError } from "./errors";
import { createHandlers } from "./handlers";
import { PER_ADDRESS, register } from "./register";
import { listAutomations } from "./reports";

let db: Database;
beforeAll(async () => { db = await createPgliteDb(); }, 60_000);
afterEach(async () => { await db.delete(rateLimits); });

let n = 0;
const from = (ip?: string) => new Request("http://localhost/api/auth/register", { method: "POST", headers: ip ? { "x-forwarded-for": ip } : {} });
const valid = (x: object = {}) => ({ name: "Rina", businessName: "Kopi Rina", email: `rina${++n}@example.test`, password: "kopi-susu-1", ...x });
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: ApiError) => [e.status, e.code]);

it("makes an account that can sign in again and owns an empty shop that never expires", async () => {
  const input = valid({ email: ` Rina.${++n}@Example.test ` }), { actor } = await register(db, from(), input);
  expect(actor).toMatchObject({ role: "OWNER", isDemo: false });
  expect((await login(db, from(), { email: input.email, password: input.password })).actor).toEqual(actor);
  expect(await refusal(login(db, from(), { email: input.email, password: "salah-sekali" }))).toEqual([401, "INVALID_CREDENTIALS"]);
  const [user] = await db.select().from(users).where(eq(users.id, actor.userId));
  expect(user.passwordHash).toMatch(/^scrypt\$/);
  expect((await listAutomations(db, actor)).items).toHaveLength(2);
  await purgeExpiredDemos(db, new Date(Date.now() + 365 * 86_400_000));
  expect(await db.select().from(workspaces).where(eq(workspaces.id, actor.workspaceId))).toHaveLength(1);
});

it("refuses bad input and an address that is taken, also when two arrive at once", async () => {
  for (const x of [{ name: "R" }, { businessName: "" }, { email: "bukan" }, { password: "pendek" }, { password: "x".repeat(129) }]) expect(await refusal(register(db, from(), valid(x)))).toEqual([400, "INVALID_INPUT"]);
  const same = valid(), results = await Promise.all([refusal(register(db, from(), same)), refusal(register(db, from(), same))]);
  expect(results.filter((r) => r === null)).toHaveLength(1);
  expect(await refusal(register(db, from(), { ...same, email: same.email.toUpperCase() }))).toEqual([409, "EMAIL_TAKEN"]);
});

it("limits new accounts per network address", async () => {
  for (let i = 0; i < PER_ADDRESS; i++) await register(db, from("10.0.0.1"), valid());
  expect(await refusal(register(db, from("10.0.0.1"), valid()))).toEqual([429, "RATE_LIMITED"]);
  expect(await refusal(register(db, from("10.0.0.2"), valid()))).toBeNull();
});

it("signs the new owner in over HTTP and keeps the demo tools away from a real account", async () => {
  const h = createHandlers(async () => db), post = (path: string, body: object, cookie = "") => new Request(`http://localhost${path}`, { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost", cookie }, body: JSON.stringify(body) });
  const res = await h.authRegister(post("/api/auth/register", valid()));
  expect(res.status).toBe(200);
  expect((await res.json()).data).toMatchObject({ isDemo: false, outlet: { name: "Kopi Rina" }, actor: { role: "OWNER" } });
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  expect((await h.demoRole(post("/api/demo/role", { role: "STAFF" }, cookie))).status).toBe(403);
  expect((await h.demoReset(post("/api/demo/reset", {}, cookie))).status).toBe(403);
});
