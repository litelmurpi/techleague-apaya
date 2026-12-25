"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ClipboardCheck, FilePlus, History, Lock } from "lucide-react";
import { ApiFailure, api } from "@/lib/api";
import { setOpenDrafts } from "@/lib/open-drafts";
import { formatRupiah, formatWib, type DraftStatus } from "@/lib/umkm-engine";
import { DraftView, type DraftActions, type DraftViewData } from "./draft-card";
import { ErrorText, ServerGate, messageOf, useIdempotentWrite, useServerData, type Session } from "./server-data";
import { Btn, Empty, Field, Panel, PanelHead, cx, inputCls, numCls, tdCls, thCls, useWorkspace } from "./ui";

const FILTERS: (DraftStatus | "ALL")[] = ["ALL", "PENDING", "BLOCKED", "STALE", "EXECUTED", "REJECTED", "SUPERSEDED"];
const ORDER: Record<DraftStatus, number> = { PENDING: 0, STALE: 1, BLOCKED: 2, EXECUTED: 3, REJECTED: 4, SUPERSEDED: 5 };

type ServerDraft = Omit<DraftViewData, "items" | "unsourced" | "expiresAt" | "decidedAt" | "rejectReason"> & {
  targetQty: number;
  priceIdr: number;
  items: Pick<DraftViewData, "items" | "unsourced">;
  reason: string | null;
  expiresAt: string;
  decidedAt: string | null;
};
type PurchaseOrder = { id: string; poNumber: string; supplierName: string; totalIdr: number; createdAt: string };
type Offer = { id: string; name: string; priceIdr: number | null };
/** null = the session is STAFF, which the server refuses to show any of this. */
type ApprovalData = { outlet: string; drafts: ServerDraft[]; orders: PurchaseOrder[]; offers: Offer[] } | null;

async function fetchApprovals(session: Session): Promise<ApprovalData> {
  if (session.actor.role !== "OWNER") {
    setOpenDrafts([]);
    return null;
  }
  const [drafts, orders, catalog] = await Promise.all([
    api<ServerDraft[]>("/api/drafts"),
    api<PurchaseOrder[]>("/api/purchase-orders"),
    api<{ items: Offer[] }>("/api/catalog"),
  ]);
  setOpenDrafts(drafts);
  return { outlet: session.outlet.name, drafts, orders, offers: catalog.items };
}

const toView = (d: ServerDraft): DraftViewData => ({
  ...d,
  ...d.items,
  expiresAt: Date.parse(d.expiresAt),
  decidedAt: d.decidedAt ? Date.parse(d.decidedAt) : null,
  rejectReason: d.reason,
});

export function Approvals() {
  const source = useServerData(fetchApprovals);
  const { poll } = source;
  const ready = source.load.state === "ready";

  // Expiry and stock change over time: the server re-checks freshness on every read.
  useEffect(() => {
    if (!ready) return;
    const t = setInterval(poll, 30_000);
    return () => clearInterval(t);
  }, [ready, poll]);

  return (
    <ServerGate source={source} label="persetujuan" signedOut="Draf dan PO tersimpan di server. Mulai sesi demo untuk membuat outlet contoh milikmu sendiri.">
      {(data) =>
        data ? (
          <Queue data={data} refresh={source.refresh} />
        ) : (
          <Panel className="mx-auto max-w-[640px]">
            <Empty icon={Lock} title="Hanya Pemilik yang dapat melihat dan memutuskan draf PO." />
          </Panel>
        )
      }
    </ServerGate>
  );
}

function Queue({ data, refresh }: { data: NonNullable<ApprovalData>; refresh: () => Promise<void> }) {
  const [filter, setFilter] = useState<DraftStatus | "ALL">("ALL");
  const [creating, setCreating] = useState(data.drafts.length === 0);
  const [notice, setNotice] = useState<string | null>(null);

  const drafts = data.drafts
    .filter((d) => filter === "ALL" || d.status === filter)
    .sort((a, b) => ORDER[a.status] - ORDER[b.status]); // the server already sorts newest first
  const count = (s: DraftStatus | "ALL") => (s === "ALL" ? data.drafts.length : data.drafts.filter((d) => d.status === s).length);

  const actionsFor = ({ id, planVersion: version }: ServerDraft): DraftActions => {
    const send = async <T,>(action: string, body: unknown, message: (result: T) => string, idempotencyKey?: string) => {
      setNotice(null);
      try {
        const result = await api<T>(`/api/drafts/${id}/${action}`, { body, idempotencyKey });
        setNotice(message(result));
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
      approve: () => send<PurchaseOrder>("approve", { version }, (po) => `${po.poNumber} tercatat. Stok belum berubah sampai barang diterima.`, `approve-${id}`),
      reject: (reason) => send("reject", { version, reason }, () => "Draf ditolak. Tidak ada PO yang dibuat."),
      revise: (revision) => send<{ version: number }>("revise", revision, (r) => `Revisi disimpan sebagai versi ${r.version}. Versi baru perlu persetujuan sendiri.`),
      recalculate: () => send<{ version: number }>("revise", {}, (r) => `Dihitung ulang dengan data terbaru sebagai versi ${r.version}.`),
    };
  };

  return (
    <div className="mx-auto grid max-w-[1320px] gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] text-[var(--d-mute)]">{data.outlet}</p>
          <Btn icon={FilePlus} aria-expanded={creating} onClick={() => setCreating((v) => !v)}>
            Buat rencana
          </Btn>
        </div>
        {creating ? (
          <PlanForm
            offers={data.offers}
            onCreated={async (message) => {
              setNotice(message);
              setCreating(false);
              setFilter("ALL");
              await refresh();
            }}
          />
        ) : null}
        <p role="status" className={notice ? "rounded-[10px] bg-[var(--d-ok-bg)] px-3 py-2 text-[13.5px] text-[var(--d-ok)]" : "sr-only"}>
          {notice}
        </p>
        <div role="group" aria-label="Filter status draf" className="d-scroll -mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={cx(
                "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors",
                filter === f ? "bg-[var(--d-ink)] text-[var(--d-on-ink)]" : "border border-[var(--d-line)] bg-[var(--d-surface)] hover:bg-[var(--d-soft)]"
              )}
            >
              {f === "ALL" ? "Semua" : f}
              <span className={cx("tabular-nums", filter === f ? "opacity-70" : "text-[var(--d-mute)]")}>{count(f)}</span>
            </button>
          ))}
        </div>
        {drafts.length ? (
          drafts.map((d) => <DraftView key={d.id} draft={toView(d)} plan={d} role="OWNER" on={actionsFor(d)} />)
        ) : (
          <Panel>
            <Empty icon={ClipboardCheck} title={data.drafts.length ? "Tidak ada draf dengan status ini." : "Belum ada draf PO. Draf muncul saat bahan untuk sebuah rencana kurang."} />
          </Panel>
        )}
      </div>

      <Panel className="h-fit xl:sticky xl:top-20">
        <PanelHead icon={History} title="Riwayat PO" meta={`${data.orders.length} tercatat`} />
        {data.orders.length ? (
          <div className="d-scroll overflow-x-auto">
            <table className="w-full border-collapse">
              <thead className="bg-[var(--d-canvas)]">
                <tr>
                  <th className={thCls}>Nomor PO</th>
                  <th className={cx(thCls, "text-right")}>Total</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.map((po) => (
                  <tr key={po.id} className="border-t border-[var(--d-line)]">
                    <td className={tdCls}>
                      <span className="font-mono text-[13px] font-medium">{po.poNumber}</span>
                      <span className="block text-[12.5px] text-[var(--d-mute)]">{po.supplierName} · Pemilik</span>
                      <span className="block font-mono text-[11.5px] text-[var(--d-faint)]">{formatWib(Date.parse(po.createdAt))}</span>
                    </td>
                    <td className={cx(tdCls, numCls, "font-medium")}>{formatRupiah(po.totalIdr)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={History} title="Belum ada PO. PO hanya terbit setelah Pemilik menyetujui draf PENDING." />
        )}
      </Panel>
    </div>
  );
}

/** Starts a plan on the server. Prefilled from the latest Chat HQ plan, which still lives in the browser only. */
function PlanForm({ offers, onCreated }: { offers: Offer[]; onCreated: (message: string) => Promise<void> }) {
  const { ws } = useWorkspace();
  const chatPlan = ws.plans.filter((p) => p.status !== "SUPERSEDED").at(-1);
  const chatOffer = chatPlan && offers.find((o) => o.name === chatPlan.offerName);
  const [offerId, setOfferId] = useState((chatOffer ?? offers[0])?.id ?? "");
  const [target, setTarget] = useState(chatOffer ? String(chatPlan.targetQty) : "");
  const [price, setPrice] = useState(String((chatOffer ? chatPlan.priceIdr : offers[0]?.priceIdr) ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const write = useIdempotentWrite();
  const digits = (v: string) => v.replace(/\D/g, "");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const plan = await write<{ planStatus: "READY" | "DRAFT"; draftIds: string[]; replayed: boolean }>("/api/plans", {
        offerId,
        targetQty: Number(target),
        priceIdr: Number(price),
      });
      await onCreated(
        plan.replayed
          ? "Rencana ini sudah tersimpan dari percobaan sebelumnya, jadi tidak dibuat dua kali. Kirim lagi kalau memang mau rencana baru yang sama."
          : plan.planStatus === "READY" ? `Stok cukup untuk ${target} porsi, jadi tidak perlu PO.` : `${plan.draftIds.length} draf PO dibuat. Belum ada pembelian sampai kamu menyetujui.`
      );
    } catch (err) {
      const floor = err instanceof ApiFailure && err.code === "MARGIN_FAIL" ? (err.details as { margin?: { minPriceIdr?: number } })?.margin?.minPriceIdr : undefined;
      setError(floor ? `${messageOf(err)} Harga minimum ${formatRupiah(floor)}.` : messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel>
      <form onSubmit={submit} className="d-step-in grid gap-3 p-4 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
        <Field label="Paket atau menu">
          <select
            value={offerId}
            onChange={(e) => {
              setOfferId(e.target.value);
              setPrice(String(offers.find((o) => o.id === e.target.value)?.priceIdr ?? ""));
            }}
            className={inputCls}
          >
            {offers.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Target porsi">
          <input required inputMode="numeric" value={target} onChange={(e) => setTarget(digits(e.target.value))} placeholder="50" className={inputCls} />
        </Field>
        <Field label="Harga jual (Rp)">
          <input required inputMode="numeric" value={price} onChange={(e) => setPrice(digits(e.target.value))} className={inputCls} />
        </Field>
        <Btn type="submit" variant="primary" disabled={busy || !offerId}>
          {busy ? "Menghitung…" : "Hitung stok"}
        </Btn>
        {chatOffer ? <p className="text-[12.5px] text-[var(--d-mute)] sm:col-span-4">Diisi dari rencana terakhir di Chat HQ.</p> : null}
        {error ? (
          <div className="sm:col-span-4">
            <ErrorText>{error}</ErrorText>
          </div>
        ) : null}
      </form>
    </Panel>
  );
}
