import { useSyncExternalStore } from "react";
import { ApiFailure, api } from "./api";
import { fetchBusinessData } from "./business-data";
import type { ServerPlan } from "./server-plans";
import type { DraftStatus } from "./umkm-engine";
import type { PoDraft, Role } from "./workspace-model";
import { actions } from "./workspace-store";

// The PO drafts stored on the server, shared by Chat HQ, Ringkasan, Persetujuan and the sidebar badge.

export type Session = { actor: { role: Role }; isDemo: boolean; workspace: { presetKey: string | null }; outlet: { name: string } };

export type ServerDraft = Pick<PoDraft, "id" | "planId" | "planVersion" | "offerName" | "supplierName" | "totalIdr" | "planTotalIdr" | "spendingLimitIdr" | "blockReasons" | "staleDiff" | "poNumber"> & {
  status: DraftStatus;
  targetQty: number;
  priceIdr: number;
  items: Pick<PoDraft, "items" | "unsourced">;
  reason: string | null;
  expiresAt: string;
  decidedAt: string | null;
  createdAt: string;
  /** The plan that replaced this draft's plan. */
  supersededBy: string | null;
};

/** `presetKey`: undefined = not known yet, null = signed out. STAFF has a session but no drafts. */
type State = { presetKey: string | null | undefined; drafts: ServerDraft[] };
const UNKNOWN: State = { presetKey: undefined, drafts: [] };
let state = UNKNOWN;
let latest = 0;
const listeners = new Set<() => void>();

function set(next: State) {
  state = next;
  listeners.forEach((l) => l());
}

/** The demo role switch in the sidebar also moves the server session, so permissions are the real ones. */
export async function syncSession(role: Role): Promise<Session> {
  const session = await api<Session>("/api/session");
  return session.isDemo && session.actor.role !== role ? api<Session>("/api/demo/role", { body: { role } }) : session;
}

/** Reads drafts and plans for this session and brings the plans into the matching browser workspace. */
export async function loadServerDrafts(session: Session): Promise<ServerDraft[]> {
  const run = ++latest;
  const { presetKey } = session.workspace;
  if (session.actor.role !== "OWNER") {
    set({ presetKey, drafts: [] });
    return [];
  }
  const [{ items }, plans] = await Promise.all([
    api<{ items: Omit<ServerDraft, "supersededBy">[] }>("/api/drafts"),
    api<{ items: ServerPlan[] }>("/api/plans"),
  ]);
  const drafts = items.map((d) => ({ ...d, supersededBy: plans.items.find((p) => p.supersedesPlanId === d.planId)?.id ?? null }));
  // An older, slower load never overwrites a newer one.
  if (run === latest) {
    actions.mergeServerPlans(presetKey, plans.items, drafts);
    set({ presetKey, drafts });
  }
  return drafts;
}

/** Drafts, plans and Data Usaha for this session. Best effort: signed out simply means no drafts, and a failed refresh keeps what is on screen. */
export async function refreshServerDrafts(role: Role): Promise<void> {
  try {
    const session = await syncSession(role);
    // Data first: the plans that follow are matched to the menu by name.
    if (session.actor.role === "OWNER") actions.syncBusinessData(session.workspace.presetKey, await fetchBusinessData());
    await loadServerDrafts(session);
  } catch (e) {
    if (e instanceof ApiFailure && e.status === 401) set({ presetKey: null, drafts: [] });
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const NONE: ServerDraft[] = [];

/** Server drafts of the workspace on screen. `linked` = this workspace is the one the server session belongs to. */
export function useServerDrafts(presetKey: string) {
  const s = useSyncExternalStore(subscribe, () => state, () => UNKNOWN);
  const linked = s.presetKey === presetKey;
  return { linked, known: s.presetKey !== undefined, signedIn: typeof s.presetKey === "string", drafts: linked ? s.drafts : NONE };
}

/** Drafts that still need the owner, for the badge next to Persetujuan. */
export function useOpenDrafts(): number {
  const { drafts } = useSyncExternalStore(subscribe, () => state, () => UNKNOWN);
  return drafts.filter((d) => d.status === "PENDING" || d.status === "BLOCKED" || d.status === "STALE").length;
}
