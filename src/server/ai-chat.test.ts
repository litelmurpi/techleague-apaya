import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { and, eq, isNotNull } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { aiCreditReservations, agentRuns, catalogOffers, chatMessages, workspaces } from "@/db/schema";
import type { Database } from "@/db/types";
import openapi from "../../docs/api/openapi.json";
import type { ChatEvent } from "@/lib/ai/chat-service";
import { createModelResolver } from "@/lib/ai/models";
import type { ModelResolver } from "@/lib/ai/read-only";
import type { ChatMessage } from "@/lib/workspace-model";
import { createAiChat } from "./ai-chat";
import { MICRO } from "./ai-credits";
import { createServerModels, TURN_CREDITS } from "./ai-models";
import { getSalesAnalytics } from "./analytics";
import { approveDraft, listDrafts } from "./approvals";
import { createItem, createOffer, updateOffer } from "./business-data";
import { createDemoSession, createOwnBusiness, resetDemo, switchDemoRole, type IssuedSession } from "./demo";
import { addDays, localDate } from "./local-time";
import { runHqChat } from "./hq-chat";
import { startDemoSchedules } from "./reports";
import { SESSION_COOKIE } from "./session";
import { createTask, listTasks } from "./tasks";

let db: Database;
beforeAll(async () => {
  db = await createPgliteDb();
});

type Call = [tool: string, input: unknown];
/** Models that make one fixed tool call per role, and what they were given. No provider is called. */
function mockModels(calls: Record<string, Call>, gate?: Promise<void>) {
  const seen: { role: string; tools: string[]; prompt: string }[] = [];
  const resolve = ((role: string) => ({
    role,
    provider: "mock",
    modelId: `mock-${role}`,
    quotaDomain: "mock",
    model: new MockLanguageModelV4({
      doGenerate: async ({ tools, prompt }) => {
        await gate;
        seen.push({ role, tools: (tools ?? []).map((t) => t.name), prompt: JSON.stringify(prompt) });
        const [toolName, input] = calls[role];
        return {
          content: [{ type: "tool-call", toolCallId: "1", toolName, input: JSON.stringify(input) }],
          finishReason: { unified: "tool-calls", raw: undefined },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } },
          warnings: [],
        };
      },
    }),
  })) as unknown as ModelResolver;
  return { calls, seen, resolve };
}

const request = (session: IssuedSession | null, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://localhost${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { host: "localhost", ...(session ? { cookie: `${SESSION_COOKIE}=${session.token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const history = async (models: ModelResolver, session: IssuedSession) =>
  ((await (await createAiChat(async () => db, models).history(request(session, "/api/plans/chat"))).json()) as { data: { items: ChatMessage[]; ai: boolean } }).data;
const errorOf = async (response: Response) => [response.status, ((await response.json()) as { error: { code: string } }).error.code];

let nextId = 0;
/** Sends one turn to a new instance of the server, as after a restart. */
async function send(models: ModelResolver, session: IssuedSession, body: Record<string, unknown>, headers?: Record<string, string>) {
  const chat = createAiChat(async () => db, models);
  const response = await chat.post(request(session, "/api/chat", { clientMessageId: `m-${nextId++}`, ...body }, headers));
  if (response.status !== 200) return { status: response.status, events: [], cards: [], text: "", conversationId: "", runId: "" };
  const events = (await response.text()).split("\n\n").filter(Boolean).map((chunk) => JSON.parse(chunk.split("\ndata: ")[1]) as ChatEvent);
  return {
    status: (events.at(-1) as { status: string }).status,
    events,
    cards: events.flatMap((e) => (e.type === "card.upsert" ? [e] : [])),
    text: events.flatMap((e) => (e.type === "message.delta" ? [e.textDelta] : [])).join(""),
    conversationId: (events[0] as { conversationId: string }).conversationId,
    runId: events[0].runId,
  };
}
const demo = () => createDemoSession(db, "kedai-kopi-senja");
const offerId = async (session: IssuedSession, name: string) =>
  (await db.select().from(catalogOffers).where(eq(catalogOffers.outletId, session.actor.outletId))).find((o) => o.name === name)!.id;
const runsOf = (session: IssuedSession) => db.select().from(agentRuns).where(eq(agentRuns.outletId, session.actor.outletId));
const promo = (offer: string, priceIdr: number) => {
  const input = { offerId: offer, targetQty: 50, priceIdr };
  return { HQ: ["delegate_finance", input], FINANCE: ["evaluate_margin", input], OPS: ["check_stock", input] } satisfies Record<string, Call>;
};

type Schema = { $ref?: string; type?: string; properties?: Record<string, Schema>; required?: string[]; items?: Schema };
/** The body of a 200 has exactly the fields OpenAPI gives it, also in each item of a list. */
function expectSchema(data: unknown, path: keyof typeof openapi.paths) {
  const { schema } = (openapi.paths[path] as { get: { responses: { 200: { content: { "application/json": { schema: Schema } } } } } }).get.responses[200].content["application/json"];
  const check = (value: unknown, given: Schema | undefined) => {
    const wanted = given?.$ref ? (openapi.components.schemas as Record<string, unknown>)[given.$ref.split("/").at(-1)!] as Schema : given;
    if (Array.isArray(value)) return value.forEach((v) => check(v, wanted?.items));
    if (!wanted?.properties || !value || typeof value !== "object") return;
    expect(Object.keys(wanted.properties)).toEqual(expect.arrayContaining(Object.keys(value)));
    expect(Object.keys(value)).toEqual(expect.arrayContaining(wanted.required ?? []));
    for (const [key, v] of Object.entries(value)) check(v, wanted.properties[key]);
  };
  check(data, schema.properties?.data);
}

describe("POST /api/chat on the session and data of the server", () => {
  it("routes Adaption mock calls through HQ, Finance and Ops and stores one draft on replay", async () => {
    const owner = await demo();
    const input = { offerId: await offerId(owner, "Paket Wisuda"), targetQty: 50, priceIdr: 22_000 };
    const { resolve } = createServerModels({
      ADAPTION_API_KEY: "test-only",
      AI_HQ_MODEL: "adaption:glm-5.2", AI_FINANCE_MODEL: "adaption:deepseek-v4.1-flash-1017", AI_OPS_MODEL: "adaption:glm-5.3-flash",
    }, async () => db);
    const reply = (name: string, model: string) => Response.json({
      id: "c1", object: "chat.completion", created: 1, model,
      choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name, arguments: JSON.stringify(input) } }] }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
    });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply("delegate_finance", "glm-5.2"))
      .mockResolvedValueOnce(reply("evaluate_margin", "deepseek-v4.1-flash-1017"))
      .mockResolvedValueOnce(reply("check_stock", "glm-5.3-flash"))
      .mockRejectedValue(new Error("Unexpected request"));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const body = { clientMessageId: "adaption-promo", message: "Promo 50 Paket Wisuda harga Rp22.000" };
      const result = await send(resolve, owner, body);
      expect(result.status).toBe("COMPLETED");
      expect((await send(resolve, owner, body)).events).toEqual(result.events);
      expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).model))
        .toEqual(["glm-5.2", "deepseek-v4.1-flash-1017", "glm-5.3-flash"]);
      expect(await listDrafts(db, owner.actor)).toHaveLength(1);
      const calls = await db.select().from(aiCreditReservations);
      expect(calls.map((c) => c.settledMicro)).toEqual([3_600, 900, 400]); // 1000 tokens in and 500 out, once for each agent
      expect(calls.reduce((sum, c) => sum + c.micro, 0)).toBeLessThan(TURN_CREDITS * MICRO);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("answers for a business the visitor made, first without a menu and then with one", async () => {
    const own = await createOwnBusiness(db, null, { name: "Kopi Teras", businessType: "FNB", marginMinPct: 35, spendingLimitIdr: null });
    const models = mockModels(promo("no-such-menu", 18_000));
    expect((await history(models.resolve, own)).ai).toBe(true);
    const empty = await send(models.resolve, own, { conversationId: null, message: "Promo 40 Americano harga Rp18.000" });
    expect(empty).toMatchObject({
      status: "AWAITING_INPUT",
      text: "Tambahkan menu di Data Usaha sebelum membuat promo.",
      cards: [],
    });
    expect(models.seen.map((call) => call.role)).toEqual(["HQ"]);
    expect(await listDrafts(db, own.actor)).toEqual([]);

    const yesterday = addDays(localDate(new Date(), "Asia/Jakarta"), -1);
    const reads = mockModels({
      FINANCE: ["get_sales_summary", { start: yesterday, endExclusive: addDays(yesterday, 1) }],
      OPS: ["get_inventory_status", { itemId: "no-such-stock" }],
    });
    const sales = await send(reads.resolve, own, { message: "Penjualan kemarin?", target: { mode: "PERSONAL", agents: ["FINANCE"] } });
    expect(sales.cards[0]?.typedPayload).toMatchObject({ tool: "get_sales_summary", status: "missing_data", data: null });
    const stock = await send(reads.resolve, own, { message: "Berapa stok oat?", target: { mode: "PERSONAL", agents: ["OPS"] } });
    expect(stock.cards[0]?.typedPayload).toMatchObject({ tool: "get_inventory_status", status: "not_found", data: null });

    const beans = await createItem(db, own.actor, { name: "Biji Kopi", kind: "RAW_MATERIAL", unit: "g", unitCostIdr: 160, stock: 5_000 });
    const menu = await createOffer(db, own.actor, { name: "Americano", isBundle: false, priceIdr: 20_000, components: [{ itemId: beans.itemId, qty: 18 }] });
    Object.assign(models.calls, promo(menu.id, 18_000));
    const done = await send(models.resolve, own, { conversationId: null, message: "Promo 50 Americano harga Rp18.000" });
    expect(done).toMatchObject({ status: "COMPLETED", text: expect.stringContaining("Stok bahan cukup") });

    const unknown = mockModels(promo("no-such-menu", 18_000));
    expect(await send(unknown.resolve, own, { message: "Promo 50 Matcha harga Rp18.000" })).toMatchObject({
      status: "AWAITING_INPUT", text: "Menu promo belum ditemukan. Sebutkan nama menu aktif yang ingin dipromosikan.", cards: [],
    });
    expect(unknown.seen.map((call) => call.role)).toEqual(["HQ"]);

    await updateOffer(db, own.actor, { id: menu.id, version: menu.version, active: false });
    const inactive = mockModels(promo(menu.id, 18_000));
    expect(await send(inactive.resolve, own, { message: "Promo 50 Americano harga Rp18.000" })).toMatchObject({
      status: "AWAITING_INPUT", text: "Tambahkan menu di Data Usaha sebelum membuat promo.", cards: [],
    });
    expect(inactive.seen.map((call) => call.role)).toEqual(["HQ"]);
    expect(await listDrafts(db, own.actor)).toEqual([]);
  });

  it("turns a goal and a price choice into a draft in Persetujuan, across restarts", async () => {
    const owner = await demo();
    const offer = await offerId(owner, "Paket Wisuda");
    const models = mockModels(promo(offer, 18_000));
    const asked = await send(models.resolve, owner, { conversationId: null, message: "Promo 50 Paket Wisuda harga Rp18.000" });
    expect(asked.status).toBe("AWAITING_INPUT");
    expect(await listDrafts(db, owner.actor)).toEqual([]);

    const { planId, version } = asked.events.flatMap((e) => (e.type === "run.updated" ? [e.pendingAction!] : []))[0];
    const choice = { clientMessageId: "choice", conversationId: asked.conversationId, action: { type: "SELECT_PRICE", planId, version, priceIdr: 22_000 } };
    Object.assign(models.calls, promo(offer, 22_000));
    const done = await send(models.resolve, owner, choice);
    expect(done).toMatchObject({ status: "COMPLETED", text: expect.stringContaining("1 draf PO senilai Rp240.000") });
    const [draft, ...more] = await listDrafts(db, owner.actor);
    expect(more).toEqual([]);
    expect(draft).toMatchObject({ status: "PENDING", totalIdr: 240_000 });
    expect(done.cards.find((c) => c.kind === "PO_DRAFT")!.typedPayload).toMatchObject({ draftId: draft.id, poApproved: false });

    const modelCalls = models.seen.length;
    expect((await send(models.resolve, owner, choice)).events.map((e) => e.type)).toEqual(done.events.map((e) => e.type));
    expect(models.seen).toHaveLength(modelCalls); // a repeat calls no model and stores nothing
    expect(await listDrafts(db, owner.actor)).toHaveLength(1);

    const chat = createAiChat(async () => db, models.resolve);
    const thread = (await (await chat.messages(request(owner, "/"), asked.conversationId)).json()) as { data: { items: { text: string }[]; nextCursor: null } };
    expectSchema(thread.data, "/api/chat/conversations/{id}/messages");
    expect(thread.data.items.map((m) => m.text)).toEqual(["Promo 50 Paket Wisuda harga Rp18.000", asked.text, "Pilih harga Rp22.000", done.text]);
    expect((await chat.run(request(owner, "/"), done.runId)).status).toBe(200);
    // Nobody else reads it: no session, the staff of this outlet, another demo.
    expect((await chat.run(request(null, "/"), done.runId)).status).toBe(401);
    for (const other of [await switchDemoRole(db, owner.actor, "STAFF"), await demo()]) {
      expect((await chat.run(request(other, "/"), done.runId)).status).toBe(404);
      expect((await chat.messages(request(other, "/"), asked.conversationId)).status).toBe(404);
    }
  });

  it("gives Finance the sales the dashboard shows, and refuses a day that is not closed", async () => {
    const owner = await demo();
    const yesterday = addDays(localDate(new Date(), "Asia/Jakarta"), -1);
    const start = addDays(yesterday, -6);
    const { resolve, calls } = mockModels({ FINANCE: ["get_sales_summary", { start, endExclusive: addDays(yesterday, 1) }] });
    const ask = () => send(resolve, owner, { conversationId: null, message: "Penjualan tujuh hari terakhir?", target: { mode: "PERSONAL", agents: ["FINANCE"] } });
    const { actual } = await getSalesAnalytics(db, owner.actor, { from: start, to: yesterday });
    expect(actual.units).toBeGreaterThan(0);
    const week = await ask();
    expect(week.status).toBe("COMPLETED");
    expect(week.cards[0].typedPayload).toMatchObject({ status: "ok", data: { units: actual.units, revenueIdr: actual.revenueIdr, cogsIdr: actual.cogsIdr, grossProfitIdr: actual.grossProfitIdr } });
    calls.FINANCE = ["get_sales_summary", { start, endExclusive: addDays(yesterday, 2) }];
    expect((await ask()).status).toBe("AWAITING_INPUT");
  });

  it("answers from the stored demand pattern on a new server, asked of Finance or through HQ", async () => {
    const owner = await demo();
    await startDemoSchedules(db, owner.actor.outletId);
    const [shown] = (await getSalesAnalytics(db, owner.actor, {})).insights;
    if (shown.value?.kind !== "WEEKDAY_WEEKEND_DEMAND") throw new Error("No pattern in Ringkasan.");
    const { weekendUnits, weekdayUnits, relativeLiftPct } = shown.value;
    const models = mockModels({ HQ: ["delegate_read", { agent: "FINANCE" }], FINANCE: ["get_demand_pattern", {}] });
    for (const target of [{ mode: "PERSONAL", agents: ["FINANCE"] }, { mode: "HQ" }]) {
      const answer = await send(models.resolve, owner, { conversationId: null, message: "Akhir pekan lebih ramai?", target });
      expect(answer.status).toBe("COMPLETED");
      expect(answer.cards[0].typedPayload).toMatchObject({ tool: "get_demand_pattern", status: "ok", data: { id: shown.id, value: { weekendUnits, weekdayUnits, relativeLiftPct }, sampleCount: shown.sampleCount, revision: shown.revision } });
    }
    const staff = mockModels({ STAFF: ["get_my_tasks", {}] });
    await send(staff.resolve, await switchDemoRole(db, owner.actor, "STAFF"), { conversationId: null, message: "Akhir pekan lebih ramai?" });
    expect(staff.seen[0].tools).not.toContain("get_demand_pattern");

    const other = await demo(); // no schedule ran here yet, and the pattern of another outlet does not leak in
    expect(await send(models.resolve, other, { conversationId: null, message: "Akhir pekan lebih ramai?", target: { mode: "PERSONAL", agents: ["FINANCE"] } })).toMatchObject({ status: "AWAITING_INPUT" });
  });

  it("answers staff from the real tasks and promos, without costs, and offers no tool that stores nothing", async () => {
    const owner = await demo();
    const staff = await switchDemoRole(db, owner.actor, "STAFF");
    const offer = await offerId(owner, "Paket Wisuda");
    await send(mockModels(promo(offer, 22_000)).resolve, owner, { conversationId: null, message: "Promo 50 Paket Wisuda harga Rp22.000" });
    const [draft] = await listDrafts(db, owner.actor);
    const task = await createTask(db, owner.actor, { title: "Hitung cup besar", idempotencyKey: "task-1" });

    const { resolve, seen, calls } = mockModels({ STAFF: ["get_my_tasks", {}] });
    const ask = () => send(resolve, staff, { conversationId: null, message: "Tugas saya apa?" });
    const tasks = await ask();
    expect(tasks.cards[0].typedPayload.data).toEqual(expect.arrayContaining([expect.objectContaining({ id: task.id, title: "Hitung cup besar", status: "OPEN" })]));
    expect(tasks.cards[0].typedPayload.data).toHaveLength((await listTasks(db, staff.actor)).length);
    expect(seen[0].tools).toContain("get_my_tasks");
    expect(seen[0].tools).not.toContain("complete_staff_task");

    calls.STAFF = ["get_active_promotions", {}];
    expect((await ask()).cards[0].typedPayload.data).toEqual([]); // the PO is not approved, so the till cannot sell it yet
    await approveDraft(db, owner.actor, draft.id, { idempotencyKey: "approve", version: 1 });
    const promos = await ask();
    expect(promos.cards[0].typedPayload.data).toMatchObject([{ offerId: offer, priceIdr: 22_000 }]);
    expect(JSON.stringify([tasks.events, promos.events])).not.toMatch(/hpp|margin|supplier|totalIdr|unitCost/i);
    expect((await send(resolve, staff, { conversationId: null, message: "Promo", target: { mode: "HQ" } })).status).toBe(403);
  });

  it("does not offer Ops a draft that would reach no page", async () => {
    const owner = await demo();
    const { resolve, seen } = mockModels({ OPS: ["get_related_context", { offerId: await offerId(owner, "Paket Wisuda") }] });
    await send(resolve, owner, { conversationId: null, message: "Bahan Paket Wisuda?", target: { mode: "PERSONAL", agents: ["OPS"] } });
    expect(seen[0].tools).toContain("check_stock");
    expect(seen[0].tools).not.toContain("prepare_po_draft");
  });

  it("remembers the earlier questions of a thread on a new server, and only of that thread", async () => {
    const owner = await demo();
    const { resolve, seen } = mockModels({ OPS: ["get_related_context", { offerId: await offerId(owner, "Paket Wisuda") }] });
    const ask = (message: string, conversationId: string | null) => send(resolve, owner, { conversationId, message, target: { mode: "PERSONAL", agents: ["OPS"] } });
    const { conversationId } = await ask("Bahan Paket Wisuda?", null);
    await ask("Pertanyaan lain", null);
    await ask("Kalau untuk besok?", conversationId);
    expect(seen.at(-1)!.prompt).toContain('Riwayat permintaan: [\\"Bahan Paket Wisuda?\\"]');
    expect(seen.at(-1)!.prompt).not.toContain("Pertanyaan lain");
  });
});

describe("the conversation the Chat HQ page shows", () => {
  it("asks the price once, then points to the stored drafts, and keeps rule-based and AI turns in order", async () => {
    const owner = await demo();
    const offer = await offerId(owner, "Paket Wisuda");
    const models = mockModels(promo(offer, 18_000));
    await runHqChat(db, owner.actor, { clientMessageId: "r", route: "HQ", message: "Berapa margin Paket Wisuda harga Rp22.000?" });
    const asked = await send(models.resolve, owner, { conversationId: null, message: "Promo 50 Paket Wisuda harga Rp18.000 maksimal belanja Rp250.000" });
    const before = await history(models.resolve, owner);
    expect(before.ai).toBe(true);
    expect(before.items.map((m) => [m.role, !!m.ai])).toEqual([["user", false], ["agent", false], ["user", true], ["agent", true]]);
    const card = before.items[3].cards![0];
    expect(card).toMatchObject({ type: "pricing", offerName: "Paket Wisuda", targetQty: 50, actionable: true, budgetIdr: 250_000, replaces: null, question: { conversationId: asked.conversationId } });
    expect(before.items[3].steps!.map((s) => s.tool)).toEqual(["delegate_finance", "evaluate_margin"]);

    const { conversationId, planId, version } = (card as { question: { conversationId: string; planId: string; version: number } }).question;
    Object.assign(models.calls, promo(offer, 22_000));
    await send(models.resolve, owner, { conversationId, action: { type: "SELECT_PRICE", planId, version, priceIdr: 22_000 } });
    const { items } = await history(models.resolve, owner);
    const [draft] = await listDrafts(db, owner.actor);
    expect(items[3].cards![0]).toMatchObject({ actionable: false, closed: true });
    expect(items[3].cards![0]).not.toHaveProperty("question");
    expect(items[5].cards).toMatchObject([{ type: "margin" }, { type: "stock", targetQty: 50, offerName: "Paket Wisuda" }, { type: "approval", draftIds: [draft.id] }, { type: "poster", posterId: `poster-${draft.planId}` }]);
    expect(JSON.stringify(items)).not.toContain("pngBase64");
  });

  it("asks the price of the turn that was sent last, also when an older one is answered after it", async () => {
    const owner = await demo();
    const offer = await offerId(owner, "Paket Wisuda");
    const { conversationId } = await send(mockModels(promo(offer, 22_000)).resolve, owner, { conversationId: null, message: "Berapa margin?" });
    let release = () => {};
    const slow = send(mockModels(promo(offer, 18_000), new Promise<void>((resolve) => { release = resolve; })).resolve, owner, { conversationId, message: "Promo 50 Paket Wisuda harga Rp18.000" });
    await vi.waitFor(async () => expect(await runsOf(owner)).toHaveLength(2));
    const quick = mockModels(promo(offer, 17_000));
    const newer = await send(quick.resolve, owner, { conversationId, message: "Promo 50 Paket Wisuda harga Rp17.000" });
    release();
    const older = await slow;
    expect([older.status, newer.status]).toEqual(["AWAITING_INPUT", "AWAITING_INPUT"]);

    const cardOf = async (runId: string) => (await history(quick.resolve, owner)).items.find((m) => m.role === "agent" && m.ai?.runId === runId)!.cards![0];
    expect(await cardOf(older.runId)).toMatchObject({ actionable: false, closed: true });
    const card = await cardOf(newer.runId);
    expect(card).toMatchObject({ actionable: true, priceIdr: 17_000 });
    const { planId, version } = (card as { question: { planId: string; version: number } }).question;
    Object.assign(quick.calls, promo(offer, 22_000));
    expect((await send(quick.resolve, owner, { conversationId, action: { type: "SELECT_PRICE", planId, version, priceIdr: 22_000 } })).status).not.toBe(409);
  });

  it("asks before it replaces an open plan, and replaces it with the budget the owner named", async () => {
    const owner = await demo();
    const offer = await offerId(owner, "Paket Wisuda");
    const models = mockModels(promo(offer, 22_000));
    await send(models.resolve, owner, { conversationId: null, message: "Promo 50 Paket Wisuda harga Rp22.000" });
    const [first] = await listDrafts(db, owner.actor);
    for (const c of Object.values(models.calls)) (c[1] as { targetQty: number }).targetQty = 40;
    const asked = await send(models.resolve, owner, { conversationId: null, message: "Promo 40 Paket Wisuda harga Rp22.000 maksimal belanja Rp200.000" });
    expect(asked).toMatchObject({ status: "AWAITING_INPUT", text: expect.stringContaining("masih terbuka") });
    expect(await listDrafts(db, owner.actor)).toHaveLength(1);
    const card = (await history(models.resolve, owner)).items.at(-1)!.cards![0];
    expect(card).toMatchObject({ type: "replace", targetQty: 40, priceIdr: 22_000, budgetIdr: 200_000, replaces: { planId: first.planId, version: 1, targetQty: 50, priceIdr: 22_000 } });

    const { question } = card as { question: { conversationId: string; planId: string; version: number } };
    const action = { type: "SELECT_PRICE", planId: question.planId, version: question.version, priceIdr: 22_000 };
    const done = await send(models.resolve, owner, { conversationId: question.conversationId, action });
    expect(done.status).toBe("COMPLETED");
    const drafts = await listDrafts(db, owner.actor);
    expect(drafts.find((d) => d.id === first.id)).toMatchObject({ status: "SUPERSEDED" });
    expect(drafts.find((d) => d.id !== first.id)).toMatchObject({ spendingLimitIdr: 200_000 });
  });

  it("says why a plan over the budget is not stored", async () => {
    const owner = await demo();
    const over = await send(mockModels(promo(await offerId(owner, "Paket Wisuda"), 22_000)).resolve, owner, { conversationId: null, message: "Promo 50 Paket Wisuda harga Rp22.000 maksimal belanja Rp50.000" });
    expect(over).toMatchObject({ status: "AWAITING_INPUT", text: expect.stringMatching(/belum disimpan.*Rp50\.000/) });
    expect(await listDrafts(db, owner.actor)).toEqual([]);
  });

  it("keeps one thread per agent, and shows staff only their own", async () => {
    const owner = await demo();
    const staff = await switchDemoRole(db, owner.actor, "STAFF");
    const item = { offerId: await offerId(owner, "Paket Wisuda") };
    const { resolve } = mockModels({ FINANCE: ["get_offer_cost", item], OPS: ["get_related_context", item], STAFF: ["get_menu_recipe", item], HQ: ["delegate_read", { agent: "OPS" }], CREATIVE: ["preview_promo", { ...item, priceIdr: 22_000 }] });
    for (const agent of ["FINANCE", "OPS", "CREATIVE"]) await send(resolve, owner, { conversationId: null, message: `Halo ${agent}`, target: { mode: "PERSONAL", agents: [agent] } });
    await send(resolve, staff, { conversationId: null, message: "Resep Paket Wisuda?" });
    const mine = await history(resolve, owner);
    expect(mine.items.map((m) => m.route)).toEqual(["FINANCE", "FINANCE", "OPS", "OPS", "CREATIVE", "CREATIVE"]);
    expect(mine.items[1].cards![0]).toMatchObject({ type: "facts", title: "HPP per porsi", rows: expect.arrayContaining([{ label: "Total HPP", value: expect.stringContaining("Rp") }]) });
    const theirs = await history(resolve, staff);
    expect(theirs.items.map((m) => [m.route, m.text])).toEqual([["HQ", "Resep Paket Wisuda?"], ["HQ", "Selesai. Lihat kartu hasil."]]);
    expect(JSON.stringify(theirs)).not.toMatch(/hpp|Rp|supplier|pemasok/i);
    expect((await history(resolve, await demo())).items).toEqual([]);
  });

  it("answers for a run whose server is gone, and says when the AI is off", async () => {
    const owner = await demo();
    const { resolve } = mockModels({ OPS: ["get_related_context", { offerId: await offerId(owner, "Paket Wisuda") }] });
    const { runId } = await send(resolve, owner, { conversationId: null, message: "Halo", target: { mode: "PERSONAL", agents: ["OPS"] } });
    await db.delete(chatMessages).where(and(eq(chatMessages.runId, runId), isNotNull(chatMessages.agent)));
    await db.update(agentRuns).set({ status: "RUNNING", leaseUntil: new Date(0) }).where(eq(agentRuns.id, runId));
    const { items, ai } = await history(createModelResolver({}), owner);
    expect(ai).toBe(false);
    expect(items).toMatchObject([{ role: "user" }, { role: "agent", status: "FAILED" }]);
  });
});

describe("who is let in", () => {
  it("refuses a missing session, another site and an invalid body before a run is reserved", async () => {
    const owner = await demo();
    const chat = createAiChat(async () => db, mockModels({}).resolve);
    const body = { conversationId: null, message: "Halo", clientMessageId: "x" };
    expect((await errorOf(await chat.post(request(null, "/api/chat", body))))[0]).toBe(401);
    expect((await chat.post(request(owner, "/api/chat", body, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await chat.post(request(owner, "/api/chat", { ...body, message: "x".repeat(501) }))).status).toBe(400);
    expect((await chat.post(request(owner, "/api/chat", { ...body, outletId: "other" }))).status).toBe(400);
    expect(await runsOf(owner)).toEqual([]);
  });

  it("refuses a message without credits before it costs a run, and says so to the page", async () => {
    const owner = await demo();
    const models = mockModels(promo(await offerId(owner, "Paket Wisuda"), 22_000));
    let room = false;
    const chat = createAiChat(async () => db, models.resolve, undefined, { hasRoom: async () => room });
    const body = { clientMessageId: "no-credits", message: "Promo 50 Paket Wisuda harga Rp22.000" };
    const page = async () => ((await (await chat.history(request(owner, "/api/plans/chat"))).json()) as { data: { ai: boolean } }).data.ai;
    expect(await errorOf(await chat.post(request(owner, "/api/chat", body)))).toEqual([503, "AI_BUDGET_EXCEEDED"]);
    expect(await page()).toBe(false);
    expect([models.seen.length, (await runsOf(owner)).length]).toEqual([0, 0]);
    room = true;
    expect(await page()).toBe(true);
    expect((await chat.post(request(owner, "/api/chat", body))).status).toBe(200);
  });

  it("asks for room only for the agents of the turn", async () => {
    const owner = await demo(), staff = await switchDemoRole(db, owner.actor, "STAFF"), turns: unknown[] = [];
    const chat = createAiChat(async () => db, mockModels({}).resolve, undefined, { hasRoom: async (turn) => { turns.push(turn); return false; } });
    const send = (session: IssuedSession, body: object) => chat.post(request(session, "/api/chat", { clientMessageId: randomUUID(), message: "Halo", ...body }));
    await send(owner, {});
    await send(owner, { target: { mode: "PERSONAL", agents: ["FINANCE"] } });
    await send(staff, {});
    const hq = { roles: ["HQ", "FINANCE", "OPS"], hasFallback: false };
    expect(turns).toEqual([hq, { roles: ["FINANCE"], hasFallback: true }, { roles: ["STAFF"], hasFallback: true }]);
  });

  it("keeps the page on while one agent still has credits, and refuses only the turns without", async () => {
    const owner = await demo(), staff = await switchDemoRole(db, owner.actor, "STAFF");
    const google = mockModels({ FINANCE: ["get_offer_cost", { offerId: await offerId(owner, "Paket Wisuda") }] });
    const chat = createAiChat(async () => db, google.resolve, undefined, { hasRoom: async ({ roles }) => roles.length === 1 && roles[0] === "FINANCE" });
    const page = async (session: IssuedSession) => ((await (await chat.history(request(session, "/api/plans/chat"))).json()) as { data: { ai: boolean } }).data.ai;
    const send = (body: object) => chat.post(request(owner, "/api/chat", { clientMessageId: randomUUID(), message: "Berapa modalnya?", ...body }));
    expect([await page(owner), await page(staff)]).toEqual([true, false]);
    expect(await errorOf(await send({}))).toEqual([503, "AI_BUDGET_EXCEEDED"]);
    const answer = await send({ target: { mode: "PERSONAL", agents: ["FINANCE"] } });
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain("run.finished");
  });

  it("answers on the fallback model when the credits of the first one are used up", async () => {
    const owner = await demo(), google = mockModels({ FINANCE: ["get_offer_cost", { offerId: await offerId(owner, "Paket Wisuda") }] });
    const empty = createServerModels({ ADAPTION_API_KEY: "test-only", ADAPTION_DAILY_CREDITS: "0.000001", AI_FINANCE_MODEL: "adaption:glm-5.2", AI_FINANCE_FALLBACK_MODEL: "google:x" }, async () => db);
    const chat = createAiChat(async () => db, (role, selection) => (role !== "FINANCE" || selection === "fallback" ? google.resolve(role) : empty.resolve(role)), undefined, empty.chatCredits);
    const answer = await chat.post(request(owner, "/api/chat", { clientMessageId: "fallback", message: "Berapa modalnya?", target: { mode: "PERSONAL", agents: ["FINANCE"] } }));
    expect(answer.status).toBe(200);
    expect(await answer.text()).not.toContain("run.error");
    expect(google.seen.map((s) => s.role)).toEqual(["FINANCE"]);
  });

  it("still gives the answer of a paid message when the connection was lost and the credits are used up", async () => {
    const owner = await demo();
    const models = mockModels(promo(await offerId(owner, "Paket Wisuda"), 22_000));
    let room = true;
    const chat = createAiChat(async () => db, models.resolve, undefined, { hasRoom: async () => room });
    const body = { clientMessageId: "lost-answer", message: "Promo 50 Paket Wisuda harga Rp22.000" };
    await (await chat.post(request(owner, "/api/chat", body))).body!.cancel();
    await vi.waitFor(async () => expect((await runsOf(owner)).map((r) => r.status)).toEqual(["COMPLETED"]), 10_000);
    room = false;
    const calls = models.seen.length;
    const again = await chat.post(request(owner, "/api/chat", body));
    expect(again.status).toBe(200);
    expect(await again.text()).toContain("run.finished");
    expect(await errorOf(await chat.post(request(owner, "/api/chat", { ...body, message: "Pesan lain" })))).toEqual([409, "IDEMPOTENCY_CONFLICT"]);
    expect(await errorOf(await chat.post(request(owner, "/api/chat", { ...body, clientMessageId: "new" })))).toEqual([503, "AI_BUDGET_EXCEEDED"]);
    expect([models.seen.length, (await runsOf(owner)).length]).toEqual([calls, 1]);
  });

  it("says that the chat is off without a model or for a real outlet, and counts nothing", async () => {
    const owner = await demo();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const body = { conversationId: null, message: "Halo", clientMessageId: "x" };
    expect(await errorOf(await createAiChat(async () => db, createModelResolver({})).post(request(owner, "/api/chat", body)))).toEqual([503, "AI_UNAVAILABLE"]);
    log.mockRestore();
    await db.update(workspaces).set({ isDemo: false }).where(eq(workspaces.id, owner.actor.workspaceId));
    expect(await errorOf(await createAiChat(async () => db, mockModels({}).resolve).post(request(owner, "/api/chat", body)))).toEqual([503, "AI_UNAVAILABLE"]);
    expect(await runsOf(owner)).toEqual([]);
  });

  it("keeps the 15 runs of an address after Reset demo", async () => {
    let session = await demo();
    const { resolve } = mockModels({ STAFF: ["get_staff_context", {}], OPS: ["get_staff_context", {}] });
    const from = { "x-forwarded-for": "203.0.113.7" };
    const ask = () => send(resolve, session, { conversationId: null, message: "Halo", target: { mode: "PERSONAL", agents: ["OPS"] } }, from);
    for (let i = 0; i < 15; i++) expect((await ask()).status).not.toBe(429);
    expect((await ask()).status).toBe(429);
    session = await resetDemo(db, session.actor);
    expect((await ask()).status).toBe(429);
  });
});
