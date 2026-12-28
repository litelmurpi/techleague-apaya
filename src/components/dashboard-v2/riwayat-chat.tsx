"use client";
// Panel riwayat percakapan satu agen, dikelompokkan per hari. Riwayat disimpan server dan tidak bisa diubah dari sini.

import { useState } from "react";
import { Search } from "lucide-react";
import { KepalaPanel, Kosong } from "./bagian";
import { hariTeks, kapital, waktuTeks } from "./bahasa";
import { cariPercakapan, type Percakapan } from "./percakapan";

export function RiwayatChat({ nama, daftar, aktif, now, onPilih, onClose }: { nama: string; daftar: Percakapan[]; aktif: string; now: number; onPilih: (id: string) => void; onClose: () => void }) {
  const [cari, setCari] = useState("");
  const cocok = cariPercakapan(daftar, cari);
  const hari = [...new Set(cocok.map((p) => hariTeks(p.at, now)))];
  return (
    <>
      <KepalaPanel id="riwayat-chat" judul={`Riwayat ${nama}`} onClose={onClose} />
      <label className="relative mx-6 mb-2 max-sm:mx-5"><span className="sr-only">Cari percakapan</span><Search size={17} className="cb-muted pointer-events-none absolute left-4 top-1/2 z-[1] -translate-y-1/2" aria-hidden="true" /><input type="search" className="cb-input h-11! rounded-full! pl-11!" placeholder="Cari percakapan" value={cari} onChange={(e) => setCari(e.target.value)} /></label>
      <div className="cb-scroll flex-1 overflow-y-auto overflow-x-hidden px-3 pb-6 max-sm:px-2">
        {hari.length ? hari.map((h) => (
          <section key={h}>
            <h3 className="cb-muted px-3 pb-1 pt-4 text-[12.5px] font-medium">{kapital(h)}</h3>
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-0.5">{cocok.filter((p) => hariTeks(p.at, now) === h).map((p) => (
              <li key={p.id} className="rk-cakap" data-aktif={p.id === aktif}>
                <button type="button" title={p.judul} aria-current={p.id === aktif ? "true" : undefined} onClick={() => onPilih(p.id)}>
                  <span className="min-w-0 flex-1 truncate">{p.judul}</span>
                  <time className="cb-muted flex-none text-[12.5px] font-normal" dateTime={new Date(p.at).toISOString()}>{waktuTeks(p.at, now).split(" jam ")[1]}</time>
                </button>
              </li>
            ))}</ul>
          </section>
        )) : <Kosong icon={Search} teks={cari ? "Percakapan tidak ditemukan" : "Belum ada percakapan"}>{cari ? <button type="button" className="cb-btn" onClick={() => setCari("")}>Hapus pencarian</button> : null}</Kosong>}
      </div>
    </>
  );
}
