import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, like, sql } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { insertPreset } from "@/db/presets";
import {
  catalogOffers,
  inventoryItems,
  inventorySnapshots,
  memberships,
  rateLimits,
  users,
  workspaces,
} from "@/db/schema";
import type { Database } from "@/db/types";
import { approveDraft, listAudit, listDrafts } from "./approvals";
import { hashPassword, login, verifyPassword } from "./auth";
import { createDemoSession, purgeExpiredDemos, resetDemo, switchDemoPreset, switchDemoRole, DEMO_TTL_MS } from "./demo";
import { ApiError } from "./errors";
import { recordEvaluation } from "./evaluations";
import { createHandlers } from "./handlers";
import { createPlan } from "./plans";
import { LOGIN_EMAIL_LIMIT, RUN_LIMIT, RUN_WINDOW_MS, takeLogin } from "./rate-limit";
import { SESSION_COOKIE, resolveActor, signSession, verifySession } from "./session";

let db: Database;
beforeAll(async () => {
  db = await createPgliteDb();
});

const NOW = new Date("2026-12-24T03:00:00.000Z");

const requestWith = (token?: string) =>
  new Request("http://localhost/api/session", { headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : {} });

async function status(promise: Promise<unknown>): Promise<number> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(ApiError);
  return (err as ApiError).status;
}

describe("session cookie", () => {
  it("round-trips a signed token and rejects a tampered one", async () => {
    const token = await signSession({ uid: "u", wid: "w", oid: "o" });
    expect(await verifySession(token)).toEqual({ uid: "u", wid: "w", oid: "o" });
    const [h, p, sig] = token.split(".");
    expect(await verifySession(`${h}.${p}.${sig.slice(0, -2)}xx`)).toBeNull();
    expect(await verifySession("not-a-jwt")).toBeNull();
  });

  it("rejects an expired token", async () => {
    const old = await signSession({ uid: "u", wid: "w", oid: "o" }, Date.now() - 3 * 24 * 60 * 60 * 1000);
    expect(await verifySession(old)).toBeNull();
  });

  it("resolves the actor from the cookie and the live membership", async () => {
    const { token, actor } = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const resolved = await resolveActor(db, requestWith(token), NOW);
    expect(resolved).toEqual(actor);
    expect(resolved.role).toBe("OWNER");
    expect(resolved.isDemo).toBe(true);
  });

  it("AT-09: no cookie, garbage cookie, a removed membership and an expired demo are all 401", async () => {
    expect(await status(resolveActor(db, requestWith(), NOW))).toBe(401);
    expect(await status(resolveActor(db, requestWith("garbage"), NOW))).toBe(401);

    const { token, actor } = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const afterExpiry = new Date(NOW.getTime() + DEMO_TTL_MS + 1000);
    expect(await status(resolveActor(db, requestWith(token), afterExpiry))).toBe(401);

    await db.delete(memberships).where(eq(memberships.userId, actor.userId));
    expect(await status(resolveActor(db, requestWith(token), NOW))).toBe(401);
  });

  it("a token for one outlet cannot be pointed at another outlet", async () => {
    const a = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const b = await createDemoSession(db, "toko-ritel-karya-lokal", NOW);
    const forged = await signSession({ uid: a.actor.userId, wid: a.actor.workspaceId, oid: b.actor.outletId });
    expect(await status(resolveActor(db, requestWith(forged), NOW))).toBe(401);
  });
});

describe("demo sessions (AT-12)", () => {
  it("two sessions are isolated and resetting one leaves the other untouched", async () => {
    const a = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const b = await createDemoSession(db, "kedai-kopi-senja", NOW);
    expect(a.actor.workspaceId).not.toBe(b.actor.workspaceId);
    expect(a.actor.outletId).not.toBe(b.actor.outletId);

    // Dirty both workspaces: zero the oat stock.
    for (const s of [a, b]) {
      const items = await db.select().from(inventoryItems).where(eq(inventoryItems.outletId, s.actor.outletId));
      const oat = items.find((i) => i.name === "Susu Oat")!;
      await db.update(inventorySnapshots).set({ stockBaseUnit: "0" }).where(eq(inventorySnapshots.inventoryItemId, oat.id));
    }

    const fresh = await resetDemo(db, a.actor, NOW);
    expect(fresh.actor.workspaceId).not.toBe(a.actor.workspaceId);
    expect(fresh.actor.role).toBe("OWNER");

    const oatStock = async (outletId: string) => {
      const items = await db.select().from(inventoryItems).where(eq(inventoryItems.outletId, outletId));
      const oat = items.find((i) => i.name === "Susu Oat")!;
      const [snap] = await db.select().from(inventorySnapshots).where(eq(inventorySnapshots.inventoryItemId, oat.id));
      return Number(snap.stockBaseUnit);
    };
    expect(await oatStock(fresh.actor.outletId)).toBe(5000); // restored
    expect(await oatStock(b.actor.outletId)).toBe(0); // B untouched

    // The old workspace and its users are gone; its token no longer authenticates.
    expect(await db.select().from(workspaces).where(eq(workspaces.id, a.actor.workspaceId))).toHaveLength(0);
    expect(await db.select().from(users).where(eq(users.id, a.actor.userId))).toHaveLength(0);
    expect(await status(resolveActor(db, requestWith(a.token), NOW))).toBe(401);
    expect((await resolveActor(db, requestWith(b.token), NOW)).workspaceId).toBe(b.actor.workspaceId);
  });

  it("reset also works when the workspace already holds an approved PO (drafts and POs cascade together)", async () => {
    const s = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const wisuda = (await db.select().from(catalogOffers).where(eq(catalogOffers.outletId, s.actor.outletId))).find(
      (o) => o.name === "Paket Wisuda"
    )!;
    await createPlan(db, s.actor, { offerId: wisuda.id, targetQty: 50, priceIdr: 22_000 }, NOW);
    const [draft] = await listDrafts(db, s.actor);
    await approveDraft(db, s.actor, draft.id, { idempotencyKey: "k", version: 1 }, NOW);

    const fresh = await resetDemo(db, s.actor, NOW);
    expect(await listDrafts(db, fresh.actor)).toHaveLength(0);
    expect((await listAudit(db, fresh.actor)).items).toHaveLength(0);
  });

  it("AT-15: moving to the other coffee shop keeps the first one, for the same person in the same role", async () => {
    const senja = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const pagi = await switchDemoPreset(db, senja.actor, "kedai-kopi-pagi", NOW);
    expect(pagi.created).toBe(true);
    expect(pagi.actor).toMatchObject({ role: "OWNER", userId: senja.actor.userId });
    expect(pagi.actor.outletId).not.toBe(senja.actor.outletId);

    const back = await switchDemoPreset(db, pagi.actor, "kedai-kopi-senja", NOW);
    expect(back).toMatchObject({ created: false, actor: senja.actor });
    const staff = await switchDemoRole(db, back.actor, "STAFF");
    const staffPagi = await switchDemoPreset(db, staff.actor, "kedai-kopi-pagi", NOW);
    expect(staffPagi).toMatchObject({ created: false, actor: { role: "STAFF", outletId: pagi.actor.outletId } });
    expect((await resolveActor(db, requestWith(staffPagi.token), NOW)).role).toBe("STAFF");

    // Another visitor never lands in this demo.
    const other = await switchDemoPreset(db, (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor, "kedai-kopi-pagi", NOW);
    expect(other.created).toBe(true);
    expect(other.actor.outletId).not.toBe(pagi.actor.outletId);
    expect(await status(switchDemoPreset(db, { ...senja.actor, isDemo: false }, "kedai-kopi-pagi", NOW))).toBe(403);
  });

  it("two clicks at once make one demo, and an expired one is replaced", async () => {
    const senja = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const [a, b] = await Promise.all([1, 2].map(() => switchDemoPreset(db, senja.actor, "kedai-kopi-pagi", NOW)));
    expect(a.actor.outletId).toBe(b.actor.outletId);
    await db.update(workspaces).set({ expiresAt: new Date(NOW.getTime() - 1) }).where(eq(workspaces.id, a.actor.workspaceId));
    expect((await switchDemoPreset(db, senja.actor, "kedai-kopi-pagi", NOW)).actor.outletId).not.toBe(a.actor.outletId);
  });

  it("resetting one coffee shop leaves the other of the same visitor as it was", async () => {
    const senja = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const pagi = await switchDemoPreset(db, senja.actor, "kedai-kopi-pagi", NOW);
    const fresh = await resetDemo(db, pagi.actor, NOW);
    expect(fresh.actor.userId).toBe(senja.actor.userId);
    expect(fresh.actor.outletId).not.toBe(pagi.actor.outletId);
    expect((await resolveActor(db, requestWith(senja.token), NOW)).outletId).toBe(senja.actor.outletId);
    expect(await switchDemoPreset(db, fresh.actor, "kedai-kopi-senja", NOW)).toMatchObject({ created: false, actor: senja.actor });
    expect((await switchDemoPreset(db, senja.actor, "kedai-kopi-pagi", NOW)).actor.outletId).toBe(fresh.actor.outletId);
  });

  it("role switching is demo-only and stays inside the workspace", async () => {
    const owner = (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor;
    const staff = await switchDemoRole(db, owner, "STAFF");
    expect(staff.actor).toMatchObject({ role: "STAFF", workspaceId: owner.workspaceId, outletId: owner.outletId });
    expect((await resolveActor(db, requestWith(staff.token), NOW)).role).toBe("STAFF");

    expect(await status(switchDemoRole(db, { ...owner, isDemo: false }, "STAFF"))).toBe(403);
    expect(await status(resetDemo(db, { ...owner, isDemo: false }, NOW))).toBe(403);
  });

  it("purges only demo workspaces past their expiry", async () => {
    const old = await createDemoSession(db, "toko-ritel-karya-lokal", new Date(NOW.getTime() - 2 * DEMO_TTL_MS));
    const live = await createDemoSession(db, "toko-ritel-karya-lokal", NOW);
    const real = await insertPreset(db, "toko-ritel-karya-lokal", { isDemo: false });

    const [guest] = await db.insert(users).values({ email: "guest@kedai.test", name: "Tamu", passwordHash: "!" }).returning();
    await db.insert(memberships).values([
      { userId: guest.id, workspaceId: old.actor.workspaceId, outletId: old.actor.outletId, role: "STAFF" },
      { userId: guest.id, workspaceId: real.workspaceId, outletId: real.outletId, role: "STAFF" },
    ]);

    expect((await purgeExpiredDemos(db, NOW)).demosDeleted).toBeGreaterThanOrEqual(1);
    expect(await purgeExpiredDemos(db, NOW)).toEqual({ demosDeleted: 0, failedDemos: 0 });
    expect(await db.select().from(users).where(like(users.email, `%${old.actor.workspaceId}@demo.invalid`))).toEqual([]);
    expect(await db.select().from(users).where(eq(users.id, guest.id))).toHaveLength(1); // still works in a real outlet
    expect(await db.select().from(workspaces).where(eq(workspaces.id, old.actor.workspaceId))).toHaveLength(0);
    expect(await db.select().from(workspaces).where(eq(workspaces.id, live.actor.workspaceId))).toHaveLength(1);
    expect(await db.select().from(workspaces).where(eq(workspaces.id, real.workspaceId))).toHaveLength(1);
  });
});

describe("daily cleanup of demos", () => {
  afterEach(() => vi.unstubAllEnvs());
  const cron = async (secret: string) => {
    const h = createHandlers(async () => db);
    return h.cronDispatch(new Request("http://localhost/api/cron/dispatch", { headers: { authorization: `Bearer ${secret}` } }));
  };
  const exists = async (id: string) => (await db.select().from(workspaces).where(eq(workspaces.id, id))).length === 1;

  it("runs with the scheduler only, and one demo that cannot be deleted does not keep the others", async () => {
    vi.stubEnv("CRON_SECRET", "rahasia-uji");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const expired = new Date(Date.now() - DEMO_TTL_MS);
    const stuck = (await createDemoSession(db, "toko-ritel-karya-lokal", new Date(expired.getTime() - 1000))).actor.workspaceId; // the oldest, so the first
    const old = (await createDemoSession(db, "kedai-kopi-senja", expired)).actor.workspaceId;
    const live = (await createDemoSession(db, "kedai-kopi-senja", new Date(expired.getTime() + 60_000))).actor.workspaceId;
    await db.execute(sql.raw(`create function refuse() returns trigger language plpgsql as $$ begin if old.id = '${stuck}' then raise exception 'stuck'; end if; return old; end $$`));
    await db.execute(sql.raw("create trigger refuse before delete on workspaces for each row execute function refuse()"));
    try {
      expect((await cron("salah")).status).toBe(401);
      expect(await exists(old)).toBe(true);

      const response = await cron("rahasia-uji");
      expect(response.status).toBe(200);
      const { data } = await response.json();
      expect(data).toMatchObject({ failedDemos: 1, failedOutlets: 0 });
      expect(data.demosDeleted).toBeGreaterThanOrEqual(1);
      expect([await exists(stuck), await exists(old), await exists(live)]).toEqual([true, false, true]);
      expect(await db.select().from(users).where(like(users.email, `%${stuck}@demo.invalid`))).toHaveLength(2); // nothing half done
    } finally {
      await db.execute(sql.raw("drop trigger refuse on workspaces"));
      await db.execute(sql.raw("drop function refuse"));
      log.mockRestore();
    }
    const nextDay = await (await cron("rahasia-uji")).json();
    expect(nextDay.data).toMatchObject({ demosDeleted: 1, failedDemos: 0 });
  });
});

describe("password login", () => {
  it("hashes with a random salt and verifies", () => {
    const a = hashPassword("rahasia-123");
    const b = hashPassword("rahasia-123");
    expect(a).not.toBe(b);
    expect(verifyPassword("rahasia-123", a)).toBe(true);
    expect(verifyPassword("salah", a)).toBe(false);
    expect(verifyPassword("apa-saja", "!")).toBe(false);
  });

  it("signs in a real STAFF or OWNER account and refuses bad credentials", async () => {
    const preset = await insertPreset(db, "kedai-kopi-senja", { isDemo: false });
    const [user] = await db
      .insert(users)
      .values({ email: "owner@kedai.test", name: "Owner", passwordHash: hashPassword("kopi-senja-2026") })
      .returning();
    await db
      .insert(memberships)
      .values({ userId: user.id, workspaceId: preset.workspaceId, outletId: preset.outletId, role: "OWNER" });

    const ok = await login(db, requestWith(), { email: "  Owner@Kedai.Test ", password: "kopi-senja-2026" });
    expect(ok.actor).toMatchObject({ role: "OWNER", outletId: preset.outletId, isDemo: false });
    expect((await resolveActor(db, requestWith(ok.token), NOW)).userId).toBe(user.id);

    expect(await status(login(db, requestWith(), { email: "owner@kedai.test", password: "salah" }))).toBe(401);
    expect(await status(login(db, requestWith(), { email: "tidak-ada@kedai.test", password: "apa-saja" }))).toBe(401);
  });

  it("never lets a demo account sign in with a password", async () => {
    const demo = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const [owner] = await db.select().from(users).where(eq(users.id, demo.actor.userId));
    expect(await status(login(db, requestWith(), { email: owner.email, password: "!" }))).toBe(401);
  });

  describe("limit on wrong passwords", () => {
    const email = "batas@kedai.test";
    const RIGHT = "kopi-senja-2026";
    const from = (address: string) => new Request("http://localhost/api/auth/login", { method: "POST", headers: { "x-forwarded-for": address } });
    const attempt = (address: string, password: string, to = email, at = NOW) => login(db, from(address), { email: to, password }, at);
    const wrong = async (n: number, address: (i: number) => string, to?: (i: number) => string) => {
      for (let i = 0; i < n; i++) expect(await status(attempt(address(i), "salah", to?.(i)))).toBe(401);
    };

    beforeAll(async () => {
      const preset = await insertPreset(db, "kedai-kopi-senja", { isDemo: false });
      const [user] = await db.insert(users).values({ email, name: "Owner", passwordHash: hashPassword(RIGHT) }).returning();
      await db.insert(memberships).values({ userId: user.id, workspaceId: preset.workspaceId, outletId: preset.outletId, role: "OWNER" });
    });
    beforeEach(async () => {
      await db.delete(rateLimits);
    });

    it("stops an address after 15, also with the right password, and only for an hour", async () => {
      await wrong(RUN_LIMIT, () => "203.0.113.1");
      const refused = await attempt("203.0.113.1", RIGHT).catch((e: unknown) => e);
      expect(refused).toMatchObject({ status: 429, code: "RATE_LIMITED", extra: { details: { retryAt: new Date(NOW.getTime() + RUN_WINDOW_MS).toISOString() } } });
      expect((await attempt("203.0.113.2", RIGHT)).token).toBeTruthy(); // the owner elsewhere is not locked out
      expect((await attempt("203.0.113.1", RIGHT, email, new Date(NOW.getTime() + RUN_WINDOW_MS))).token).toBeTruthy();
    });

    it("counts an address over all emails, known or not, and stores no row for an email it refuses", async () => {
      await wrong(RUN_LIMIT, () => "203.0.113.1", (i) => (i % 2 ? email : `tebakan-${i}@kedai.test`));
      const before = (await db.select().from(rateLimits)).length;
      expect(await status(attempt("203.0.113.1", "salah", "email-baru@kedai.test"))).toBe(429);
      const rows = await db.select().from(rateLimits);
      expect(rows).toHaveLength(before);
      expect(JSON.stringify(rows)).not.toMatch(/kedai\.test|203\.0/);
    });

    it("stops an email that is guessed from many addresses", async () => {
      // Counted without checking a password: a hundred scrypt runs take seconds.
      for (let i = 0; i < LOGIN_EMAIL_LIMIT; i++) expect(await takeLogin(db, from(`198.51.100.${Math.floor(i / 10)}`), email, NOW)).not.toHaveProperty("retryAt");
      expect(await status(attempt("192.0.2.1", RIGHT))).toBe(429);
    });

    it("counts attempts at the same time, and forgets only the one that was right", async () => {
      const results = await Promise.all(Array.from({ length: 20 }, () => status(attempt("203.0.113.1", "salah"))));
      expect(results.filter((s) => s === 401)).toHaveLength(RUN_LIMIT);
      expect(results.filter((s) => s === 429)).toHaveLength(5);

      await db.delete(rateLimits);
      await wrong(RUN_LIMIT - 1, () => "203.0.113.1");
      for (let i = 0; i < 3; i++) expect((await attempt("203.0.113.1", RIGHT)).token).toBeTruthy();
      await wrong(1, () => "203.0.113.1"); // the fifteenth: a login does not clear the others
      expect(await status(attempt("203.0.113.1", RIGHT))).toBe(429);
    });
  });
});

describe("post-promo evaluation (AT-16)", () => {
  async function executedPlan() {
    const s = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const offers = await db.select().from(catalogOffers).where(eq(catalogOffers.outletId, s.actor.outletId));
    const outcome = await createPlan(
      db,
      s.actor,
      { offerId: offers.find((o) => o.name === "Paket Wisuda")!.id, targetQty: 50, priceIdr: 22_000 },
      NOW
    );
    if (outcome.status !== "CREATED") throw new Error("plan failed");
    return { actor: s.actor, planId: outcome.planId };
  }

  it("computes revenue, COGS, profit and variance exactly, labelled synthetic in demo", async () => {
    const { actor, planId } = await executedPlan();
    const [draft] = await listDrafts(db, actor);
    await approveDraft(db, actor, draft.id, { idempotencyKey: "po", version: 1 }, NOW);

    const { evaluation, replayed } = await recordEvaluation(db, actor, planId, {
      actualUnitsSold: 40,
      idempotencyKey: "eval-1",
    });
    expect(replayed).toBe(false);
    expect(evaluation).toMatchObject({
      actualRevenueIdr: 880_000,
      revenueVarianceIdr: -220_000,
      actualCogsIdr: 500_000,
      actualGrossProfitIdr: 380_000,
      unitVariance: -10,
      achievementPct: 80,
      isSynthetic: true,
    });

    // Retry with the same key replays; a different count under the same key is a conflict.
    const again = await recordEvaluation(db, actor, planId, { actualUnitsSold: 40, idempotencyKey: "eval-1" });
    expect(again.replayed).toBe(true);
    expect(again.evaluation.id).toBe(evaluation.id);
    expect(await status(recordEvaluation(db, actor, planId, { actualUnitsSold: 41, idempotencyKey: "eval-1" }))).toBe(409);
  });

  it("refuses a plan that is still waiting for approval, and STAFF, and bad input", async () => {
    const { actor, planId } = await executedPlan();
    expect(await status(recordEvaluation(db, actor, planId, { actualUnitsSold: 40, idempotencyKey: "k" }))).toBe(409);

    const staff = (await switchDemoRole(db, actor, "STAFF")).actor;
    expect(await status(recordEvaluation(db, staff, planId, { actualUnitsSold: 40, idempotencyKey: "k" }))).toBe(403);

    for (const bad of [-1, 1.5, "40", null]) {
      expect(await status(recordEvaluation(db, actor, planId, { actualUnitsSold: bad, idempotencyKey: "k" }))).toBe(400);
    }
    expect(await status(recordEvaluation(db, actor, planId, { actualUnitsSold: 5, idempotencyKey: "" }))).toBe(400);
  });

  it("another workspace cannot evaluate this plan", async () => {
    const { planId } = await executedPlan();
    const other = (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor;
    expect(await status(recordEvaluation(db, other, planId, { actualUnitsSold: 40, idempotencyKey: "k" }))).toBe(404);
  });
});
