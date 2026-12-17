"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ClipboardCheck, History, MessagesSquare } from "lucide-react";
import { formatRupiah, formatWib, type DraftStatus } from "@/lib/umkm-engine";
import { actions } from "@/lib/workspace-store";
import { DraftCard } from "./draft-card";
import { Empty, Panel, PanelHead, cx, numCls, tdCls, thCls, useWorkspace } from "./ui";

const FILTERS: (DraftStatus | "ALL")[] = ["ALL", "PENDING", "BLOCKED", "STALE", "EXECUTED", "REJECTED", "SUPERSEDED"];

export function Approvals() {
  const { ws } = useWorkspace();
  const [filter, setFilter] = useState<DraftStatus | "ALL">("ALL");

  // Expiry is time-based: re-check on open and every 30 s.
  useEffect(() => {
    actions.refresh();
    const t = setInterval(() => actions.refresh(), 30000);
    return () => clearInterval(t);
  }, []);

  const order: Record<DraftStatus, number> = { PENDING: 0, STALE: 1, BLOCKED: 2, EXECUTED: 3, REJECTED: 4, SUPERSEDED: 5 };
  const drafts = ws.drafts
    .filter((d) => filter === "ALL" || d.status === filter)
    .sort((a, b) => order[a.status] - order[b.status] || b.createdAt - a.createdAt);
  const count = (s: DraftStatus | "ALL") => (s === "ALL" ? ws.drafts.length : ws.drafts.filter((d) => d.status === s).length);

  return (
    <div className="mx-auto grid max-w-[1320px] gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-w-0 flex-col gap-4">
        <div role="tablist" aria-label="Filter status draf" className="d-scroll -mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
          {FILTERS.map((f) => (
            <button
              key={f}
              role="tab"
              type="button"
              aria-selected={filter === f}
              onClick={() => setFilter(f)}
              className={cx(
                "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors",
                filter === f ? "bg-[var(--d-ink)] text-[var(--d-on-ink)]" : "border border-[var(--d-line)] bg-[var(--d-surface)] hover:bg-[var(--d-soft)]"
              )}
            >
              {f === "ALL" ? "Semua" : f}
              <span className={cx("tabular-nums", filter === f ? "text-white/70" : "text-[var(--d-mute)]")}>{count(f)}</span>
            </button>
          ))}
        </div>
        {drafts.length ? (
          drafts.map((d) => (
            <div key={d.id} id={d.id} className="scroll-mt-20">
              <DraftCard draftId={d.id} />
            </div>
          ))
        ) : (
          <Panel>
            <Empty
              icon={ClipboardCheck}
              title={ws.drafts.length ? "Tidak ada draf dengan status ini." : "Belum ada draf PO. Draf muncul saat Ops menemukan stok kurang."}
              action={
                ws.drafts.length ? null : (
                  <Link href="/dashboard/chat" className="inline-flex h-9 items-center gap-1.5 rounded-[9px] bg-[var(--d-ink)] px-3 text-[13.5px] font-medium text-[var(--d-on-ink)]">
                    <MessagesSquare className="size-4" aria-hidden="true" />
                    Buka Chat HQ
                  </Link>
                )
              }
            />
          </Panel>
        )}
      </div>

      <Panel className="h-fit xl:sticky xl:top-20">
        <PanelHead icon={History} title="Riwayat PO" meta={`${ws.purchaseOrders.length} tercatat`} />
        {ws.purchaseOrders.length ? (
          <div className="d-scroll overflow-x-auto">
            <table className="w-full border-collapse">
              <thead className="bg-[var(--d-canvas)]">
                <tr>
                  <th className={thCls}>Nomor PO</th>
                  <th className={cx(thCls, "text-right")}>Total</th>
                </tr>
              </thead>
              <tbody>
                {[...ws.purchaseOrders].reverse().map((po) => (
                  <tr key={po.id} className="border-t border-[var(--d-line)]">
                    <td className={tdCls}>
                      <span className="font-mono text-[13px] font-medium">{po.poNumber}</span>
                      <span className="block text-[12.5px] text-[var(--d-mute)]">
                        {po.supplierName} · {po.approvedBy === "OWNER" ? "Pemilik" : po.approvedBy}
                      </span>
                      <span className="block font-mono text-[11.5px] text-[var(--d-faint)]">{formatWib(po.createdAt)}</span>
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
