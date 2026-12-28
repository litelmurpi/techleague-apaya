import { ApiFailure, api } from "./api";
import { scopePendingWrites } from "./pending-writes";
import type { BusinessType, CustomWorkspaceInput, Role } from "./workspace-model";
import { actions, getState } from "./workspace-store";

// The role and the business belong to the server session. The browser shows them and never changes them on its own: only
// the visitor choosing one does, so reloading a STAFF session cannot turn it back into an OWNER one.

export type Session = {
  actor: { role: Role; userId: string };
  isDemo: boolean;
  workspace: { presetKey: string | null };
  /** The business this visitor made, also while they look at another one. */
  ownBusiness: { id: string; name: string; businessType: BusinessType } | null;
  /** The limits are for the owner only. */
  outlet: { id: string; name: string; marginThresholdPct?: number; spendingLimitIdr?: number | null };
};

/** Goes up at the start and end of every switch, so a session read from around a switch is not mistaken for the new role. */
let switches = 0;

/** Reads the session and shows its role and business. */
export async function currentSession(): Promise<Session> {
  const before = switches;
  const session = await api<Session>("/api/session");
  scopePendingWrites(session);
  if (switches === before) adopt(session);
  return session;
}

function adopt(session: Session) {
  if (getState().role !== session.actor.role) actions.adoptRole(session.actor.role);
  actions.adoptBusiness(session);
}

/** Moves the server session to what the visitor chose. Signed out there is no session, and only the browser simulation has a role and a business. */
async function move(path: string, body: { role: Role } | { presetKey: string }): Promise<Session | null> {
  switches++;
  try {
    return await api<Session>(path, { body });
  } catch (e) {
    if (!(e instanceof ApiFailure && e.status === 401)) throw e;
    return null;
  } finally {
    switches++;
  }
}

export const moveSession = (role: Role) => move("/api/demo/role", { role });
/** The demo of another example business. The one they leave keeps its data on the server. */
export const movePreset = (presetKey: string) => move("/api/demo/preset", { presetKey });

/** "Buat usaha sendiri": an empty business on the server. It also starts the session of a visitor who has none. */
export async function openOwnBusiness({ name, businessType, marginThresholdPct, spendingLimitIdr }: CustomWorkspaceInput): Promise<void> {
  switches++;
  try {
    adopt(await api<Session>("/api/demo/business", { body: { name, businessType, marginMinPct: marginThresholdPct, spendingLimitIdr } }));
  } finally {
    switches++;
  }
}

/** The role switch in the sidebar. The screen changes only once the server has. */
export async function switchRole(role: Role): Promise<void> {
  try {
    await moveSession(role);
    actions.setRole(role);
  } catch (e) {
    actions.notifyError(e instanceof Error ? e.message : "Peran gagal diganti.");
  }
}

/**
 * A new demo starts as OWNER; a visitor who had already chosen Staf stays Staf. A business they made was part of the
 * session that ended, so from there they start again at the first example.
 */
export async function startDemoSession({ presetKey }: { presetKey?: string }): Promise<void> {
  await api("/api/demo", { body: presetKey === "custom" ? {} : { presetKey } });
  if (getState().role !== "OWNER") await moveSession(getState().role);
}
