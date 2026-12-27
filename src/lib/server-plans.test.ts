import { describe, expect, it } from "vitest";
import { evaluateCampaign } from "./umkm-engine";
import { addChatReply, mergeServerChat, mergeServerPlans, type ServerPlan } from "./server-plans";
import { evaluablePlans, perishableNamesFor, presetKedaiKopiSenja, runHq } from "./workspace-model";

const base = presetKedaiKopiSenja(0);
const plan = (id: string, version: number, over: Partial<ServerPlan> = {}): ServerPlan => ({
  id, version, offerName: "Paket Wisuda", targetQty: 50, priceIdr: 22_000, hppIdr: 12_500, budgetIdr: null, status: "DRAFT",
  supersedesPlanId: null, draftIds: [`d-${id}`], posSales: { units: 0, cogsIdr: 0, transactions: 0, ref: "r" }, evaluations: [], createdAt: new Date(version * 1000).toISOString(), ...over,
});
const posters = (ws: typeof base) => Object.fromEntries(ws.posters.map((p) => [p.planId, p.status]));

describe("server plans in the browser workspace", () => {
  it("gives a stored plan its poster and local menu, once, however often it is read", () => {
    const once = mergeServerPlans(base, [plan("a", 1)], [{ planId: "a", status: "PENDING" }]);
    const ws = mergeServerPlans(once, [plan("a", 1)], [{ planId: "a", status: "PENDING" }]);
    expect(ws.plans).toHaveLength(1);
    expect(ws.plans[0]).toMatchObject({ status: "AWAITING_APPROVAL", posterId: "poster-a", onServer: true });
    expect(ws.posters).toHaveLength(1);
    expect(ws.posters[0]).toMatchObject({ status: "CURRENT", priceIdr: 22_000 });
    expect(perishableNamesFor(ws, ws.plans[0].offerId)).toEqual(["Susu Oat"]);
  });

  it("follows the owner's decisions: approved plans become evaluable, and only the newest standing plan keeps its poster", () => {
    const ws = mergeServerPlans(base, [plan("a", 1)], [{ planId: "a", status: "PENDING" }]);
    const approved = mergeServerPlans(ws, [plan("a", 1, { status: "EXECUTED" })], [{ planId: "a", status: "EXECUTED" }]);
    expect(evaluablePlans(approved).map((p) => p.id)).toEqual(["a"]);
    const revised = mergeServerPlans(ws, [plan("b", 2, { priceIdr: 23_000 }), plan("a", 1, { status: "SUPERSEDED" })], [{ planId: "b", status: "PENDING" }]);
    expect(posters(revised)).toEqual({ a: "OUTDATED", b: "CURRENT" });
    expect(posters(mergeServerPlans(ws, [plan("a", 1, { status: "REJECTED" })], []))).toEqual({ a: "OUTDATED" });
    // STALE as viewed, although the stored plan still says DRAFT
    expect(mergeServerPlans(ws, [plan("a", 1)], [{ planId: "a", status: "STALE" }]).plans[0].status).toBe("STALE");
  });

  it("drops plans of a demo that no longer exists and keeps browser-only ones", () => {
    const simulated = runHq(base, "Siapkan 10 Paket Wisuda harga Rp22.000.", "HQ", { role: "OWNER", now: 0 });
    const ws = mergeServerPlans(simulated, [plan("a", 1)], []);
    const fresh = mergeServerPlans(ws, [], []);
    expect(fresh.plans.map((p) => p.id)).toEqual(simulated.plans.map((p) => p.id));
    expect(fresh.posters).toHaveLength(1);
  });

  it("shows the evaluations stored on the server, the latest one last, next to those of browser-only plans", () => {
    const stored = (id: string, at: number, units: number) => ({
      ...evaluateCampaign(50, units, 22_000, 12_500), id, planId: "a", planVersion: 1, source: "POS" as const, posUnits: units, isSynthetic: true, createdAt: new Date(at).toISOString(),
    });
    const local = { ...base, evaluations: [{ ...stored("local", 1, 1), planId: "simulated", offerName: "Kopi", recommendations: [], createdAt: 1 }] };
    const listed = [plan("a", 1, { status: "EXECUTED", posSales: { units: 9, cogsIdr: 112_500, transactions: 4, ref: "r" }, evaluations: [stored("new", 3000, 9), stored("old", 2000, 5)] })];
    const ws = mergeServerPlans(mergeServerPlans(local, listed, []), listed, []);
    expect(ws.evaluations.map((e) => e.id)).toEqual(["local", "old", "new"]);
    expect(ws.evaluations.at(-1)).toMatchObject({ offerName: "Paket Wisuda", createdAt: 3000, actualUnitsSold: 9 });
    expect(ws.plans[0].posSales).toMatchObject({ units: 9 });
    expect(mergeServerPlans(ws, [], []).evaluations.map((e) => e.id)).toEqual(["local"]);
  });

  it("adds a chat reply whether or not its plan was already listed", () => {
    const sim = runHq(base, "Siapkan 50 Paket Wisuda harga Rp22.000.", "HQ", { role: "OWNER", now: 0 });
    const reply = { messages: sim.chat, plan: { ...sim.plans[0], id: "a", offerId: "server-uuid", draftIds: ["d-a"], posterId: "poster-a", onServer: true as const } };
    for (const ws of [base, mergeServerPlans(base, [plan("a", 1)], [])]) {
      const next = addChatReply(ws, reply);
      expect(next.chat).toHaveLength(2);
      expect(next.plans).toHaveLength(1);
      expect(next.plans[0]).toMatchObject({ offerId: "paket-wisuda", posterId: "poster-a" });
      expect(next.plans[0].hppLines).toHaveLength(3);
      expect(next.posters).toHaveLength(1);
      expect(addChatReply(next, reply).chat).toHaveLength(2); // the same reply again adds nothing
    }
  });

  it("replaces the stored conversation as a whole and keeps simulated messages in time order", () => {
    const at = (id: string, time: number) => ({ id, role: "user" as const, route: "HQ" as const, text: id, at: time });
    const simulated = { ...base, chat: [at("sim", 2)] };
    const first = mergeServerChat(simulated, [at("a", 1), at("b", 3)]);
    expect(first.chat.map((m) => m.id)).toEqual(["a", "sim", "b"]);
    expect(mergeServerChat(first, [at("c", 4)]).chat.map((m) => m.id)).toEqual(["sim", "c"]); // another demo
    expect(mergeServerChat(first, []).chat).toEqual(simulated.chat);
  });
});
