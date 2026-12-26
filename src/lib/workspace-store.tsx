"use client";

// The document owns this demo session across client-side navigation.
// All business rules live in workspace-model.ts / umkm-engine.ts; this file only holds state.

import { useEffect, useSyncExternalStore } from "react";
import {
  AUTOMATION_RUN_LIMIT,
  createAutomation,
  createCustomWorkspace,
  nextAutomationSlot,
  presetAutomations,
  presetKedaiKopiPagi,
  presetKedaiKopiSenja,
  presetTokoRitelKaryaLokal,
  refreshStaleness,
  toggleAutomationStatus,
  triggerAutomationNow,
  validateAutomation,
  type ActionResult,
  type AutomationInput,
  type ChatMessage,
  type PromoPlan,
  type Role,
  type Workspace,
} from "./workspace-model";

import { mergeBusinessData, type BusinessData } from "./business-data";
import { addChatReply, mergeServerChat, mergeServerPlans, type ServerPlan } from "./server-plans";
import type { Session } from "./session-role";
import type { DraftStatus } from "./umkm-engine";

export type Notice = { kind: "ok" | "error"; text: string; at: number };

export type AppState = {
  v: 1;
  role: Role;
  activeId: string;
  workspaces: Workspace[];
  notice: Notice | null;
};

export function initialState(now: number): AppState {
  return {
    v: 1,
    role: "OWNER",
    activeId: "ws-kopi-senja",
    workspaces: [presetKedaiKopiSenja(now), presetKedaiKopiPagi(now), presetTokoRitelKaryaLokal(now)],
    notice: null,
  };
}

let state: AppState | null = null;
const listeners = new Set<() => void>();

export function restoreWorkspace(ws: Workspace): Workspace {
  return {
    ...ws,
    automations: Array.isArray(ws.automations)
      ? ws.automations.filter((job) => !validateAutomation(job) && typeof job.id === "string"
        && typeof job.active === "boolean" && Number.isFinite(job.createdAt))
      : presetAutomations(ws.presetKey, ws.createdAt),
    automationRuns: Array.isArray(ws.automationRuns) ? ws.automationRuns.slice(-AUTOMATION_RUN_LIMIT) : [],
  };
}

function load(): AppState {
  if (typeof window === "undefined") throw new Error("Sesi demo hanya tersedia di browser.");
  return state ??= initialState(Date.now());
}

function commit(next: AppState) {
  state = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** null during SSR / first hydration pass, then the in-memory session. */
export function useAppState(): AppState | null {
  return useSyncExternalStore(subscribe, load, () => null);
}

export function getState(): AppState {
  return load();
}

export function activeWorkspace(s: AppState): Workspace {
  return s.workspaces.find((w) => w.id === s.activeId) ?? s.workspaces[0];
}

function noticeFrom(result: ActionResult): Notice {
  return { kind: result.ok ? "ok" : "error", text: result.message, at: Date.now() };
}

function updatePreset(presetKey: string | null, fn: (ws: Workspace) => Workspace) {
  const s = load();
  commit({ ...s, workspaces: s.workspaces.map((w) => (w.presetKey === presetKey ? fn(w) : w)) });
}

export const actions = {
  /** Replaces the active workspace with the output of a pure transition. */
  apply<Result extends ActionResult>(fn: (ws: Workspace, role: Role, now: number) => { ws: Workspace; result?: Result } | Workspace, { showNotice = true } = {}): Result | undefined {
    const s = load();
    const ws = activeWorkspace(s);
    const out = fn(ws, s.role, Date.now());
    const nextWs = "ws" in out ? out.ws : out;
    const result = "ws" in out ? out.result : undefined;
    let notice = result && (showNotice || !result.ok) ? noticeFrom(result) : s.notice;
    const stale = (w: Workspace) => w.drafts.filter((d) => d.status === "STALE").length;
    const newlyStale = stale(nextWs) - stale(ws);
    if (showNotice && notice && result?.ok && newlyStale > 0) notice = { ...notice, text: `${notice.text} ${newlyStale} draf PENDING kini STALE karena data berubah.` };
    commit({ ...s, workspaces: s.workspaces.map((w) => (w.id === ws.id ? nextWs : w)), notice });
    return result;
  },
  createAutomation(input: AutomationInput) {
    return actions.apply((ws, role, now) => createAutomation(ws, input, { role, now }));
  },
  toggleAutomationStatus(id: string) {
    return actions.apply((ws, role, now) => toggleAutomationStatus(ws, id, { role, now }));
  },
  triggerAutomationNow(id: string) {
    return actions.apply((ws, role, now) => {
      const { ws: next, result, run } = triggerAutomationNow(ws, id, { role, now });
      return { ws: next, result: { ...result, run } };
    }, { showNotice: false });
  },
  /** Shows the role of the server session, without a message: the visitor did not do anything. */
  adoptRole(role: Role) {
    commit({ ...load(), role });
  },
  /** Shows the business of the server session, also after a reload, and lists the one the visitor made. */
  adoptBusiness({ workspace, ownBusiness: own, outlet }: Pick<Session, "workspace" | "ownBusiness" | "outlet">) {
    const s = load();
    const known = s.workspaces.find((w) => w.presetKey === "custom");
    let workspaces = s.workspaces;
    if (known?.id !== own?.id) {
      workspaces = workspaces.filter((w) => w !== known);
      // The rest of its data follows with `syncBusinessData`.
      const policy = { marginThresholdPct: outlet.marginThresholdPct ?? 35, spendingLimitIdr: outlet.spendingLimitIdr ?? null };
      if (own) workspaces = [...workspaces, createCustomWorkspace({ name: own.name, businessType: own.businessType, ...policy }, own.id, Date.now())];
    }
    const activeId = workspaces.find((w) => w.presetKey === workspace.presetKey)?.id ?? s.activeId;
    if (workspaces !== s.workspaces || activeId !== s.activeId) commit({ ...s, workspaces, activeId });
  },
  setRole(role: Role) {
    commit({ ...load(), role, notice: { kind: "ok", text: role === "OWNER" ? "Masuk sebagai Pemilik." : "Masuk sebagai Staf. Persetujuan PO dan kebijakan terkunci.", at: Date.now() } });
  },
  setActive(id: string) {
    const s = load();
    if (s.workspaces.some((w) => w.id === id)) commit({ ...s, activeId: id, notice: null });
  },
  enterDemo(workspaceId: string, role: Role) {
    const s = load();
    commit({ ...s, activeId: s.workspaces.some((w) => w.id === workspaceId) ? workspaceId : s.activeId, role, notice: null });
  },
  /** Re-checks expiry/data drift of PENDING drafts in the active workspace. */
  refresh() {
    const s = load();
    const ws = activeWorkspace(s);
    const next = refreshStaleness(ws, Date.now());
    if (next !== ws) commit({ ...s, workspaces: s.workspaces.map((w) => (w.id === ws.id ? next : w)) });
  },
  /** Plans stored on the server, for the workspace the server session belongs to. */
  mergeServerPlans(presetKey: string | null, plans: ServerPlan[], drafts: { planId: string; status: DraftStatus }[]) {
    updatePreset(presetKey, (ws) => mergeServerPlans(ws, plans, drafts));
  },
  syncBusinessData(presetKey: string | null, data: BusinessData) {
    updatePreset(presetKey, (ws) => mergeBusinessData(ws, data, Date.now()));
  },
  addChatReply(presetKey: string, reply: { messages: ChatMessage[]; plan: PromoPlan | null }) {
    updatePreset(presetKey, (ws) => addChatReply(ws, reply));
  },
  mergeServerChat(presetKey: string | null, messages: ChatMessage[]) {
    updatePreset(presetKey, (ws) => mergeServerChat(ws, messages));
  },
  notifyOk(text: string) {
    commit({ ...load(), notice: { kind: "ok", text, at: Date.now() } });
  },
  notifyError(text: string) {
    commit({ ...load(), notice: { kind: "error", text, at: Date.now() } });
  },
  dismissNotice() {
    const s = load();
    if (s.notice) commit({ ...s, notice: null });
  },
  reset() {
    const s = load();
    const fresh = initialState(Date.now());
    const activeId = fresh.workspaces.some((w) => w.id === s.activeId) ? s.activeId : fresh.activeId;
    commit({ ...fresh, activeId, role: s.role, notice: { kind: "ok", text: "Sesi demo dipulihkan ke data awal.", at: Date.now() } });
  },
};

export function useActiveWorkspace() {
  const s = useAppState();
  return s ? { state: s, ws: activeWorkspace(s), role: s.role } : null;
}

/** Runs the simulated automations. `paused` for a business on the server, whose schedules run there. */
export function useAutomationScheduler(paused: boolean) {
  useEffect(() => {
    if (paused) return;
    // shortcut: current-minute slots run while the demo is mounted, use a server scheduler for unattended runs.
    function runDue() {
      const s = load();
      if (s.role !== "OWNER") return;
      const ws = activeWorkspace(s);
      const now = Date.now();
      const slot = Math.floor(now / 60_000) * 60_000;
      let next = ws;
      for (const job of ws.automations) {
        if (!job.active || job.createdAt > slot || nextAutomationSlot(job, slot - 1) !== slot) continue;
        next = triggerAutomationNow(next, job.id, { role: s.role, now, scheduledAt: slot }).ws;
      }
      if (next !== ws) commit({ ...s, workspaces: s.workspaces.map((w) => w.id === ws.id ? next : w) });
    }
    runDue();
    const interval = window.setInterval(runDue, 15_000);
    return () => window.clearInterval(interval);
  }, [paused]);
}
