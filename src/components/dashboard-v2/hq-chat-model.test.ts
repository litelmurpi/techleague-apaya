import { describe, expect, it } from "vitest";
import { approveDraft, presetKedaiKopiSenja, reviseDraft, runHq, runPlanFromChat, type Card } from "@/lib/workspace-model";
import { draftsForCard, stepLabel, threadMessages, threadNeedsAction } from "./hq-chat-model";

const owner = { role: "OWNER" as const, now: Date.UTC(2026, 11, 14, 3) };

describe("Chat HQ view mapping", () => {
  it("labels steps in business words", () => {
    expect(stepLabel("get_offer_cost")).toBe("Hitung HPP");
    expect(stepLabel("some_new_tool")).toBe("some new tool");
  });

  it("splits the workspace chat into routing threads and flags owner actions", () => {
    let ws = runHq(presetKedaiKopiSenja(owner.now), "Siapkan 50 Paket Wisuda harga Rp18.000.", "HQ", owner);
    ws = runHq(ws, "Berapa HPP Paket Wisuda?", "FINANCE", owner);
    expect(threadMessages(ws, "HQ").map((m) => m.role)).toEqual(["user", "agent"]);
    expect(threadMessages(ws, "FINANCE")).toHaveLength(2);
    expect(threadNeedsAction(ws, "HQ")).toBe(true); // price options waiting
    expect(threadNeedsAction(ws, "FINANCE")).toBe(false);

    const card = threadMessages(ws, "HQ").at(-1)!.cards!.find((c): c is Extract<Card, { type: "pricing" }> => c.type === "pricing")!;
    ws = runPlanFromChat(ws, { offerId: card.offerId, targetQty: card.targetQty, priceIdr: 22_000, budgetIdr: card.budgetIdr ?? null }, "Pakai harga Rp22.000.", owner);
    const draft = ws.drafts.find((d) => d.status === "PENDING")!;
    expect(draft.totalIdr).toBe(240_000);
    expect(threadNeedsAction(ws, "HQ")).toBe(true); // pending draft
    ws = approveDraft(ws, draft.id, { role: "OWNER", idempotencyKey: `approve-${draft.id}`, now: owner.now }).ws;
    expect(threadNeedsAction(ws, "HQ")).toBe(false);
  });

  it("shows a revision made from a chat card under that card, without repeating drafts other messages show", () => {
    let ws = runHq(presetKedaiKopiSenja(owner.now), "Siapkan 50 Paket Wisuda harga Rp22.000.", "HQ", owner);
    const card = ws.chat.at(-1)!.cards!.find((c): c is Extract<Card, { type: "approval" }> => c.type === "approval")!;
    const first = ws.drafts[0];
    const alt = first.items[0].alternatives[0];
    ws = reviseDraft(ws, first.id, { role: "OWNER", now: owner.now, revision: { supplierOverrides: { [first.items[0].itemId]: alt.quoteId } } }).ws;
    const ids = draftsForCard(ws, card.draftIds);
    expect(ids[0]).toBe(first.id);
    expect(ids.slice(1).map((id) => ws.drafts.find((d) => d.id === id)!.supplierName)).toEqual([alt.supplierName]);
    // a later plan from a new chat message keeps its own card
    ws = runHq(ws, "Siapkan 40 Paket Wisuda harga Rp22.000.", "HQ", owner);
    expect(draftsForCard(ws, card.draftIds)).toEqual(ids);
  });
});
