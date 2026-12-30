"use client";

// The document owns this demo session across client-side navigation.
// All business rules live in workspace-model.ts / umkm-engine.ts; this file only holds state.

import { useEffect, useSyncExternalStore } from "react";
import {
  createCustomWorkspace,
  nextAutomationSlot,presetKedaiKopiSenja,
  presetTokoRitelKaryaLokal,
  triggerAutomationNow,type ActionResult,
  type CustomWorkspaceInput,
  type Role,
  type Workspace
} from "./workspace-model";

export type Akun = { nama: string; email: string };
/** Akun buatan sendiri. Yang disimpan hanya sidik password, di memori, dan hilang saat halaman dimuat ulang. */
export type AkunSendiri = Akun & { id: string; garam: string; sidik: string; peran: Role; /** Hanya untuk staf: tempatnya bekerja. */ usahaId?: string };
/** Tautan sekali pakai. Di server yang disimpan hanya sidik tokennya. */
export type Tautan = { id: string; token: string; sampai: number } & ({ jenis: "RESET"; akunId: string } | { jenis: "UNDANGAN"; nama: string; email: string; usahaId: string });
type AppState = {
  /** null = sesi demo. */
  masuk: string | null;
  terdaftar: AkunSendiri[];
  tautan: Tautan[];
  akun: Record<Role, Akun>;
  role: Role;
  activeId: string;
  workspaces: Workspace[];
};

function initialState(now: number): AppState {
  return {
    masuk: null,
    terdaftar: [],
    tautan: [],
    akun: { OWNER: { nama: "Rina Pratama", email: "rina@kedaikopisenja.id" }, STAFF: { nama: "Sari Wulandari", email: "sari@kedaikopisenja.id" } },
    role: "OWNER",
    activeId: "ws-kopi-senja",
    workspaces: [presetKedaiKopiSenja(now), presetTokoRitelKaryaLokal(now)],
  };
}

let state: AppState | null = null;
const listeners = new Set<() => void>();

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
function useAppState(): AppState | null {
  return useSyncExternalStore(subscribe, load, () => null);
}

export function getState(): AppState {
  return load();
}

export function activeWorkspace(s: AppState): Workspace {
  return s.workspaces.find((w) => w.id === s.activeId) ?? usahaKu(s)[0];
}
/** Usaha yang boleh dibuka sesi ini. */
export const usahaKu = (s: AppState): Workspace[] => { const a = akunKini(s); return s.workspaces.filter((w) => (a?.peran === "STAFF" ? w.id === a.usahaId : (w.pemilik ?? null) === s.masuk)); };
export const akunKini = (s: AppState): AkunSendiri | undefined => s.terdaftar.find((a) => a.id === s.masuk);

export const actions = {
  /** Replaces the active workspace with the output of a pure transition. */
  apply<Result extends ActionResult>(fn: (ws: Workspace, role: Role, now: number) => { ws: Workspace; result?: Result } | Workspace): Result | undefined {
    const s = load();
    const ws = activeWorkspace(s);
    const out = fn(ws, s.role, Date.now());
    const nextWs = "ws" in out ? out.ws : out;
    const result = "ws" in out ? out.result : undefined;
    commit({ ...s, workspaces: s.workspaces.map((w) => (w.id === ws.id ? nextWs : w)) });
    return result;
  },
  /** Akun baru langsung masuk dengan satu usaha kosong miliknya. */
  daftar(akun: AkunSendiri, usaha: CustomWorkspaceInput) {
    const s = load(), now = Date.now();
    const ws: Workspace = { ...createCustomWorkspace(usaha, `ws-custom-${now}`, now), pemilik: akun.id };
    commit({ ...s, terdaftar: [...s.terdaftar, akun], workspaces: [...s.workspaces, ws], masuk: akun.id, activeId: ws.id, role: "OWNER" });
  },
  masukAkun(id: string) {
    const s = load(), a = s.terdaftar.find((x) => x.id === id)!;
    commit({ ...s, masuk: id, activeId: usahaKu({ ...s, masuk: id })[0].id, role: a.peran });
  },
  masukDemo(role: Role) {
    commit({ ...load(), masuk: null, activeId: "ws-kopi-senja", role });
  },
  ubahSidik(id: string, garam: string, sidik: string) {
    const s = load();
    commit({ ...s, terdaftar: s.terdaftar.map((a) => (a.id === id ? { ...a, garam, sidik } : a)) });
  },
  simpanTautan(t: Tautan) {
    const s = load();
    commit({ ...s, tautan: [...s.tautan.filter((x) => x.id !== t.id), t] });
  },
  /** Undangan diterima: akunnya jadi, tautannya hangus. */
  terimaUndangan(akun: AkunSendiri, tautanId: string) {
    const s = load();
    commit({ ...s, terdaftar: [...s.terdaftar, akun], tautan: s.tautan.filter((x) => x.id !== tautanId) });
  },
  /** Mencabut undangan, tautan, atau akun staf. */
  cabut(id: string) {
    const s = load();
    commit({ ...s, tautan: s.tautan.filter((x) => x.id !== id), terdaftar: s.terdaftar.filter((a) => a.id !== id || a.peran !== "STAFF") });
  },
  /** Mengubah profil akun yang sedang masuk. */
  setAkun(akun: Akun) {
    const s = load();
    if (s.masuk) commit({ ...s, terdaftar: s.terdaftar.map((a) => (a.id === s.masuk ? { ...a, ...akun } : a)) });
    else commit({ ...s, akun: { ...s.akun, [s.role]: akun } });
  },
  setRole(role: Role) {
    commit({ ...load(), role });
  },
  setActive(id: string) {
    const s = load();
    if (usahaKu(s).some((w) => w.id === id)) commit({ ...s, activeId: id });
  },
  /** Adds a ready workspace once, without opening it. */
  addWorkspace(ws: Workspace) {
    const s = load();
    if (!s.workspaces.some((w) => w.id === ws.id)) commit({ ...s, workspaces: [...s.workspaces, ws] });
  },
  /** Removes a business the visitor made. The example businesses stay; Reset demo restores those. */
  removeWorkspace(id: string): boolean {
    const s = load();
    if (s.role !== "OWNER" || s.masuk || !id.startsWith("ws-custom-") || !usahaKu(s).some((w) => w.id === id)) return false;
    const workspaces = s.workspaces.filter((w) => w.id !== id);
    commit({ ...s, workspaces, activeId: s.activeId === id ? workspaces[0].id : s.activeId });
    return true;
  },
  createWorkspace(input: CustomWorkspaceInput) {
    const s = load();
    const now = Date.now();
    const ws: Workspace = { ...createCustomWorkspace(input, `ws-custom-${now}`, now), ...(s.masuk ? { pemilik: s.masuk } : {}) };
    commit({ ...s, workspaces: [...s.workspaces, ws], activeId: ws.id, role: "OWNER" });
  },
  reset() {
    const s = load();
    if (s.masuk) return;
    const awal = initialState(Date.now());
    commit({ ...awal, role: s.role, akun: s.akun, terdaftar: s.terdaftar, tautan: s.tautan, workspaces: [...awal.workspaces, ...s.workspaces.filter((w) => w.pemilik)] });
  },
};

export function useActiveWorkspace() {
  const s = useAppState();
  return s ? { state: s, ws: activeWorkspace(s), role: s.role } : null;
}

export function useAutomationScheduler() {
  useEffect(() => {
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
  }, []);
}
