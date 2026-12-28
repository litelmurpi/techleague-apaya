import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBusiness, resetDemoSession, switchBusiness } from "./demo-reset";
import { currentSession, startDemoSession, switchRole } from "./session-role";
import { actions, getState } from "./workspace-store";

/** A stand-in for the server: one session cookie with a role, or none. */
let serverRole: "OWNER" | "STAFF" | null;
let serverPreset: string;
let own: { id: string; name: string; businessType: string } | null;
let calls: string[];
let hold: Promise<void> | null;

beforeEach(() => {
  serverRole = null;
  serverPreset = "kedai-kopi-senja";
  own = null;
  calls = [];
  hold = null;
  vi.stubGlobal("window", {});
  vi.stubGlobal("fetch", async (path: string, init: { method: string; body?: string }) => {
    calls.push(`${init.method} ${path}`);
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (path === "/api/demo/business") {
      if (own) return reply(409, { error: { code: "BUSINESS_EXISTS", message: `Kamu sudah punya ${own.name}.` } });
      const { name, businessType } = JSON.parse(init.body!);
      own = { id: "w-own", name, businessType };
      [serverRole, serverPreset] = ["OWNER", "custom"];
    }
    if (path === "/api/demo") [serverRole, serverPreset, own] = ["OWNER", JSON.parse(init.body!).presetKey ?? "kedai-kopi-senja", null];
    if (path === "/api/demo/reset" && serverPreset === "custom") [serverPreset, own] = ["kedai-kopi-senja", null];
    if (!serverRole) return reply(401, { error: { code: "UNAUTHENTICATED", message: "Sesi tidak ditemukan." } });
    if (path === "/api/demo/role") serverRole = JSON.parse(init.body!).role;
    if (path === "/api/demo/preset") serverPreset = JSON.parse(init.body!).presetKey;
    const res = reply(200, { data: { items: [], actor: { role: serverRole }, isDemo: true, workspace: { presetKey: serverPreset }, ownBusiness: own, outlet: { name: "Kedai", marginThresholdPct: 40, spendingLimitIdr: null } } });
    if (path === "/api/session") await hold;
    return res;
  });
  actions.adoptRole("OWNER");
  actions.setActive("ws-kopi-senja");
});
afterEach(() => vi.unstubAllGlobals());

describe("session role", () => {
  it("a reloaded page takes the STAFF role of its session and never re-issues it as OWNER", async () => {
    serverRole = "STAFF"; // the page itself starts as OWNER
    await currentSession();
    expect(getState().role).toBe("STAFF");
    expect(serverRole).toBe("STAFF");
    expect(calls).toEqual(["GET /api/session"]);
  });

  it("choosing a role moves the server session first, and a failure leaves the role alone", async () => {
    serverRole = "OWNER";
    await switchRole("STAFF");
    expect([serverRole, getState().role]).toEqual(["STAFF", "STAFF"]);
    vi.stubGlobal("fetch", async () => Promise.reject(new Error("offline")));
    await switchRole("OWNER");
    expect(getState().role).toBe("STAFF");
    expect(getState().notice?.kind).toBe("error");
  });

  it("a session read that started before the switch does not undo it", async () => {
    serverRole = "OWNER";
    let release = () => {};
    hold = new Promise((r) => (release = r));
    const slow = currentSession();
    await switchRole("STAFF");
    release();
    await slow;
    expect(getState().role).toBe("STAFF");
  });

  it("choosing a business moves the server session first, and a failure leaves the business alone", async () => {
    serverRole = "OWNER";
    await switchBusiness({ id: "ws-kopi-pagi", presetKey: "kedai-kopi-pagi" });
    expect([serverPreset, getState().activeId]).toEqual(["kedai-kopi-pagi", "ws-kopi-pagi"]);
    vi.stubGlobal("fetch", async () => Promise.reject(new Error("offline")));
    await switchBusiness({ id: "ws-kopi-senja", presetKey: "kedai-kopi-senja" });
    expect(getState().activeId).toBe("ws-kopi-pagi");
    expect(getState().notice?.kind).toBe("error");
  });

  it("a reloaded page shows the business of its session, and signed out the choice is only simulated", async () => {
    await switchBusiness({ id: "ws-kopi-pagi", presetKey: "kedai-kopi-pagi" });
    expect([serverPreset, getState().activeId]).toEqual(["kedai-kopi-senja", "ws-kopi-pagi"]);
    serverRole = "OWNER";
    await currentSession();
    expect(getState().activeId).toBe("ws-kopi-senja");
  });

  const TERAS = { name: "Kopi Teras", businessType: "FNB" as const, marginThresholdPct: 40, spendingLimitIdr: null };
  const listed = () => getState().workspaces.map((w) => w.name);

  it("a business the visitor makes opens at once, stays in the list, and a second one is refused", async () => {
    await createBusiness(TERAS);
    expect(getState()).toMatchObject({ activeId: "w-own", role: "OWNER" });
    expect(getState().workspaces.at(-1)).toMatchObject({ name: "Kopi Teras", presetKey: "custom", policy: { marginThresholdPct: 40, spendingLimitIdr: null } });
    await switchBusiness({ id: "ws-kopi-pagi", presetKey: "kedai-kopi-pagi" });
    await currentSession();
    expect([getState().activeId, listed().at(-1)]).toEqual(["ws-kopi-pagi", "Kopi Teras"]);
    await expect(createBusiness({ ...TERAS, name: "Kopi Lain" })).rejects.toThrow("Kamu sudah punya Kopi Teras.");
    expect(listed().filter((n) => n.startsWith("Kopi "))).toEqual(["Kopi Teras"]);
  });

  it("a reload finds the business again, and a reset or an ended session removes it", async () => {
    await createBusiness(TERAS);
    actions.reset(); // the page starts without it, as after a reload
    expect(listed()).not.toContain("Kopi Teras");
    await currentSession();
    expect(getState().activeId).toBe("w-own");

    await resetDemoSession();
    await currentSession();
    expect([getState().activeId, listed().includes("Kopi Teras")]).toEqual(["ws-kopi-senja", false]);

    await createBusiness(TERAS);
    await startDemoSession({ presetKey: "custom" }); // its session ended: the example comes back
    await currentSession();
    expect([getState().activeId, listed().includes("Kopi Teras")]).toEqual(["ws-kopi-senja", false]);
  });

  it("signed out, the role is only simulated, and starting a demo keeps the chosen one", async () => {
    await switchRole("STAFF");
    expect([serverRole, getState().role]).toEqual([null, "STAFF"]);
    await startDemoSession({});
    expect([serverRole, getState().role]).toEqual(["STAFF", "STAFF"]);
  });
});
