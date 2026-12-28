import { ApiFailure, api } from "./api";
import { refreshServerDrafts } from "./server-drafts";
import { refreshBadges } from "./badges";
import { currentSession, movePreset, openOwnBusiness } from "./session-role";
import type { CustomWorkspaceInput, Workspace } from "./workspace-model";
import { actions } from "./workspace-store";

const listeners = new Set<() => void>();

/** Server-backed pages reload when the demo behind them was replaced, by a reset or by another business. */
export function onDemoReset(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What the reset dialogs say. */
export const resetText = (ws: Pick<Workspace, "name" | "presetKey">) =>
  ws.presetKey === "custom"
    ? `${ws.name} dihapus dari server beserta menu, stok, transaksi, draf PO, PO, laporan dan audit log-nya. Kamu kembali ke Kedai Kopi Senja dan bisa membuat usaha baru.`
    : `Transaksi POS, stok, draf PO, PO, evaluasi, laporan, percakapan dan audit log ${ws.name} di server dihapus dan diganti data contoh baru. Usaha lain tidak berubah.`;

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
  reloadPages();
}

/** The business switch in the sidebar. The server goes first, so the pages never show one business under the name of another. */
export async function switchBusiness(ws: Pick<Workspace, "id" | "presetKey">) {
  try {
    await movePreset(ws.presetKey);
  } catch (e) {
    await currentSession().catch(() => undefined); // a business that expired leaves the list
    return actions.notifyError(e instanceof Error ? e.message : "Usaha gagal diganti.");
  }
  actions.setActive(ws.id);
  reloadPages();
}

/** "Buat usaha sendiri". Throws with a message for the form when the server refuses or does not answer. */
export async function createBusiness(input: CustomWorkspaceInput): Promise<void> {
  try {
    await openOwnBusiness(input);
  } catch (e) {
    await currentSession().catch(() => undefined); // it may exist after all, or from another tab: then the list shows it
    throw e;
  }
  actions.notifyOk(`${input.name.trim()} dibuat. Mulai dari komponen, lalu susun produk dan catat penawaran supplier.`);
  reloadPages();
}

function reloadPages() {
  void refreshServerDrafts();
  void refreshBadges();
  listeners.forEach((l) => l());
}
