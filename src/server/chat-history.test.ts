import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createPgliteDb } from "@/db/pglite";
import { chatConversations, chatMessages, memberships, users } from "@/db/schema";
import type { Database } from "@/db/types";
import { approveDraft, listDrafts } from "./approvals";
import { listChat } from "./chat-history";
import { createDemoSession, resetDemo, switchDemoRole } from "./demo";
import { runHqChat } from "./hq-chat";
import type { ActorScope } from "./session";

let db: Database;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW }); // code that reads the clock itself is on the same day as the data
  db = await createPgliteDb();
});

const NOW = new Date("2026-12-24T03:00:00.000Z");
const later = (s: number) => new Date(NOW.getTime() + s * 1000);
const owner = async () => (await createDemoSession(db, "kedai-kopi-senja", NOW)).actor;
const say = (actor: ActorScope, clientMessageId: string, message: string, route = "HQ", at = NOW) => runHqChat(db, actor, { clientMessageId, message, route }, at);

describe("stored Chat HQ conversations", () => {
  it("gives back exactly what was shown, per agent and in order, with cards that still point to the drafts", async () => {
    const actor = await owner();
    expect(await listChat(db, actor)).toEqual([]);
    const plan = await say(actor, "1", "Siapkan 50 Paket Wisuda harga Rp22.000.");
    const stock = await say(actor, "2", "Berapa stok untuk 50 Paket Wisuda harga Rp22.000?", "OPS", later(5));
    const price = await say(actor, "3", "Siapkan 50 Paket Wisuda harga Rp18.000.", "HQ", later(9));

    const chat = await listChat(db, actor);
    expect(chat).toEqual([...plan.messages, ...stock.messages, ...price.messages]);
    expect(chat.map((m) => `${m.route} ${m.role}`)).toEqual(["HQ user", "HQ agent", "OPS user", "OPS agent", "HQ user", "HQ agent"]);
    const approval = chat[1].cards!.find((c) => c.type === "approval")!;
    expect(approval.draftIds).toEqual((await listDrafts(db, actor, {}, NOW)).map((d) => d.id));

    // One thread per agent; both messages of a turn share a run.
    expect(await db.select().from(chatConversations).where(eq(chatConversations.outletId, actor.outletId))).toHaveLength(2);
    const [q, a] = await db.select().from(chatMessages).where(eq(chatMessages.createdAt, later(9)));
    expect(q.runId).toBe(a.runId);
    // A later decision changes the draft, not what was said.
    await approveDraft(db, actor, approval.draftIds[0], { idempotencyKey: "k", version: 1 }, later(10));
    expect(await listChat(db, actor)).toEqual(chat);
  });

  it("stores a repeated message once and a refused one not at all", async () => {
    const actor = await owner();
    await say(actor, "1", "Siapkan 50 Paket Wisuda harga Rp22.000.");
    await say(actor, "1", "Siapkan 50 Paket Wisuda harga Rp22.000.");
    await expect(say(actor, "1", "Pesan lain")).rejects.toMatchObject({ status: 409 });
    await expect(say(actor, "2", "")).rejects.toMatchObject({ status: 400 });
    expect(await listChat(db, actor)).toHaveLength(2);
  });

  it("belongs to one owner: not to staff, another owner of the outlet, or another outlet", async () => {
    const actor = await owner();
    await say(actor, "1", "Siapkan 50 Paket Wisuda harga Rp22.000.");
    const staff = (await switchDemoRole(db, actor, "STAFF")).actor;
    await expect(listChat(db, staff)).rejects.toMatchObject({ status: 403 });
    expect(await listChat(db, await owner())).toEqual([]);

    const [partner] = await db.insert(users).values({ email: `partner-${actor.outletId}@demo.invalid`, name: "Pemilik kedua", passwordHash: "!" }).returning();
    await db.insert(memberships).values({ userId: partner.id, workspaceId: actor.workspaceId, outletId: actor.outletId, role: "OWNER" });
    const second = { ...actor, userId: partner.id };
    expect(await listChat(db, second)).toEqual([]);
    await say(second, "2", "Berapa margin Paket Wisuda?", "FINANCE");
    expect((await listChat(db, second)).map((m) => m.route)).toEqual(["FINANCE", "FINANCE"]);
    expect(await listChat(db, actor)).toHaveLength(2);
    // Sending is as private as reading: the same id and text is a message of their own, not a look at the partner's reply.
    const [mine] = await listChat(db, actor);
    const same = await say(second, "1", "Siapkan 50 Paket Wisuda harga Rp22.000.");
    expect([same.replayed, same.plan]).toEqual([false, null]); // the shared plan is still open, so it is not replaced either
    expect(same.messages.map((m) => m.id)).not.toContain(mine.id);
    expect(await listChat(db, second)).toHaveLength(4);
    expect(await listChat(db, actor)).toHaveLength(2);
    expect(await say(actor, "1", "Siapkan 50 Paket Wisuda harga Rp22.000.")).toMatchObject({ replayed: true, messages: [{ id: mine.id }, {}] });
  });

  it("leaves out threads of the AI chat, and a reset removes everything", async () => {
    const actor = await owner();
    await say(actor, "1", "Berapa margin Paket Wisuda?");
    const [ai] = await db.insert(chatConversations).values({ outletId: actor.outletId, userId: actor.userId, route: "HQ", source: "AI" }).returning();
    await db.insert(chatMessages).values({ conversationId: ai.id, runId: ai.id, text: "halo", contentJson: {} });
    expect(await listChat(db, actor)).toHaveLength(2);

    const fresh = (await resetDemo(db, actor, NOW)).actor;
    expect(await listChat(db, fresh)).toEqual([]);
    expect(await db.select().from(chatConversations).where(eq(chatConversations.outletId, actor.outletId))).toEqual([]);
    expect(await db.select().from(chatMessages).where(eq(chatMessages.conversationId, ai.id))).toEqual([]);
  });
});
