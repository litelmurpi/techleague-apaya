import { beforeEach, expect, it } from "vitest";
import { createPgliteDb } from "@/db/pglite";
import { staffInvites } from "@/db/schema";
import type { Database } from "@/db/types";
import { listDrafts } from "./approvals";
import { login } from "./auth";
import { createDemoSession } from "./demo";
import type { ApiError } from "./errors";
import { register } from "./register";
import { resolveActor, sessionCookieHeader } from "./session";
import { acceptInvite, cancelInvite, inviteStaff, listStaff, readInvite, removeStaff } from "./staff";

let db: Database, n = 0;
beforeEach(async () => { db ??= await createPgliteDb(); }, 60_000);
const web = (token?: string) => new Request("http://localhost/x", { headers: token ? { cookie: sessionCookieHeader(token).split(";")[0] } : {} });
const owner = async () => (await register(db, web(), { name: "Rina", businessName: "Kopi Rina", email: `rina${++n}@example.test`, password: "kopi-susu-1" })).actor;
const mail = () => `sari${++n}@example.test`, password = "rahasia-staf";
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: ApiError) => [e.status, e.code]);

it("lets one person in with the link, as staff only", async () => {
  const boss = await owner(), { token } = await inviteStaff(db, boss, { name: "Sari" }), email = mail();
  expect(await readInvite(db, { token })).toEqual({ name: "Sari", businessName: "Kopi Rina" });
  expect(JSON.stringify(await db.select().from(staffInvites))).not.toContain(token);
  const { actor } = await acceptInvite(db, web(), { token, email, password });
  expect(actor).toMatchObject({ role: "STAFF", outletId: boss.outletId, isDemo: false });
  expect((await login(db, web(), { email, password })).actor).toEqual(actor);
  expect(await refusal(listDrafts(db, actor))).toEqual([403, "FORBIDDEN"]);
  expect(await listStaff(db, boss)).toMatchObject({ items: [{ name: "Sari", email }], invites: [] });
  for (const run of [() => readInvite(db, { token }), () => acceptInvite(db, web(), { token, email: mail(), password })]) expect(await refusal(run())).toEqual([404, "INVITE_INVALID"]);
});

it("gives the link to one of two people who open it at once", async () => {
  const { token } = await inviteStaff(db, await owner(), { name: "Sari" });
  const both = await Promise.all([1, 2].map(() => refusal(acceptInvite(db, web(), { token, email: mail(), password }))));
  expect(both.filter((r) => r === null)).toHaveLength(1);
});

it("ends an open session when the access is removed, and the person can be invited again", async () => {
  const boss = await owner(), first = await inviteStaff(db, boss, { name: "Sari" }), email = mail(), session = await acceptInvite(db, web(), { token: first.token, email, password });
  expect((await resolveActor(db, web(session.token))).role).toBe("STAFF");
  await removeStaff(db, boss, (await listStaff(db, boss)).items[0].id);
  expect((await refusal(resolveActor(db, web(session.token))))?.[0]).toBe(401);
  expect(await refusal(login(db, web(), { email, password }))).toEqual([401, "INVALID_CREDENTIALS"]);
  const again = await inviteStaff(db, boss, { name: "Sari" });
  expect((await acceptInvite(db, web(), { token: again.token, email, password: "password-baru" })).actor.role).toBe("STAFF");
});

it("refuses expired, cancelled and made up links, and an address that already opens a business", async () => {
  const boss = await owner(), late = await inviteStaff(db, boss, { name: "Sari" }), gone = await inviteStaff(db, boss, { name: "Budi" });
  expect(await refusal(readInvite(db, { token: late.token }, new Date(Date.now() + 8 * 86_400_000)))).toEqual([404, "INVITE_INVALID"]);
  await cancelInvite(db, boss, gone.id);
  for (const token of [gone.token, "x", undefined, "a".repeat(43)]) expect(await refusal(readInvite(db, { token }))).toEqual([404, "INVITE_INVALID"]);
  const other = await owner();
  expect(other.userId).not.toBe(boss.userId);
  expect(await refusal(acceptInvite(db, web(), { token: late.token, email: `rina${n}@example.test`, password }))).toEqual([409, "EMAIL_TAKEN"]);
  expect(await readInvite(db, { token: late.token })).toMatchObject({ name: "Sari" }); // the refusal did not use the link up
});

it("keeps staff, demos and other owners away", async () => {
  const boss = await owner(), other = await owner(), { id, token } = await inviteStaff(db, boss, { name: "Sari" }), staff = (await acceptInvite(db, web(), { token, email: mail(), password })).actor;
  const member = (await listStaff(db, boss)).items[0].id, open = await inviteStaff(db, boss, { name: "Budi" }), demo = (await createDemoSession(db, "kedai-kopi-senja")).actor;
  for (const run of [() => listStaff(db, staff), () => inviteStaff(db, staff, { name: "Budi" }), () => removeStaff(db, staff, member), () => inviteStaff(db, demo, { name: "Budi" })]) expect(await refusal(run())).toEqual([403, "FORBIDDEN"]);
  for (const run of [() => removeStaff(db, other, member), () => cancelInvite(db, other, open.id), () => cancelInvite(db, boss, id)]) expect(await refusal(run())).toEqual([404, "NOT_FOUND"]);
  expect(await listStaff(db, demo)).toEqual({ items: [], invites: [] });
});
