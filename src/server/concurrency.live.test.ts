import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { catalogOffers, promoPlans, purchaseOrders, users, workspaces } from "@/db/schema";
import * as schema from "@/db/schema";
import type { Database } from "@/db/types";
import { approveDraft, createPromoPlan, listDrafts } from "./approvals";
import { createDemoSession } from "./demo";
import { runHqChat } from "./hq-chat";
import { createPlan } from "./plans";
import type { ActorScope } from "./session";

// PGlite has one connection and runs transactions in turn, so row locks only count against a real server.
// Runs when TEST_DATABASE_URL points to a disposable Postgres (a Neon branch): it applies the migrations there.
//   TEST_DATABASE_URL=postgresql://... npx vitest run src/server/concurrency.live.test.ts
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("simultaneous requests on real Postgres connections", { timeout: 60_000 }, () => {
  let db: Database;
  let close = async () => {};
  const actors: ActorScope[] = [];

  beforeAll(async () => {
    const { Pool } = await import("@neondatabase/serverless");
    const { drizzle } = await import("drizzle-orm/neon-serverless");
    const { migrate } = await import("drizzle-orm/neon-serverless/migrator");
    const pool = new Pool({ connectionString: url, max: 10 });
    const live = drizzle(pool, { schema });
    await migrate(live, { migrationsFolder: path.join(process.cwd(), "drizzle") });
    db = live as unknown as Database;
    close = () => pool.end();
  }, 60_000);

  afterAll(async () => {
    for (const a of actors) {
      await db.delete(workspaces).where(eq(workspaces.id, a.workspaceId));
      await db.delete(users).where(eq(users.id, a.userId));
    }
    await close();
  }, 60_000);

  async function demo() {
    const { actor } = await createDemoSession(db, "kedai-kopi-senja");
    actors.push(actor);
    const offers = await db.select().from(catalogOffers).where(eq(catalogOffers.outletId, actor.outletId));
    return { actor, offerId: offers.find((o) => o.name === "Paket Wisuda")!.id };
  }

  it("AT-10: eight approvals of one draft at once give exactly one PO", async () => {
    const { actor, offerId } = await demo();
    await createPlan(db, actor, { offerId, targetQty: 50, priceIdr: 22_000 }, new Date());
    const [draft] = await listDrafts(db, actor);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => approveDraft(db, actor, draft.id, { idempotencyKey: `click-${i % 2}`, version: 1 }))
    );
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(new Set(results.map((r) => r.po.id)).size).toBe(1);
    expect(await db.select().from(purchaseOrders).where(eq(purchaseOrders.outletId, actor.outletId))).toHaveLength(1);
  });

  it("eight copies of one plan request store one plan", async () => {
    const { actor, offerId } = await demo();
    const request = { offerId, targetQty: 5, priceIdr: 22_000, idempotencyKey: "plan" };
    const results = await Promise.all(Array.from({ length: 8 }, () => createPromoPlan(db, actor, request)));
    expect(new Set(results.map((r) => r.planId)).size).toBe(1);
    expect(await db.select().from(promoPlans).where(eq(promoPlans.outletId, actor.outletId))).toHaveLength(1);
  });

  it("eight copies of one chat message store one plan with one open draft", async () => {
    const { actor } = await demo();
    const message = { clientMessageId: "m", message: "Siapkan 50 Paket Wisuda harga Rp22.000." };
    const results = await Promise.all(Array.from({ length: 8 }, () => runHqChat(db, actor, message)));
    expect(new Set(results.map((r) => r.plan!.id)).size).toBe(1);
    expect((await listDrafts(db, actor)).map((d) => d.status)).toEqual(["PENDING"]);
  });

  it("different drafts approved at once each get their own PO number", async () => {
    const { actor, offerId } = await demo();
    for (let i = 0; i < 4; i++) await createPlan(db, actor, { offerId, targetQty: 50, priceIdr: 22_000 }, new Date());
    const drafts = await listDrafts(db, actor);
    const results = await Promise.all(drafts.map((d) => approveDraft(db, actor, d.id, { idempotencyKey: d.id, version: 1 })));
    expect(new Set(results.map((r) => r.po.poNumber)).size).toBe(4);
  });
});
