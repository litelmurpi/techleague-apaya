"use client";
// Membuat rencana promo tanpa chat: pilih menu, jumlah, dan harga. Hitungannya sama dengan Chat HQ.

import { useState, type FormEvent } from "react";
import { Calculator, CircleAlert, History } from "lucide-react";
import { Isian, KepalaPanel, angka, ribuan } from "./bagian";
import { ramah, untungTeks } from "./bahasa";
import { rencanaTerbuka } from "./chat-hq";
import { calculateOfferHpp, evaluateMargin, formatRupiah } from "./mesin/umkm-engine";
import type { Workspace } from "./mesin/workspace-model";
import { pintu, useKirim } from "./pintu";

export function FormRencana({ ws, onClose, onJadi }: { ws: Workspace; onClose: () => void; onJadi: (offerId: string) => void }) {
  const daftar = ws.offers.filter((o) => o.active !== false);
  const [menu, setMenu] = useState(daftar[0]?.id ?? "");
  const [jumlah, setJumlah] = useState("");
  const [harga, setHarga] = useState(String(daftar[0]?.priceIdr ?? ""));
  const { sibuk, galat, setGalat, kirim } = useKirim("Rencana gagal dibuat.");
  const o = daftar.find((x) => x.id === menu), hpp = o ? calculateOfferHpp(o, ws.items) : null, lama = o ? rencanaTerbuka(ws, o.id) : null;
  const lalu = o ? ws.evaluations.findLast((e) => ws.plans.find((p) => p.id === e.planId)?.offerId === o.id) : undefined, hargaLalu = ws.plans.find((p) => p.id === lalu?.planId)?.priceIdr;
  const m = hpp?.ok && Number(harga) > 0 ? evaluateMargin(Number(harga), hpp.hppIdr, ws.policy.marginThresholdPct) : null;
  const simpan = async (e: FormEvent) => {
    e.preventDefault();
    if (!o) return setGalat("Pilih menunya dulu.");
    if (Number(jumlah) < 1) return setGalat("Isi jumlah porsi, minimal 1.");
    if (Number(harga) < 1) return setGalat("Isi harga jualnya.");
    if (await kirim(() => pintu.buatRencana(o.id, Number(jumlah), Number(harga)))) onJadi(o.id);
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex min-h-0 flex-1 flex-col">
      <KepalaPanel id="rencana-panel" judul="Buat rencana promo" onClose={onClose} />
      <div className="cb-scroll grid flex-1 grid-cols-2 content-start gap-4 overflow-y-auto px-6 pb-6 max-sm:px-5">
        <Isian lebar label="Menu"><select className="cb-input h-12!" value={menu} onChange={(e) => { setMenu(e.target.value); setHarga(String(daftar.find((x) => x.id === e.target.value)?.priceIdr ?? "")); }}>{daftar.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Isian>
        <Isian label="Jumlah porsi"><input className="cb-input h-12!" inputMode="numeric" placeholder="50" value={jumlah} maxLength={5} onChange={(e) => setJumlah(angka(e.target.value))} /></Isian>
        <Isian label="Harga jual (Rp)"><input className="cb-input h-12!" inputMode="numeric" value={ribuan(harga)} maxLength={11} onChange={(e) => setHarga(angka(e.target.value))} /></Isian>
        {m ? <div className="cb-well col-span-2 flex justify-between gap-4 rounded-[20px] p-5" aria-live="polite"><div><p className="cb-muted text-[13px]">Untung</p><p className={`text-[22px] font-semibold tracking-[-0.02em] ${m.passes ? "" : "text-[var(--cb-down)]"}`}>{untungTeks(m.marginPct)}</p></div><div className="text-right"><p className="cb-muted text-[13px]">Harga paling rendah</p><p className="text-[22px] font-semibold tracking-[-0.02em]">{formatRupiah(m.minPriceIdr)}</p></div></div>
          : hpp && !hpp.ok ? <p className="col-span-2 flex items-center gap-2 font-medium"><CircleAlert size={17} className="flex-none text-[var(--cb-warn)]" aria-hidden="true" />Harga {hpp.issues.map((x) => x.name).join(", ")} belum diisi</p> : null}
        {lalu && hargaLalu ? <p className="rk-poin col-span-2"><History size={16} className="flex-none" aria-hidden="true" />Promo terakhir terjual {lalu.actualUnitsSold} dari {lalu.targetQty} porsi di harga {formatRupiah(hargaLalu)}</p> : null}
        {lama ? <p className="rk-poin col-span-2"><CircleAlert size={16} className="flex-none" aria-hidden="true" />Menggantikan rencana {lama.targetQty} porsi di harga {formatRupiah(lama.priceIdr)} yang belum selesai</p> : null}
      </div>
      <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5">{galat ? <p role="alert" className="mb-3 font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}<button type="submit" className="cb-btn cb-btn-ink h-12! w-full" disabled={sibuk || !daftar.length}><Calculator size={16} aria-hidden="true" />{sibuk ? "Menghitung" : "Hitung dan simpan"}</button></footer>
    </form>
  );
}
