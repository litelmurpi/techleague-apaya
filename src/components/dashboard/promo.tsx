"use client";

import Link from "next/link";
import { useState } from "react";
import { Boxes, Calculator, Check, Copy, Image as ImageIcon, Megaphone, MessagesSquare } from "lucide-react";
import { formatPct, formatQty, formatRupiah, formatWib } from "@/lib/umkm-engine";
import { PosterDownload } from "./poster";
import { Btn, Empty, Meter, PLAN_STATUS_LABEL, Panel, PanelHead, StatusBadge, cx, inputCls, numCls, tdCls, thCls, useWorkspace } from "./ui";

export function Promo() {
  const { ws } = useWorkspace();
  const plans = ws.plans.filter((p) => p.posterId).sort((a, b) => b.createdAt - a.createdAt);
  const [selected, setSelected] = useState<string | null>(null);
  const plan = plans.find((p) => p.id === selected) ?? plans[0];

  if (!plan) {
    return (
      <Panel className="mx-auto max-w-[720px]">
        <Empty
          icon={Megaphone}
          title="Belum ada rencana promo yang lolos margin. Poster dibuat otomatis setelah harga lolos guardrail."
          action={
            <Link href="/dashboard/chat" className="inline-flex h-9 items-center gap-1.5 rounded-[9px] bg-[var(--d-ink)] px-3 text-[13.5px] font-medium text-[var(--d-on-ink)]">
              <MessagesSquare className="size-4" aria-hidden="true" />
              Buka Chat HQ
            </Link>
          }
        />
      </Panel>
    );
  }

  const poster = ws.posters.find((p) => p.id === plan.posterId)!;
  const currentForOffer = ws.posters.find((p) => p.status === "CURRENT" && ws.plans.find((pl) => pl.id === p.planId)?.offerId === plan.offerId);

  return (
    <div className="mx-auto flex max-w-[1320px] flex-col gap-5">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-[260px] flex-col gap-1.5 text-[13px] font-medium">
          Versi rencana
          <select value={plan.id} onChange={(e) => setSelected(e.target.value)} className={inputCls}>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.offerName} v{p.version} · {p.targetQty} paket @ {formatRupiah(p.priceIdr)} · {PLAN_STATUS_LABEL[p.status] ?? p.status}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-2 pb-2">
          <StatusBadge status={plan.status} label={PLAN_STATUS_LABEL[plan.status]} />
          <span className="text-[13px] text-[var(--d-mute)]">{formatWib(plan.createdAt)}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="flex min-w-0 flex-col gap-5">
          <Panel>
            <PanelHead icon={Calculator} title="HPP & margin kotor" meta={`${plan.offerName} · ${plan.targetQty} paket`} />
            <div className="d-scroll overflow-x-auto">
              <table className="w-full min-w-[480px] border-collapse">
                <thead className="bg-[var(--d-canvas)]">
                  <tr>
                    <th className={thCls}>Komponen</th>
                    <th className={cx(thCls, "text-right")}>Takaran/paket</th>
                    <th className={cx(thCls, "text-right")}>Biaya satuan</th>
                    <th className={cx(thCls, "text-right")}>Biaya/paket</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.hppLines.map((l) => (
                    <tr key={l.itemId} className="border-t border-[var(--d-line)]">
                      <td className={tdCls}>{l.name}</td>
                      <td className={cx(tdCls, numCls)}>{formatQty(l.qty, l.baseUnit)}</td>
                      <td className={cx(tdCls, numCls)}>
                        {formatRupiah(l.unitCostIdr)}/{l.baseUnit}
                      </td>
                      <td className={cx(tdCls, numCls)}>{formatRupiah(l.costIdr)}</td>
                    </tr>
                  ))}
                  <tr className="border-t border-[var(--d-line-strong)] font-semibold">
                    <td className={tdCls} colSpan={3}>
                      HPP/paket
                    </td>
                    <td className={cx(tdCls, numCls)}>{formatRupiah(plan.hppIdr)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div className="grid gap-4 border-t border-[var(--d-line)] p-4 sm:grid-cols-[1fr_auto]">
              <div className="flex flex-col gap-2">
                <p className="flex items-baseline justify-between text-[14px]">
                  <span>
                    Harga jual <b className="tabular-nums">{formatRupiah(plan.priceIdr)}</b>
                  </span>
                  <span className={cx("text-[22px] font-semibold tabular-nums", plan.margin.passes ? "text-[var(--d-ok)]" : "text-[var(--d-danger)]")}>
                    {formatPct(plan.margin.marginPct)}
                  </span>
                </p>
                <div className="relative">
                  <Meter value={plan.margin.marginPct} max={100} tone={plan.margin.passes ? "ok" : "danger"} label="Margin kotor" />
                  <span className="absolute -top-1 h-3.5 w-0.5 bg-[var(--d-ink)]" style={{ left: `${plan.margin.thresholdPct}%` }} aria-hidden="true" />
                </div>
                <p className="text-[12.5px] tabular-nums text-[var(--d-mute)]">
                  Batas {formatPct(plan.margin.thresholdPct)} · harga minimum {formatRupiah(plan.margin.minPriceIdr)} · laba kotor target{" "}
                  {formatRupiah((plan.priceIdr - plan.hppIdr) * plan.targetQty)}
                </p>
              </div>
            </div>
            <p className="border-t border-[var(--d-line)] px-4 py-2.5 text-[12.5px] text-[var(--d-mute)]">
              Margin kotor hanya menghitung bahan/barang dan kemasan; belum termasuk sewa, gaji, listrik, pajak PB1/PPN, dan biaya MDR pembayaran.
            </p>
          </Panel>

          {plan.stock ? (
            <Panel>
              <PanelHead icon={Boxes} title="Kebutuhan vs stok" meta="Potret stok saat rencana dibuat" />
              <div className="d-scroll overflow-x-auto">
                <table className="w-full min-w-[480px] border-collapse">
                  <thead className="bg-[var(--d-canvas)]">
                    <tr>
                      <th className={thCls}>Komponen</th>
                      <th className={cx(thCls, "text-right")}>Butuh</th>
                      <th className={cx(thCls, "text-right")}>Stok</th>
                      <th className={cx(thCls, "text-right")}>Kurang</th>
                      <th className={thCls}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.stock.lines.map((l) => (
                      <tr key={l.itemId} className="border-t border-[var(--d-line)]">
                        <td className={tdCls}>
                          {l.name}
                          {l.isPerishable ? <span className="ml-1.5 text-[12px] text-[var(--d-warn)]">mudah basi</span> : null}
                        </td>
                        <td className={cx(tdCls, numCls)}>{formatQty(l.need, l.baseUnit)}</td>
                        <td className={cx(tdCls, numCls)}>{l.stock === null ? "kosong" : formatQty(l.stock, l.baseUnit)}</td>
                        <td className={cx(tdCls, numCls, l.shortage > 0 && "font-medium text-[var(--d-danger)]")}>{formatQty(l.shortage, l.baseUnit)}</td>
                        <td className={tdCls}>
                          <span className={cx("text-[13px] font-medium", l.sufficient ? "text-[var(--d-ok)]" : "text-[var(--d-danger)]")}>{l.sufficient ? "Cukup" : "Kurang"}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {plan.draftIds.length ? (
                <div className="border-t border-[var(--d-line)] px-4 py-2.5">
                  <Link href="/dashboard/approvals" className="text-[13.5px] font-medium text-[var(--d-agent)] underline underline-offset-4">
                    {plan.draftIds.length} draf PO · {formatRupiah(plan.stock.totalIdr)} di Persetujuan
                  </Link>
                </div>
              ) : null}
            </Panel>
          ) : null}

          <CopyPanel wa={poster.copyWa} ig={poster.copyIg} outdated={poster.status === "OUTDATED"} />
        </div>

        <Panel className="h-fit lg:sticky lg:top-20">
          <PanelHead icon={ImageIcon} title="Poster promo" action={<StatusBadge status={poster.status} />} />
          <div className="flex flex-col gap-3 p-4">
            {poster.status === "OUTDATED" && currentForOffer ? (
              <button type="button" className="inline-flex items-center gap-2 self-start text-[13.5px] font-medium text-[var(--d-agent)] underline underline-offset-4" onClick={() => setSelected(currentForOffer.planId)}>
                <ImageIcon className="size-4" aria-hidden="true" />
                Lihat poster v{currentForOffer.planVersion} · {formatRupiah(currentForOffer.priceIdr)}
              </button>
            ) : null}
            <PosterDownload poster={poster} />
          </div>
        </Panel>
      </div>
    </div>
  );
}

function CopyPanel({ wa, ig, outdated }: { wa: string; ig: string; outdated: boolean }) {
  return (
    <Panel>
      <PanelHead icon={Megaphone} title="Copy WA & IG" meta={outdated ? "Versi lama" : undefined} />
      <div className="grid gap-3 p-4 md:grid-cols-2">
        <CopyBox label="WhatsApp" text={wa} />
        <CopyBox label="Instagram" text={ig} />
      </div>
    </Panel>
  );
}

function CopyBox({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-2 rounded-[10px] border border-[var(--d-line)] p-3">
      <p className="text-[13px] font-medium">{label}</p>
      <p className="flex-1 whitespace-pre-wrap text-[14px] leading-6">{text}</p>
      <Btn
        size="sm"
        icon={copied ? Check : Copy}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          } catch {
            setCopied(false);
          }
        }}
        aria-label={`Salin copy ${label}`}
      >
        {copied ? "Tersalin" : "Salin"}
      </Btn>
    </div>
  );
}
