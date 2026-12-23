"use client";

import { ApiFailure, api } from "@/lib/api";
import { loadServerDrafts, syncSession, useServerDrafts, type ServerDraft } from "@/lib/server-drafts";
import { actions } from "@/lib/workspace-store";
import { DraftCard, DraftView, type DraftActions, type DraftViewData } from "./draft-card";
import { messageOf } from "./server-data";
import { useWorkspace } from "./ui";

export const toDraftView = (d: ServerDraft): DraftViewData => ({
  ...d,
  ...d.items,
  expiresAt: Date.parse(d.expiresAt),
  decidedAt: d.decidedAt ? Date.parse(d.decidedAt) : null,
  rejectReason: d.reason,
});

/** The owner's decisions on a server draft, the same ones wherever the card is shown. */
export function serverDraftActions(id: string, { notify, refresh, before }: { notify: (text: string | null) => void; refresh: () => Promise<unknown>; before?: () => Promise<unknown> }): DraftActions {
  const send = async <T,>(action: string, body: unknown, message: (result: T) => string, idempotencyKey?: string) => {
    notify(null);
    try {
      await before?.();
      const result = await api<T>(`/api/drafts/${id}/${action}`, { body, idempotencyKey });
      notify(message(result));
      await refresh();
      return { ok: true };
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 409) await refresh();
      // The refreshed card already explains what made a STALE draft stale.
      return e instanceof ApiFailure && e.code === "STALE" ? { ok: false } : { ok: false, error: messageOf(e) };
    }
  };
  return {
    // One key per draft: a double click or a retry after a timeout returns the same PO.
    approve: () => send<{ poNumber: string }>("approve", {}, (po) => `${po.poNumber} tercatat. Stok belum berubah sampai barang diterima.`, `approve-${id}`),
    reject: (reason) => send("reject", { reason }, () => "Draf ditolak. Tidak ada PO yang dibuat."),
    revise: (revision) => send<{ version: number }>("revise", revision, (r) => `Revisi disimpan sebagai versi ${r.version}. Versi baru perlu persetujuan sendiri.`),
    recalculate: () => send<{ version: number }>("revise", {}, (r) => `Dihitung ulang dengan data terbaru sebagai versi ${r.version}.`),
  };
}

/** A draft by id outside Persetujuan: the stored one when the server has it, otherwise the browser simulation's. */
export function PoDraftCard({ draftId, compact = false }: { draftId: string; compact?: boolean }) {
  const { ws, role } = useWorkspace();
  const draft = useServerDrafts(ws.presetKey).drafts.find((d) => d.id === draftId);
  if (!draft) return <DraftCard draftId={draftId} compact={compact} />;
  return (
    <DraftView
      draft={toDraftView(draft)}
      plan={draft}
      role={role}
      compact={compact}
      on={serverDraftActions(draftId, {
        notify: (text) => (text ? actions.notifyOk(text) : actions.dismissNotice()),
        // The role on screen is the role the server checks, even right after the demo switch.
        before: () => syncSession(role),
        refresh: async () => loadServerDrafts(await syncSession(role)).catch(() => undefined),
      })}
    />
  );
}
