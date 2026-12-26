import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { users, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import { createDemoSession, createOwnBusiness, DEMO_TTL_MS, findOwnBusiness, purgeExpiredDemos, resetDemo, switchDemoPreset, switchDemoRole } from "./demo";
import { createHandlers } from "./handlers";
import { resolveActor, SESSION_COOKIE } from "./session";

// "Buat usaha sendiri" (AT-15): an empty business on the server, filled in by the visitor.

let db: Database;
let h: ReturnType<typeof createHandlers>;
beforeAll(async () => {
  db = await createPgliteDb();
  h = createHandlers(async () => db);
});

const NOW = new Date("2026-12-24T03:00:00.000Z");
const TERAS = { name: "Kopi Teras", businessType: "FNB" as const, marginMinPct: 35, spendingLimitIdr: 300_000 };
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 500);

/** One browser: it keeps the cookie the server sets. */
function visitor() {
  let cookie = "";
  // Response bodies are asserted field by field, so they are typed loosely on purpose.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return async (handler: (r: Request, ctx?: { id: string }) => Promise<Response>, body?: unknown, id?: string): Promise<{ status: number; data?: any; error?: any }> => {
    const res = await handler(
      new Request("http://localhost/api", {
        method: body === undefined ? "GET" : "POST",
        headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      id ? { id } : undefined
    );
    cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return { status: res.status, ...(await res.json()) };
  };
}

describe("a business the visitor makes (AT-15)", () => {
  it("runs on the same engine: from an empty business to an approved PO, goods in and a sale", async () => {
    const call = visitor();
    const made = await call(h.demoBusiness, TERAS);
    expect(made).toMatchObject({
      status: 200,
      data: { actor: { role: "OWNER" }, workspace: { name: "Kopi Teras", presetKey: "custom" }, ownBusiness: { name: "Kopi Teras" }, outlet: { name: "Kopi Teras", marginThresholdPct: 35, spendingLimitIdr: 300_000 } },
    });

    // Every page opens on a business without data.
    const owner = { "GET inventory": h.inventoryList, catalog: h.catalogList, suppliers: h.quotesList, promos: h.promosList, sales: h.salesList, drafts: h.draftsList, plans: h.plansList, inbox: h.inboxList, tasks: h.tasksList, reports: h.reportsList };
    for (const [name, list] of Object.entries(owner)) expect([name, (await call(list)).data?.items]).toEqual([name, []]);
    expect((await call(h.analyticsGet)).status).toBe(200);
    expect((await call(h.automationsList)).status).toBe(200);
    const empty = await call(h.hqChat, { route: "HQ", message: "Siapkan 40 Americano Regular harga Rp18.000", clientMessageId: "empty" });
    expect(empty.data).toMatchObject({ plan: null });
    expect(JSON.stringify(empty.data.messages)).toContain("katalog masih kosong");

    const item = async (name: string, unit: string, unitCostIdr: number, stock: number) => {
      const res = await call(h.itemCreate, { name, kind: unit === "pcs" ? "PACKAGING" : "RAW_MATERIAL", unit, unitCostIdr, stock });
      expect([name, res.status]).toEqual([name, 201]);
      return res.data.itemId as string;
    };
    const beans = await item("Biji Kopi", "g", 160, 300);
    const recipe = [
      [beans, 18],
      [await item("Air", "ml", 1, 30_000), 150],
      [await item("Es Batu", "g", 1, 12_000), 100],
      [await item("Cup", "pcs", 1_500, 100), 1],
    ].map(([itemId, qty]) => ({ itemId, qty }));
    const menu = await call(h.offerCreate, { name: "Americano Regular", isBundle: false, priceIdr: 20_000, components: recipe });
    expect(menu.status).toBe(201);
    expect((await call(h.quoteCreate, { itemId: beans, supplierName: "Grosir Contoh", packQty: 1_000, packLabel: "1 kg", packPriceIdr: 160_000, moq: 1, leadTimeDays: 1, active: true })).status).toBe(201);

    const reply = await call(h.hqChat, { route: "HQ", message: "Siapkan 40 Americano Regular harga Rp18.000, cek stok bahan dan buat poster.", clientMessageId: "goal" });
    const cards = Object.fromEntries((reply.data.messages.at(-1).cards as { type: string }[]).map((c) => [c.type, c])) as Record<string, never>;
    expect(cards.margin).toMatchObject({ margin: { hppIdr: 4_630, passes: true, marginPct: expect.closeTo(74.28, 2) } });
    expect(Object.keys(cards)).toEqual(["margin", "stock", "approval", "poster"]);
    const [draft] = (await call(h.draftsList)).data.items;
    expect(draft).toMatchObject({ status: "PENDING", supplierName: "Grosir Contoh", totalIdr: 160_000 });

    expect((await call(h.draftApprove, { version: draft.planVersion }, draft.id)).status).toBe(200);
    const [order] = (await call(h.openOrders)).data.items;
    expect((await call(h.stockReceive, { poRef: order.poRef, items: [{ itemId: beans, qty: 1_000, unit: "g" }], reason: "Barang datang" })).status).toBe(201);
    expect((await call(h.saleCreate, { cart: [{ offerId: menu.data.id, qty: 2, sellingPriceIdr: 20_000 }] })).data).toMatchObject({ totalIdr: 40_000 });
    const stock = (await call(h.inventoryList)).data.items.find((i: { itemId: string }) => i.itemId === beans);
    expect(stock.available).toBe(1_264); // 300 + 1.000 - 2 x 18
    expect((await call(h.auditList)).data.items.map((a: { action: string }) => a.action)).toEqual(expect.arrayContaining(["BUSINESS_CREATED", "ITEM_CREATED", "PO_APPROVED", "STOCK_RECEIVED"]));
  }, 20_000);

  it("keeps the other businesses of the visitor, and is found again from each of them", async () => {
    const senja = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const own = await createOwnBusiness(db, senja.actor, TERAS, NOW);
    expect(own.actor).toMatchObject({ userId: senja.actor.userId, role: "OWNER" });
    const pagi = await switchDemoPreset(db, own.actor, "kedai-kopi-pagi", NOW);
    expect(await findOwnBusiness(db, pagi.actor, NOW)).toEqual({ id: own.actor.workspaceId, name: "Kopi Teras", businessType: "FNB" });
    expect(await switchDemoPreset(db, pagi.actor, "custom", NOW)).toMatchObject({ created: false, actor: own.actor });

    const staff = await switchDemoRole(db, own.actor, "STAFF");
    expect(await findOwnBusiness(db, staff.actor, NOW)).toMatchObject({ name: "Kopi Teras" });
    expect(await status(createOwnBusiness(db, staff.actor, TERAS, NOW))).toBe(403);
    expect(await status(createOwnBusiness(db, { ...senja.actor, isDemo: false }, TERAS, NOW))).toBe(403);
  });

  it("belongs to one visitor", async () => {
    await createOwnBusiness(db, null, TERAS, NOW);
    const other = await createDemoSession(db, "kedai-kopi-senja", NOW);
    expect(await findOwnBusiness(db, other.actor, NOW)).toBeNull();
    expect(await status(switchDemoPreset(db, other.actor, "custom", NOW))).toBe(404);
  });

  it("two clicks make one business, and a second one is refused by name", async () => {
    const { actor } = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const both = await Promise.all([1, 2].map(() => status(createOwnBusiness(db, actor, TERAS, NOW))));
    expect(both.sort()).toEqual([200, 409]);
    await expect(createOwnBusiness(db, actor, { ...TERAS, name: "Kopi Lain" }, NOW)).rejects.toMatchObject({ code: "BUSINESS_EXISTS", message: expect.stringContaining("Kopi Teras") });
  });

  it("reset removes it and returns to Kedai Kopi Senja, the one the visitor had or a new one", async () => {
    const senja = await createDemoSession(db, "kedai-kopi-senja", NOW);
    const own = await createOwnBusiness(db, senja.actor, TERAS, NOW);
    expect(await resetDemo(db, own.actor, NOW)).toMatchObject({ created: false, actor: senja.actor });
    expect(await db.select().from(workspaces).where(eq(workspaces.id, own.actor.workspaceId))).toEqual([]);
    expect(await findOwnBusiness(db, senja.actor, NOW)).toBeNull();
    expect(await status(createOwnBusiness(db, senja.actor, TERAS, NOW))).toBe(200);

    const alone = await createOwnBusiness(db, null, TERAS, NOW);
    const fresh = await resetDemo(db, alone.actor, NOW);
    expect(fresh.created).toBe(true);
    const request = new Request("http://localhost/", { headers: { cookie: `${SESSION_COOKIE}=${fresh.token}` } });
    expect((await resolveActor(db, request, NOW)).outletId).toBe(fresh.actor.outletId);
  });

  it("is deleted after 24 hours with its users, like every demo", async () => {
    const own = await createOwnBusiness(db, null, TERAS, NOW);
    const later = new Date(NOW.getTime() + DEMO_TTL_MS + 1);
    expect(await findOwnBusiness(db, own.actor, later)).toBeNull();
    await purgeExpiredDemos(db, later);
    expect(await db.select().from(users).where(eq(users.id, own.actor.userId))).toEqual([]);
  });

  it.each([
    [{ name: "Ko" }, "name"],
    [{ name: "x".repeat(61) }, "name"],
    [{ businessType: "BANK" }, "businessType"],
    [{ businessType: "toString" }, "businessType"],
    [{ marginMinPct: 100 }, "marginMinPct"],
    [{ marginMinPct: "35" }, "marginMinPct"],
    [{ spendingLimitIdr: 0 }, "spendingLimitIdr"],
    [{ spendingLimitIdr: undefined }, "spendingLimitIdr"],
  ])("refuses %j and creates no session", async (change, field) => {
    const res = await h.demoBusiness(new Request("http://localhost/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...TERAS, ...change }) }));
    expect([res.status, Object.keys((await res.json()).error.fieldErrors)]).toEqual([400, [field]]);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
