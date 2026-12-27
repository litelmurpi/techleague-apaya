import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { catalogOffers, promoPlans, sales } from "@/db/schema";
import type { Database } from "@/db/types";
import { api } from "./api";
import { createHandlers } from "@/server/handlers";
import { resolveActor } from "@/server/session";

const BASE = "http://localhost:3000";
let db: Database;
let h: ReturnType<typeof createHandlers>;
let cookie: string;
let lose: "answer" | "request" | null;
let storage: Map<string, string>;

beforeAll(async () => {
  db = await createPgliteDb();
  h = createHandlers(async () => db);
});

/** The browser: the real handlers behind `fetch`, a tab storage, and an answer that can get lost after the commit. */
beforeEach(async () => {
  lose = null;
  storage = new Map();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) });
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (lose === "request") throw new TypeError("offline");
    const request = new Request(`${BASE}${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), cookie } });
    const route = { "/api/plans": h.planCreate, "/api/pos/sales": h.saleCreate, "/api/plans/chat": h.hqChat }[path]!;
    const response = await route(request);
    if (lose === "answer") throw new TypeError("connection lost");
    return response;
  });
  cookie = "";
  const demo = await h.demoCreate(new Request(`${BASE}/api/demo`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
  cookie = demo.headers.get("set-cookie")!.split(";")[0];
});
afterEach(() => vi.unstubAllGlobals());

/** A page load: new modules and a new form, the same tab storage and session. */
async function openPage() {
  vi.resetModules();
  const page = await import("./pending-writes");
  const actor = await resolveActor(db, new Request(BASE, { headers: { cookie } }));
  page.scopePendingWrites({ actor, outlet: { id: actor.outletId } });
  const [offer] = await db.select().from(catalogOffers).where(eq(catalogOffers.outletId, actor.outletId)).orderBy(catalogOffers.name);
  const paket = (await db.select().from(catalogOffers).where(eq(catalogOffers.outletId, actor.outletId))).find((o) => o.name === "Paket Wisuda") ?? offer;
  return { ...page, write: page.createWriter(), actor, paket };
}
type Plan = { planId: string; replayed: boolean };
const plansOf = (outletId: string) => db.$count(promoPlans, eq(promoPlans.outletId, outletId));

describe("writes without an answer", () => {
  it("a plan that was stored, its answer lost and the page reloaded, is not created twice", async () => {
    const first = await openPage();
    const body = { offerId: first.paket.id, targetQty: 5, priceIdr: 22_000 }; // stock covers it: READY, with no open draft to stop a second plan
    lose = "answer";
    await expect(first.write("/api/plans", body)).rejects.toMatchObject({ status: 0 });
    expect(await plansOf(first.actor.outletId)).toBe(1);
    expect(JSON.stringify([...storage])).not.toContain("22000"); // only a fingerprint is kept

    lose = null;
    const reloaded = await openPage();
    const retry = await reloaded.write<Plan>("/api/plans", body);
    expect(retry.replayed).toBe(true);
    expect(await plansOf(first.actor.outletId)).toBe(1);

    // That was the final answer, so the same plan sent again is meant as a new one.
    const again = await reloaded.write<Plan>("/api/plans", body);
    expect(again).toMatchObject({ replayed: false });
    expect(again.planId).not.toBe(retry.planId);
  });

  it("a chat message whose answer was lost keeps its id after a reload, so its draft is not replaced", async () => {
    const body = { route: "HQ", message: "Siapkan 50 Paket Wisuda harga Rp22.000" };
    const send = async (page: Awaited<ReturnType<typeof openPage>>) => {
      const clientMessageId = await page.openWrite("/api/plans/chat", body);
      const reply = await api<{ plan: { id: string; draftIds: string[] }; replayed: boolean }>("/api/plans/chat", { body: { ...body, clientMessageId } });
      page.closeWrite(clientMessageId);
      return reply;
    };
    const first = await openPage();
    lose = "answer";
    await expect(send(first)).rejects.toMatchObject({ status: 0 });
    lose = null;
    const retry = await send(await openPage());
    expect(retry).toMatchObject({ replayed: true });
    const stored = await db.select().from(promoPlans).where(eq(promoPlans.outletId, first.actor.outletId));
    expect(stored).toMatchObject([{ id: retry.plan.id, version: 1, status: "DRAFT" }]);
  });

  it("a request that never arrived is written once by the retry, and other content is a write of its own", async () => {
    const first = await openPage();
    const sale = (qty: number) => ({ cart: [{ offerId: first.paket.id, qty }] });
    lose = "request";
    await expect(first.write("/api/pos/sales", sale(1))).rejects.toMatchObject({ status: 0 });
    lose = null;
    const reloaded = await openPage();
    const before = await db.$count(sales, eq(sales.outletId, first.actor.outletId));
    expect(await reloaded.write("/api/pos/sales", sale(2))).toMatchObject({ replayed: false });
    expect(await reloaded.write("/api/pos/sales", sale(1))).toMatchObject({ replayed: false });
    expect(await db.$count(sales, eq(sales.outletId, first.actor.outletId))).toBe(before + 2);
  });

  it("without a reload, other content is refused when the first request was recorded after all", async () => {
    const page = await openPage();
    const sale = (qty: number) => ({ cart: [{ offerId: page.paket.id, qty }] });
    lose = "answer";
    await expect(page.write("/api/pos/sales", sale(1))).rejects.toMatchObject({ status: 0 });
    lose = null;
    await expect(page.write("/api/pos/sales", sale(2))).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    expect(await page.write("/api/pos/sales", sale(2))).toMatchObject({ replayed: false });
  });

  it("a refusal ends the attempt, and another session never gets the key", async () => {
    const page = await openPage();
    await expect(page.write("/api/plans", { offerId: page.paket.id, targetQty: 5, priceIdr: 1_000 })).rejects.toMatchObject({ code: "MARGIN_FAIL" });
    expect(storage.get("apaya.pending-writes")).toBe("{}");

    const key = await page.openWrite("/api/plans", { a: 1 });
    expect(await page.openWrite("/api/plans", { a: 1 })).toBe(key);
    page.scopePendingWrites({ actor: { userId: "someone else" }, outlet: { id: page.actor.outletId } });
    expect(await page.openWrite("/api/plans", { a: 1 })).not.toBe(key);
  });

  it("still works in memory when the browser blocks storage", async () => {
    vi.stubGlobal("sessionStorage", undefined);
    const page = await openPage();
    const key = await page.openWrite("/api/plans", { a: 1 });
    expect(await page.openWrite("/api/plans", { a: 1 })).toBe(key);
    page.closeWrite(key);
    expect(await page.openWrite("/api/plans", { a: 1 })).not.toBe(key);
  });
});
