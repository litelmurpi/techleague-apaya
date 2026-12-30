"use client";
// Batas untung dan belanja yang bisa digeser. Hitungannya memakai mesin yang sama dengan dashboard.
import { useId, useState } from "react";
import { Check, CircleAlert } from "lucide-react";
import { evaluateMargin, formatRupiah } from "@/components/dashboard-v2/mesin/umkm-engine";
import { KENDALI } from "./isi";

const MODAL = 12_500, BELANJA = 240_000, HARGA = [16_000, 18_000, 20_000, 22_000, 25_000];
const Tanda = ({ aman, teks }: { aman: boolean; teks: string }) => <span className={`ld-tanda ${aman ? "" : "is-tahan"}`}>{aman ? <Check size={15} strokeWidth={2.6} aria-hidden="true" /> : <CircleAlert size={15} strokeWidth={2.4} aria-hidden="true" />}{teks}</span>;

export function Kendali() {
  const [untung, setUntung] = useState(35), [belanja, setBelanja] = useState(300_000), id = useId();
  return (
    <section aria-labelledby="ld-kendali" className="ld-layar bg-[var(--espresso)] text-[var(--cream)]">
      <div className="ld-lebar grid items-center gap-x-[clamp(36px,6vw,96px)] gap-y-12 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]">
        <div>
          <h2 id="ld-kendali" className="ld-muncul">Kamu yang menentukan batasnya</h2>
          <ul className="mt-[clamp(24px,4svh,44px)] grid gap-x-9 gap-y-[clamp(18px,3svh,30px)] sm:grid-cols-2">{KENDALI.map((k) => <li key={k.judul} className="ld-muncul"><h3 className="flex items-center gap-2.5 text-[19px]"><k.icon size={21} aria-hidden="true" />{k.judul}</h3><p className="mt-1.5 text-[15.5px] leading-normal opacity-80">{k.isi}</p></li>)}</ul>
        </div>
        <div className="ld-aturan ld-muncul rounded-[28px] bg-[#fcfcfb] p-[clamp(20px,2.4vw,32px)] text-[var(--cb-text)]">
          <h3 className="text-[20px]">Coba geser batasnya</h3>
          <div className="mt-5 grid gap-1.5"><label htmlFor={`${id}u`} className="flex items-baseline justify-between text-[15.5px] font-semibold">Untung minimal<output htmlFor={`${id}u`} className="text-[22px] tracking-[-.02em]">{untung}%</output></label><input id={`${id}u`} type="range" min={15} max={55} step={1} value={untung} onChange={(e) => setUntung(Number(e.target.value))} className="ld-geseran" /></div>
          <ul className="mt-3 divide-y divide-[var(--cb-line)]" aria-label="Harga Paket Wisuda, modal Rp12.500">{HARGA.map((h) => { const m = evaluateMargin(h, MODAL, untung); return <li key={h} className="flex min-h-[44px] items-center justify-between gap-3 text-[15.5px]"><span><b className="font-semibold">{formatRupiah(h)}</b><span className="cb-muted">, untung {Math.floor(m.marginPct)}%</span></span><Tanda aman={m.passes} teks={m.passes ? "Aman" : "Ditahan"} /></li>; })}</ul>
          <div className="mt-4 grid gap-1.5 border-t border-[var(--cb-line-2)] pt-5"><label htmlFor={`${id}b`} className="flex items-baseline justify-between text-[15.5px] font-semibold">Belanja maksimal<output htmlFor={`${id}b`} className="text-[22px] tracking-[-.02em]">{formatRupiah(belanja)}</output></label><input id={`${id}b`} type="range" min={100_000} max={500_000} step={10_000} value={belanja} onChange={(e) => setBelanja(Number(e.target.value))} className="ld-geseran" /></div>
          <p className="mt-2 flex min-h-[44px] items-center justify-between gap-3 text-[15.5px]"><span><b className="font-semibold">Susu Oat 10 L</b><span className="cb-muted">, {formatRupiah(BELANJA)}</span></span><Tanda aman={BELANJA <= belanja} teks={BELANJA <= belanja ? "Bisa disetujui" : "Tertahan"} /></p>
        </div>
      </div>
    </section>
  );
}
