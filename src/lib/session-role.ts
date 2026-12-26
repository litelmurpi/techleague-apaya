import { ApiFailure, api } from "./api";
import { scopePendingWrites } from "./pending-writes";
import type { Role } from "./workspace-model";
import { actions, getState } from "./workspace-store";

// The role and the business belong to the server session. The browser shows them and never changes them on its own: only
// the visitor choosing one does, so reloading a STAFF session cannot turn it back into an OWNER one.

export type Session = { actor: { role: Role; userId: string }; isDemo: boolean; workspace: { presetKey: string | null }; outlet: { id: string; name: string } };

/** Goes up at the start and end of every switch, so a session read from around a switch is not mistaken for the new role. */
let switches = 0;

/** Reads the session and shows its role and business. */
export async function currentSession(): Promise<Session> {
  const before = switches;
  const session = await api<Session>("/api/session");
  scopePendingWrites(session);
  if (switches === before) {
    if (getState().role !== session.actor.role) actions.adoptRole(session.actor.role);
    actions.adoptPreset(session.workspace.presetKey);
  }
  return session;
}

/** Moves the server session to what the visitor chose. Signed out there is no session, and only the browser simulation has a role and a business. */
async function move(path: string, body: { role: Role } | { presetKey: string }): Promise<void> {
  switches++;
  try {
    await api(path, { body });
  } catch (e) {
    if (!(e instanceof ApiFailure && e.status === 401)) throw e;
  } finally {
    switches++;
  }
}

export const moveSession = (role: Role) => move("/api/demo/role", { role });
/** The demo of another example business. The one they leave keeps its data on the server. */
export const movePreset = (presetKey: string) => move("/api/demo/preset", { presetKey });

/** The role switch in the sidebar. The screen changes only once the server has. */
export async function switchRole(role: Role): Promise<void> {
  try {
    await moveSession(role);
    actions.setRole(role);
  } catch (e) {
    actions.notifyError(e instanceof Error ? e.message : "Peran gagal diganti.");
  }
}

/** A new demo starts as OWNER; a visitor who had already chosen Staf stays Staf. */
export async function startDemoSession(body: { presetKey?: string }): Promise<void> {
  await api("/api/demo", { body });
  if (getState().role !== "OWNER") await moveSession(getState().role);
}
