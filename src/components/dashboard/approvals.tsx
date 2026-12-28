"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { ClipboardCheck, FilePlus, History } from "lucide-react";
import { ApiFailure, api } from "@/lib/api";
import { loadServerDrafts, type ServerDraft } from "@/lib/server-drafts";
import { formatRupiah, formatWib, type DraftStatus } from "@/lib/umkm-engine";
import { DraftView } from "./draft-card";
import { serverDraftActions, toDraftView } from "./po-draft-card";
import { ErrorText, OwnerOnly, ServerGate, messageOf, useIdempotentWrite, useServerData, type Session } from "./server-data";
import { Btn, Empty, Field, Panel, PanelHead, cx, inputCls, numCls, tdCls, thCls } from "./ui";

const FILTERS: (DraftStatus | "ALL")[] = ["ALL", "PENDING", "BLOCKED", "STALE", "EXECUTED", "REJECTED", "SUPERSEDED"];
const ORDER: Record<DraftStatus, number> = { PENDING: 0, STALE: 1, BLOCKED: 2, EXECUTED: 3, REJECTED: 4, SUPERSEDED: 5 };

type PurchaseOrder = { id: string; poNumber: string; supplierName: string; totalIdr: number; createdAt: string };
type Offer = { id: string; name: string; priceIdr: number | null };
/** null = the session is STAFF, which the server refuses to show any of this. */
type ApprovalData = { outlet: string; drafts: ServerDraft[]; orders: PurchaseOrder[]; offers: Offer[] } | null;

async function fetchApprovals(session: Session): Promise<ApprovalData> {
  if (session.actor.role !== "OWNER") return null;
  const [drafts, orders, catalog] = await Promise.all([
    loadServerDrafts(session),
    api<{ items: PurchaseOrder[] }>("/api/purchase-orders"),
    api<{ items: Offer[] }>("/api/catalog"),
  ]);
  return { outlet: session.outlet.name, drafts, orders: orders.items, offers: catalog.items };
}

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
          <OwnerOnly>Hanya Pemilik yang dapat melihat dan memutuskan draf PO.</OwnerOnly>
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

  return (
    <div className="mx-auto grid max-w-[1320px] gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] text-[var(--d-mute)]">{data.outlet}</p>
          <Btn icon={FilePlus} aria-expanded={creating} onClick={() => setCreating((v) => !v)}>
            Buat rencana
          </Btn>
        </div>
        {creating && !data.offers.length ? (
          <Panel>
            <Empty icon={ClipboardCheck} title="Belum ada menu untuk dihitung." action={<Link href="/dashboard/data" className="text-[14px] font-medium underline underline-offset-2">Isi menu di Data Usaha</Link>} />
          </Panel>
        ) : creating ? (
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
          drafts.map((d) => <DraftView key={d.id} draft={toDraftView(d)} plan={d} role="OWNER" on={serverDraftActions(d, { notify: setNotice, refresh })} />)
        ) : (
          <Panel>
            <Empty icon={ClipboardCheck} title={data.drafts.length ? "Tidak ada draf dengan status ini." : "Belum ada draf PO. Draf dari Chat HQ atau Buat rencana muncul di sini saat bahannya kurang."} />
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

/** Starts a plan without Chat HQ. */
function PlanForm({ offers, onCreated }: { offers: Offer[]; onCreated: (message: string) => Promise<void> }) {
  const [offerId, setOfferId] = useState(offers[0]?.id ?? "");
  const [target, setTarget] = useState("");
  const [price, setPrice] = useState(String(offers[0]?.priceIdr ?? ""));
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
        {error ? (
          <div className="sm:col-span-4">
            <ErrorText>{error}</ErrorText>
          </div>
        ) : null}
      </form>
    </Panel>
  );
}
