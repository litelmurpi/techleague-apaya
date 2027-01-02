import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { catalogOffers, poDrafts, promoPlans } from "@/db/schema";
import type { Database } from "@/db/types";
import { createHandlers } from "./handlers";
import { createPlan } from "./plans";
import { resolveActor } from "./session";

let db: Database;
let h: ReturnType<typeof createHandlers>;
beforeAll(async () => {
  db = await createPgliteDb();
  h = createHandlers(async () => db);
});

const BASE = "http://localhost";

function req(path: string, init: { method?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return new Request(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];
// Response bodies are asserted field by field below, so the envelope is typed loosely on purpose.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as { data?: any; error?: any; requestId: string };

/** A demo session plus a pending Rp240.000 draft, driven the way the browser would. */
async function startDemo() {
  const res = await h.demoCreate(req("/api/demo", { method: "POST", body: { presetKey: "kedai-kopi-senja" } }));
  expect(res.status).toBe(200);
  const cookie = cookieOf(res);
  const actor = await resolveActor(db, req("/api/session", { cookie }));
  const offers = await db.select().from(catalogOffers).where(eq(catalogOffers.outletId, actor.outletId));
  const offerId = offers.find((o) => o.name === "Es Kopi Oat")!.id;
  const outcome = await createPlan(db, actor, { offerId, targetQty: 50, priceIdr: 22_000 }, new Date());
  if (outcome.status !== "CREATED") throw new Error("plan failed");
  const drafts = await json(await h.draftsList(req("/api/drafts", { cookie })));
  return { cookie, actor, planId: outcome.planId, draftId: drafts.data.items[0].id as string };
}

describe("HTTP layer", () => {
  it("POST /api/demo/preset moves the session to the other coffee shop and refuses an unknown one", async () => {
    const { cookie, draftId } = await startDemo();
    const move = (presetKey: unknown, from = cookie) => h.demoPreset(req("/api/demo/preset", { method: "POST", cookie: from, body: { presetKey } }));
    const res = await move("kedai-kopi-pagi");
    expect(res.status).toBe(200);
    expect((await json(res)).data).toMatchObject({ workspace: { presetKey: "kedai-kopi-pagi" }, outlet: { name: "Kedai Kopi Pagi" } });
    const pagi = cookieOf(res);
    expect((await json(await h.draftsList(req("/api/drafts", { cookie: pagi })))).data.items).toEqual([]);
    expect((await json(await h.draftsList(req("/api/drafts", { cookie: cookieOf(await move("kedai-kopi-senja", pagi)) })))).data.items[0].id).toBe(draftId);

    expect((await move("toko-lain")).status).toBe(400);
    expect((await move("toko-ritel-karya-lokal")).status).toBe(400); // only a test fixture
    expect((await move(undefined)).status).toBe(400);
    expect((await move("kedai-kopi-pagi", "")).status).toBe(401);
  });

  it("POST /api/demo sets an HttpOnly cookie and GET /api/session describes the owner", async () => {
    const res = await h.demoCreate(req("/api/demo", { method: "POST", body: {} }));
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    const created = await json(res);
    expect(created.requestId).toBeTruthy();

    const session = await json(await h.sessionGet(req("/api/session", { cookie: cookieOf(res) })));
    expect(session.data.actor.role).toBe("OWNER");
    expect(session.data.isDemo).toBe(true);
    expect(session.data.outlet).toMatchObject({ name: "Kedai Kopi Senja", marginThresholdPct: 35, spendingLimitIdr: 300_000 });
  });

  it("rejects an unknown preset with field errors", async () => {
    const res = await h.demoCreate(req("/api/demo", { method: "POST", body: { presetKey: "warung-misterius" } }));
    expect(res.status).toBe(400);
    expect((await json(res)).error).toMatchObject({ code: "INVALID_INPUT", fieldErrors: { presetKey: expect.any(String) } });
  });

  it("AT-09: no session is 401, and STAFF is 403 on owner data without seeing margin policy", async () => {
    expect((await h.sessionGet(req("/api/session"))).status).toBe(401);
    expect((await h.draftsList(req("/api/drafts"))).status).toBe(401);

    const { cookie, draftId } = await startDemo();
    const staffRes = await h.demoRole(req("/api/demo/role", { method: "POST", cookie, body: { role: "STAFF" } }));
    expect(staffRes.status).toBe(200);
    const staffCookie = cookieOf(staffRes);

    const session = await json(await h.sessionGet(req("/api/session", { cookie: staffCookie })));
    expect(session.data.actor.role).toBe("STAFF");
    expect(session.data.outlet).not.toHaveProperty("marginThresholdPct");
    expect(session.data.outlet).not.toHaveProperty("spendingLimitIdr");

    expect((await h.draftsList(req("/api/drafts", { cookie: staffCookie }))).status).toBe(403);
    expect((await h.auditList(req("/api/audit", { cookie: staffCookie }))).status).toBe(403);
    const approve = await h.draftApprove(
      req(`/api/drafts/${draftId}/approve`, { method: "POST", cookie: staffCookie, headers: { "idempotency-key": "x" }, body: { version: 1 } }),
      { id: draftId }
    );
    expect(approve.status).toBe(403);
    expect((await json(await h.purchaseOrdersList(req("/api/purchase-orders", { cookie })))).data.items).toHaveLength(0);
  });

  it("AT-06/AT-10 over HTTP: the retry returns the same PO flagged as replayed, and it is still there on the next read", async () => {
    const { cookie, draftId } = await startDemo();
    const approve = (key: string) =>
      h.draftApprove(req(`/api/drafts/${draftId}/approve`, { method: "POST", cookie, headers: { "idempotency-key": key }, body: { version: 1 } }), {
        id: draftId,
      });

    const first = await approve("click-1");
    expect(first.status).toBe(200);
    const po = (await json(first)).data;
    expect(po).toMatchObject({ totalIdr: 240_000, supplierName: "FreshDairy", replayed: false });
    expect(po.poNumber).toMatch(/^PO-\d{8}-0001$/);

    const second = await approve("click-1");
    expect(second.status).toBe(200);
    expect((await json(second)).data).toMatchObject({ poNumber: po.poNumber, replayed: true });

    const list = (await json(await h.purchaseOrdersList(req("/api/purchase-orders", { cookie })))).data.items;
    expect(list.map((p: { poNumber: string }) => p.poNumber)).toEqual([po.poNumber]);
    const audit = (await json(await h.auditList(req("/api/audit", { cookie })))).data.items;
    expect(audit.some((a: { action: string }) => a.action === "PO_APPROVED")).toBe(true);
  });

  it("accepts the idempotency key from the body when the header is absent, and requires one", async () => {
    const { cookie, draftId } = await startDemo();
    const missing = await h.draftApprove(req(`/api/drafts/${draftId}/approve`, { method: "POST", cookie, body: {} }), { id: draftId });
    expect(missing.status).toBe(400);
    expect((await json(missing)).error.fieldErrors).toHaveProperty("idempotencyKey");

    const viaBody = await h.draftApprove(
      req(`/api/drafts/${draftId}/approve`, { method: "POST", cookie, body: { idempotencyKey: "from-body", version: 1 } }),
      { id: draftId }
    );
    expect(viaBody.status).toBe(200);
  });

  it("passes the draft version on: none is 400, a wrong one is 409 with the current version and no PO", async () => {
    const { cookie, draftId } = await startDemo();
    const approve = (body: unknown) =>
      h.draftApprove(req(`/api/drafts/${draftId}/approve`, { method: "POST", cookie, headers: { "idempotency-key": "k" }, body }), { id: draftId });
    expect((await approve({})).status).toBe(400);
    const wrong = await approve({ version: 999 });
    expect(wrong.status).toBe(409);
    expect((await json(wrong)).error).toMatchObject({ code: "VERSION_CONFLICT", currentVersion: 1 });
    expect((await json(await h.purchaseOrdersList(req("/api/purchase-orders", { cookie })))).data.items).toHaveLength(0);
    expect((await approve({ version: 1 })).status).toBe(200);
  });

  it("returns 409 STALE with the diff when the data moved, and 404 for malformed ids", async () => {
    const { cookie, actor, draftId } = await startDemo();
    const { outlets } = await import("@/db/schema");
    await db.update(outlets).set({ spendingLimitIdr: 900_000 }).where(eq(outlets.id, actor.outletId));
    const res = await h.draftApprove(
      req(`/api/drafts/${draftId}/approve`, { method: "POST", cookie, headers: { "idempotency-key": "k" }, body: { version: 1 } }),
      { id: draftId }
    );
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body.error.code).toBe("STALE");
    expect(body.error.details.diff.join(" ")).toContain("Batas belanja");

    const bad = await h.draftApprove(
      req("/api/drafts/not-a-uuid/approve", { method: "POST", cookie, headers: { "idempotency-key": "k" }, body: { version: 1 } }),
      { id: "not-a-uuid" }
    );
    expect(bad.status).toBe(404);
  });

  it("reject and revise are wired", async () => {
    const { cookie, draftId } = await startDemo();
    const revised = await h.draftRevise(
      req(`/api/drafts/${draftId}/revise`, { method: "POST", cookie, body: { priceIdr: 25_000 } }),
      { id: draftId }
    );
    expect(revised.status).toBe(200);
    expect((await json(revised)).data.version).toBe(2);

    const drafts = (await json(await h.draftsList(req("/api/drafts", { cookie })))).data.items;
    const open = drafts.find((d: { status: string }) => d.status === "PENDING");
    const rejected = await h.draftReject(
      req(`/api/drafts/${open.id}/reject`, { method: "POST", cookie, body: { reason: "Ganti rencana", version: 2 } }),
      { id: open.id }
    );
    expect(rejected.status).toBe(200);
    const noReason = await h.draftReject(req(`/api/drafts/${draftId}/reject`, { method: "POST", cookie, body: {} }), { id: draftId });
    expect(noReason.status).toBe(400);
  });

  it("POST /api/plans creates a draft the page can show, once, and only for the owner", async () => {
    const demo = await h.demoCreate(req("/api/demo", { method: "POST", body: { presetKey: "kedai-kopi-senja" } }));
    const cookie = cookieOf(demo);
    const menu = (await json(await h.catalogList(req("/api/catalog", { cookie })))).data.items as { id: string; name: string }[];
    const offerId = menu.find((m) => m.name === "Es Kopi Oat")!.id;
    const create = (body: unknown, as = cookie, key: string = crypto.randomUUID()) =>
      h.planCreate(req("/api/plans", { method: "POST", cookie: as, headers: { "idempotency-key": key }, body }));

    const created = await create({ offerId, targetQty: 50, priceIdr: 22_000 });
    expect(created.status).toBe(201);
    expect((await json(created)).data).toMatchObject({ version: 1, planStatus: "DRAFT" });
    const list = async (query = "") => (await json(await h.draftsList(req(`/api/drafts${query}`, { cookie })))).data.items;
    expect((await list())[0]).toMatchObject({
      status: "PENDING",
      offerName: "Es Kopi Oat",
      targetQty: 50,
      priceIdr: 22_000,
      totalIdr: 240_000,
      planTotalIdr: 240_000,
      spendingLimitIdr: 300_000,
      poNumber: null,
    });

    const twice = await create({ offerId, targetQty: 50, priceIdr: 22_000 });
    expect(twice.status).toBe(409);
    expect((await json(twice)).error.code).toBe("PLAN_EXISTS");
    const lowPrice = await create({ offerId, targetQty: 50, priceIdr: 18_000 });
    expect(lowPrice.status).toBe(422);
    expect((await json(lowPrice)).error.code).toBe("MARGIN_FAIL");
    expect((await create({ offerId: "x", targetQty: 50, priceIdr: 22_000 })).status).toBe(400);
    expect((await create({ offerId, targetQty: "50", priceIdr: 22_000 })).status).toBe(400);
    const other = await h.demoCreate(req("/api/demo", { method: "POST", body: { presetKey: "kedai-kopi-senja" } }));
    expect((await create({ offerId, targetQty: 50, priceIdr: 22_000 }, cookieOf(other))).status).toBe(404);
    expect(await list()).toHaveLength(1);

    const staff = cookieOf(await h.demoRole(req("/api/demo/role", { method: "POST", cookie, body: { role: "STAFF" } })));
    expect((await create({ offerId, targetQty: 20, priceIdr: 22_000 }, staff)).status).toBe(403);
    expect(await list()).toHaveLength(1);
  });

  it("Chat HQ over HTTP: the plan it stores is the draft in GET /api/drafts and GET /api/plans, for the owner only", async () => {
    const body = { clientMessageId: "m-1", route: "HQ", message: "Siapkan 50 Es Kopi Oat harga Rp22.000." };
    const chat = (init: { cookie?: string; headers?: Record<string, string>; body?: unknown }) => h.hqChat(req("/api/plans/chat", { method: "POST", body, ...init }));
    expect((await chat({})).status).toBe(401);
    expect((await h.plansList(req("/api/plans"))).status).toBe(401);

    const cookie = cookieOf(await h.demoCreate(req("/api/demo", { method: "POST", body: {} })));
    expect((await json(await chat({ cookie, headers: { origin: "https://evil.example" } }))).error.code).toBe("BAD_ORIGIN");
    expect((await chat({ cookie, body: { clientMessageId: "m-2", route: "HQ", message: " " } })).status).toBe(400);
    expect((await json(await h.plansList(req("/api/plans", { cookie })))).data).toEqual({ items: [], nextCursor: null });

    const res = await chat({ cookie });
    expect(res.status).toBe(200);
    const { plan, messages } = (await json(res)).data;
    expect(messages).toHaveLength(2);
    const drafts = (await json(await h.draftsList(req("/api/drafts", { cookie })))).data.items;
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ id: plan.draftIds[0], status: "PENDING", planTotalIdr: 240_000 });
    expect((await json(await chat({ cookie }))).data).toMatchObject({ replayed: true, plan: { id: plan.id } });
    expect((await chat({ cookie, body: { ...body, message: "Siapkan 40 Es Kopi Oat harga Rp22.000." } })).status).toBe(409);
    expect((await json(await h.plansList(req("/api/plans", { cookie })))).data.items).toMatchObject([{ id: plan.id, version: 1, targetQty: 50, priceIdr: 22_000, draftIds: plan.draftIds }]);
    expect((await json(await h.purchaseOrdersList(req("/api/purchase-orders", { cookie })))).data.items).toHaveLength(0);

    const staff = cookieOf(await h.demoRole(req("/api/demo/role", { method: "POST", cookie, body: { role: "STAFF" } })));
    expect((await chat({ cookie: staff })).status).toBe(403);
    expect((await h.plansList(req("/api/plans", { cookie: staff }))).status).toBe(403);
  });

  it("Data Usaha over HTTP: the owner edits what the contract lists, staff and other sites cannot", async () => {
    const { cookie } = await startDemo();
    const send = (method: string, path: string, body: unknown, extra: { cookie?: string; headers?: Record<string, string> } = {}) => req(path, { method, cookie, body, ...extra });
    const policy = (await json(await h.policyGet(req("/api/policy", { cookie })))).data;
    expect(policy).toEqual({ version: 1, marginMinPct: 35, spendingLimitIdr: 300_000 });
    expect((await json(await h.policyUpdate(send("PATCH", "/api/policy", { version: 1, spendingLimitIdr: 250_000 })))).data).toMatchObject({ version: 2, spendingLimitIdr: 250_000 });
    const conflict = await h.policyUpdate(send("PATCH", "/api/policy", { version: 1, spendingLimitIdr: 1 }));
    expect(conflict.status).toBe(409);
    expect((await json(conflict)).error).toMatchObject({ code: "VERSION_CONFLICT", currentVersion: 2 });
    expect((await h.policyUpdate(send("PATCH", "/api/policy", { version: 2, spendingLimitIdr: 1 }, { headers: { origin: "https://evil.example" } }))).status).toBe(403);

    const item = await h.itemCreate(send("POST", "/api/inventory-items", { name: "Kakao", kind: "RAW_MATERIAL", unit: "g", unitCostIdr: 150, stock: 500 }));
    expect(item.status).toBe(201);
    const { itemId } = (await json(item)).data;
    expect((await h.quoteCreate(send("POST", "/api/suppliers", { itemId, supplierName: "KopiSupply", packQty: 500, packLabel: "Kantong", packPriceIdr: 75_000, moq: 1, leadTimeDays: 2 }))).status).toBe(201);
    expect((await json(await h.quotesList(req(`/api/suppliers?itemId=${itemId}`, { cookie })))).data.items).toHaveLength(1);
    const offer = (await json(await h.offerCreate(send("POST", "/api/catalog", { name: "Es Cokelat", priceIdr: 16_000, components: [{ itemId, qty: 20 }] })))).data;
    expect((await h.offerUpdate(send("PATCH", "/api/catalog", { id: offer.id, version: 1, active: false }))).status).toBe(200);
    const names = async (path: string, as: string) => (await json(await h.catalogList(req(path, { cookie: as })))).data.items.map((o: { name: string }) => o.name);
    expect(await names("/api/catalog", cookie)).not.toContain("Es Cokelat");
    expect(await names("/api/catalog?include=inactive", cookie)).toContain("Es Cokelat");

    const staff = cookieOf(await h.demoRole(send("POST", "/api/demo/role", { role: "STAFF" })));
    expect(await names("/api/catalog?include=inactive", staff)).not.toContain("Es Cokelat");
    expect((await h.itemUpdate(send("PATCH", "/api/inventory-items", { id: itemId, version: 1, unitCostIdr: 1 }, { cookie: staff }))).status).toBe(403);
    expect((await h.quotesList(req("/api/suppliers", { cookie: staff }))).status).toBe(403);
    expect((await h.policyGet(req("/api/policy", { cookie: staff }))).status).toBe(403);
    expect((await h.policyGet(req("/api/policy"))).status).toBe(401);
  });

  it("retrying POST /api/plans with the same key returns the first plan, also when stock was enough or the draft has moved on", async () => {
    const cookie = cookieOf(await h.demoCreate(req("/api/demo", { method: "POST", body: { presetKey: "kedai-kopi-senja" } })));
    const menu = (await json(await h.catalogList(req("/api/catalog", { cookie })))).data.items as { id: string; name: string }[];
    const offerId = menu.find((m) => m.name === "Es Kopi Oat")!.id;
    const create = (targetQty: number, key: string) =>
      h.planCreate(req("/api/plans", { method: "POST", cookie, headers: { "idempotency-key": key }, body: { offerId, targetQty, priceIdr: 22_000 } }));
    const stored = async () => (await db.select({ id: promoPlans.id }).from(promoPlans).where(eq(promoPlans.offerId, offerId))).length;

    const [a, b] = await Promise.all([create(5, "ready"), create(5, "ready")]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const [first, second] = [(await json(a)).data, (await json(b)).data];
    expect(first.planStatus).toBe("READY");
    expect(second.planId).toBe(first.planId);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    expect(await stored()).toBe(1);

    const conflict = await create(6, "ready");
    expect(conflict.status).toBe(409);
    expect((await json(conflict)).error.code).toBe("IDEMPOTENCY_CONFLICT");

    const draft = (await json(await create(50, "draft"))).data;
    const id = draft.draftIds[0];
    expect((await h.draftReject(req(`/api/drafts/${id}/reject`, { method: "POST", cookie, body: { reason: "Tunda dulu", version: draft.version } }), { id })).status).toBe(200);
    expect((await json(await create(50, "draft"))).data).toMatchObject({ planId: draft.planId, draftIds: draft.draftIds, replayed: true });
    expect(await stored()).toBe(2);
    expect((await h.planCreate(req("/api/plans", { method: "POST", cookie, body: { offerId, targetQty: 5, priceIdr: 22_000 } }))).status).toBe(400);

    // A refused plan stores no answer, so the corrected request may use the same key.
    expect((await h.planCreate(req("/api/plans", { method: "POST", cookie, headers: { "idempotency-key": "fix" }, body: { offerId, targetQty: 5, priceIdr: 10_000 } }))).status).toBe(422);
    expect((await create(5, "fix")).status).toBe(201);
  });

  it("AT-08: a viewed draft shows STALE after a sale changes stock, without the GET writing anything", async () => {
    const { cookie, draftId } = await startDemo();
    const menu = (await json(await h.catalogList(req("/api/catalog", { cookie })))).data.items as { id: string; name: string; priceIdr: number }[];
    const wisuda = menu.find((m) => m.name === "Es Kopi Oat")!;
    const sale = await h.saleCreate(
      req("/api/pos/sales", {
        method: "POST",
        cookie,
        headers: { "idempotency-key": "s1" },
        body: { cart: [{ offerId: wisuda.id, qty: 1, sellingPriceIdr: wisuda.priceIdr }] },
      })
    );
    expect(sale.status).toBe(201);
    const stale = (await json(await h.draftsList(req("/api/drafts?status=STALE", { cookie })))).data.items;
    expect(stale).toHaveLength(1);
    expect(stale[0].staleDiff.join(" ")).toContain("Susu Oat");
    expect((await json(await h.draftsList(req("/api/drafts?status=PENDING", { cookie })))).data.items).toHaveLength(0);
    const [row] = await db.select({ status: poDrafts.status }).from(poDrafts).where(eq(poDrafts.id, draftId));
    expect(row.status).toBe("PENDING");

    const recalculated = await h.draftRevise(req(`/api/drafts/${draftId}/revise`, { method: "POST", cookie, body: {} }), { id: draftId });
    expect(recalculated.status).toBe(200);
    const after = (await json(await h.draftsList(req("/api/drafts", { cookie })))).data.items as { status: string }[];
    expect(after.map((d) => d.status).sort()).toEqual(["PENDING", "SUPERSEDED"]);
  });

  it("AT-16 over HTTP: 40 of 50 sold -> Rp880.000 revenue, Rp380.000 gross profit, labelled synthetic", async () => {
    const { cookie, planId, draftId } = await startDemo();
    await h.draftApprove(req(`/api/drafts/${draftId}/approve`, { method: "POST", cookie, headers: { "idempotency-key": "po" }, body: { version: 1 } }), {
      id: draftId,
    });
    const res = await h.planEvaluation(
      req(`/api/plans/${planId}/evaluation`, { method: "POST", cookie, headers: { "idempotency-key": "eval" }, body: { actualUnitsSold: 40 } }),
      { id: planId }
    );
    expect(res.status).toBe(200);
    expect((await json(res)).data).toMatchObject({
      replayed: false,
      actualRevenueIdr: 880_000,
      revenueVarianceIdr: -220_000,
      actualCogsIdr: 500_000,
      actualGrossProfitIdr: 380_000,
      isSynthetic: true,
    });
  });

  it("refuses cross-site writes (CSRF) but allows same-origin ones", async () => {
    const { cookie, draftId } = await startDemo();
    const evil = await h.draftApprove(
      req(`/api/drafts/${draftId}/approve`, {
        method: "POST",
        cookie,
        headers: { "idempotency-key": "k", origin: "https://evil.example" },
        body: { version: 1 },
      }),
      { id: draftId }
    );
    expect(evil.status).toBe(403);
    expect((await json(evil)).error.code).toBe("BAD_ORIGIN");
    expect((await json(await h.purchaseOrdersList(req("/api/purchase-orders", { cookie })))).data.items).toHaveLength(0);

    const same = await h.draftApprove(
      req(`/api/drafts/${draftId}/approve`, { method: "POST", cookie, headers: { "idempotency-key": "k", origin: BASE }, body: { version: 1 } }),
      { id: draftId }
    );
    expect(same.status).toBe(200);
  });

  it("AT-12 over HTTP: reset issues a new cookie for a fresh workspace and invalidates the old one", async () => {
    const { cookie, draftId } = await startDemo();
    const reset = await h.demoReset(req("/api/demo/reset", { method: "POST", cookie }));
    expect(reset.status).toBe(200);
    const fresh = cookieOf(reset);
    expect(fresh).not.toBe(cookie);
    expect((await json(await h.draftsList(req("/api/drafts", { cookie: fresh })))).data.items).toHaveLength(0);
    expect((await h.sessionGet(req("/api/session", { cookie }))).status).toBe(401);
    expect(draftId).toBeTruthy();
  });

  it("logout clears the cookie, and malformed JSON is a clean 400", async () => {
    const out = await h.authLogout(req("/api/auth/logout", { method: "POST" }));
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");

    const res = await h.authLogin(
      new Request(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{oops" })
    );
    expect(res.status).toBe(400);
    expect((await json(res)).error.code).toBe("INVALID_INPUT");
  });

  it("wrong credentials are a uniform 401 that does not reveal whether the email exists", async () => {
    const a = await h.authLogin(req("/api/auth/login", { method: "POST", body: { email: "ghost@x.test", password: "nope" } }));
    expect(a.status).toBe(401);
    expect((await json(a)).error.code).toBe("INVALID_CREDENTIALS");
  });

  it("answers 429 with the time to try again after 15 wrong passwords from one address", async () => {
    const attempt = () =>
      h.authLogin(new Request(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify({ email: "ghost@x.test", password: "nope" }) }));
    for (let i = 0; i < 15; i++) expect((await attempt()).status).toBe(401);
    const refused = await attempt();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("set-cookie")).toBeNull();
    expect((await json(refused)).error).toMatchObject({ code: "RATE_LIMITED", details: { retryAt: expect.any(String) } });
  });
});
