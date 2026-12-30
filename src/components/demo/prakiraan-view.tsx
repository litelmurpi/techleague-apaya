"use client";
// Kartu prakiraan di Laporan: berapa yang kira-kira terjual, bahan apa yang bakal kurang, lalu belanjanya.

import { CalendarClock, ClipboardCheck, PackageCheck, PackagePlus, ShoppingCart } from "lucide-react";
import { formatQty } from "./mesin/umkm-engine";
import type { Workspace } from "./mesin/workspace-model";
import { Judul, Kosong, Kotak, type Panel } from "./bagian";
import { ramah } from "./bahasa";
import { drafTerbuka } from "./belanja-model";
import { kedaiKini, pintu, useKirim } from "./pintu";
import { ID_PRAKIRAAN, MIN_HARI, prakiraan } from "./prakiraan";

const F_TGL = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "UTC" });
const F_HARI = new Intl.DateTimeFormat("id-ID", { weekday: "short", timeZone: "UTC" });
const F_RP = new Intl.NumberFormat("id-ID", { notation: "compact", maximumFractionDigits: 1 });

export function KartuPrakiraan({ ws, now, onPanel }: { ws: Workspace; now: number; onPanel: (p: Panel) => void }) {
  const p = prakiraan(ws, now), { sibuk, galat, kirim } = useKirim("Belanja belum disiapkan. Coba lagi.");
  const puncak = Math.max(1, ...p.harian.map((h) => h.porsi)), bisa = p.kurang.filter((k) => k.supplier && !k.draftId);
  const siapkan = async () => {
    if (!(await kirim(() => pintu.siapkanBelanja()))) return;
    const w = kedaiKini(), d = drafTerbuka(w).find((x) => w.plans.find((y) => y.id === x.planId)?.offerId === ID_PRAKIRAAN);
    if (d) onPanel({ type: "po", id: d.id });
  };
  const sub = "text-[13px] font-medium";
  return (
    <Kotak label="Prakiraan 7 hari" className="@container p-5 max-sm:p-4">
      <Judul icon={CalendarClock} extra={<span className="cb-muted ml-auto text-[13px]">{F_TGL.format(Date.parse(p.dari))} sampai {F_TGL.format(Date.parse(p.sampai))}</span>}>Prakiraan 7 hari</Judul>
      {!p.siap ? <Kosong icon={CalendarClock} teks={`Data belum cukup, baru ${p.hariData} dari ${MIN_HARI} hari penjualan`} /> : (
        <div className="mt-4 grid gap-x-10 gap-y-6 @[620px]:grid-cols-2 @[940px]:grid-cols-3">
          <div className="flex flex-col">
            <p className="text-[27px] font-semibold leading-tight tracking-[-0.03em]">Sekitar {p.porsi.toLocaleString("id-ID")} porsi</p>
            <p className="cb-muted">Omzet sekitar Rp{F_RP.format(p.omzet)}</p>
            <ul className="mt-4 grid flex-1 grid-cols-7 items-end gap-2" aria-label="Porsi per hari">{p.harian.map((h) => (
              <li key={h.at} className="grid gap-1 text-center text-[12.5px]"><b className="font-semibold">{h.porsi}</b><i className="block rounded-[7px] bg-[var(--cb-text)]" style={{ height: Math.max(4, (h.porsi / puncak) * 64) }} aria-hidden="true" /><span className="cb-muted">{F_HARI.format(Date.parse(h.at))}</span></li>
            ))}</ul>
          </div>
          <div>
            <h3 className={sub}>Menu</h3>
            <ul className="mt-1 divide-y divide-[var(--cb-line)]">{p.menu.slice(0, 5).map((m) => <li key={m.id} className="flex items-baseline justify-between gap-3 py-2"><span className="min-w-0 truncate">{m.nama}</span><span className="flex-none"><b className="font-semibold">{m.porsi} porsi</b><span className="cb-muted text-[12.5px]">, pekan lalu {m.lalu}</span></span></li>)}</ul>
          </div>
          <div className="@[620px]:max-[1180px]:col-span-full">
            <h3 className={sub}>Bahan yang bakal kurang</h3>
            {p.kurang.length ? (
              <ul className="mt-1 divide-y divide-[var(--cb-line)]">{p.kurang.map((k) => (
                <li key={k.itemId} className="flex min-h-[46px] items-center justify-between gap-3 py-1.5"><span className="min-w-0"><b className="block truncate font-semibold">{k.nama}</b><span className="cb-muted text-[12.5px]">Kurang {formatQty(k.kurang, k.unit)}</span></span>
                  {k.draftId ? <button type="button" className="cb-btn cb-btn-sm flex-none" aria-label={`Tinjau belanja ${k.nama}`} onClick={() => onPanel({ type: "po", id: k.draftId! })}><ClipboardCheck size={15} aria-hidden="true" />Tinjau belanja</button>
                    : k.supplier ? null : <button type="button" className="cb-btn cb-btn-sm flex-none" aria-label={`Isi supplier ${k.nama}`} onClick={() => onPanel({ type: "supplier", itemId: k.itemId })}><PackagePlus size={15} aria-hidden="true" />Isi supplier</button>}</li>
              ))}</ul>
            ) : <p className="mt-3 flex items-center gap-2"><PackageCheck size={18} className="flex-none text-[var(--cb-up)]" aria-hidden="true" />Stok cukup untuk 7 hari</p>}
            {bisa.length ? <button type="button" className="cb-btn cb-btn-ink mt-3 h-11! w-full" disabled={sibuk} onClick={() => void siapkan()}><ShoppingCart size={16} aria-hidden="true" />{sibuk ? "Menyiapkan" : `Siapkan belanja ${bisa.length} bahan`}</button> : null}
            {galat ? <p role="alert" className="mt-2 font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}
          </div>
        </div>
      )}
    </Kotak>
  );
}
