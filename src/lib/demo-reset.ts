import { ApiFailure, api } from "./api";
import { refreshServerDrafts } from "./server-drafts";
import { refreshOpenTasks } from "./staff-tasks";
import { actions } from "./workspace-store";

const listeners = new Set<() => void>();

/** Server-backed pages reload when the demo behind them was replaced. */
export function onDemoReset(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * "Reset demo": a fresh workspace on the server, then the browser simulation. The server goes first, so a
 * failure leaves both sides as they were instead of half reset.
 */
export async function resetDemoSession() {
  try {
    await api("/api/demo/reset", { body: {} });
  } catch (e) {
    // 401 = no server session yet, so only the browser simulation has something to reset.
    if (!(e instanceof ApiFailure && e.status === 401)) {
      const reason = e instanceof ApiFailure && e.status !== 0 ? e.message : "Server tidak menjawab.";
      actions.notifyError(`Demo belum direset. ${reason}`);
      return;
    }
  }
  actions.reset();
  void refreshServerDrafts();
  void refreshOpenTasks();
  listeners.forEach((l) => l());
}
