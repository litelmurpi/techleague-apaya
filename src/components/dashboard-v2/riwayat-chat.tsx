"use client";
// Panel riwayat percakapan satu agen. Pola barisnya mengikuti Juriscope: judul, lalu menu Sematkan, Ganti nama, dan Hapus.

import { useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { MoreHorizontal, Pencil, Pin, PinOff, Search, Trash2 } from "lucide-react";
import type { AgentKey } from "./mesin/workspace-model";
import { KepalaPanel, Konfirmasi, Kosong } from "./bagian";
import { hariTeks, kapital, waktuTeks } from "./bahasa";
import { pintu } from "./pintu";
import { cariPercakapan, type Percakapan } from "./percakapan";

const LEBAR = 196, TINGGI = 158;

export function RiwayatChat({ agen, isOwner, nama, daftar, aktif, now, onPilih, onHapus, onClose }: { agen: AgentKey; isOwner: boolean; nama: string; daftar: Percakapan[]; aktif: string; now: number; onPilih: (id: string) => void; onHapus: (id: string) => void; onClose: () => void }) {
  const [cari, setCari] = useState("");
  const [ubah, setUbah] = useState<string | null>(null);
  const [hapus, setHapus] = useState<Percakapan | null>(null);
  const [pilih, setPilih] = useState<{ p: Percakapan; top: number; left: number } | null>(null);
  const menu = useRef<HTMLDivElement>(null);

  const cocok = cariPercakapan(daftar, cari);
  const biasa = cocok.filter((p) => !p.sematan);
  const kelompok = [{ judul: "Disematkan", isi: cocok.filter((p) => p.sematan) }, ...[...new Set(biasa.map((p) => hariTeks(p.at, now)))].map((h) => ({ judul: kapital(h), isi: biasa.filter((p) => hariTeks(p.at, now) === h) }))].filter((k) => k.isi.length);

  function bukaMenu(e: MouseEvent<HTMLButtonElement>, p: Percakapan) {
    const r = e.currentTarget.getBoundingClientRect();
    setPilih({ p, left: Math.max(8, r.right - LEBAR), top: r.bottom + 6 + TINGGI > window.innerHeight ? r.top - 6 - TINGGI : r.bottom + 6 });
    menu.current?.showPopover();
    menu.current?.querySelector("button")?.focus();
  }
  function tombolMenu(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const isi = [...e.currentTarget.querySelectorAll("button")], n = isi.indexOf(document.activeElement as HTMLButtonElement);
    isi[(n + (e.key === "ArrowDown" ? 1 : -1) + isi.length) % isi.length]?.focus();
  }
  const jalankan = (f: (p: Percakapan) => void) => () => { menu.current?.hidePopover(); if (pilih) f(pilih.p); };

  return (
    <>
      <KepalaPanel id="riwayat-chat" judul={`Riwayat ${nama}`} onClose={onClose} />
      <label className="relative mx-6 mb-2 max-sm:mx-5"><span className="sr-only">Cari percakapan</span><Search size={17} className="cb-muted pointer-events-none absolute left-4 top-1/2 z-[1] -translate-y-1/2" aria-hidden="true" /><input type="search" className="cb-input h-11! rounded-full! pl-11!" placeholder="Cari percakapan" value={cari} onChange={(e) => setCari(e.target.value)} /></label>
      <div className="cb-scroll flex-1 overflow-y-auto overflow-x-hidden px-3 pb-6 max-sm:px-2" onScroll={() => menu.current?.hidePopover()}>
        {kelompok.length ? kelompok.map((k) => (
          <section key={k.judul}>
            <h3 className="cb-muted px-3 pb-1 pt-4 text-[12.5px] font-medium">{k.judul}</h3>
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-0.5">{k.isi.map((p) => ubah === p.id ? (
              <li key={p.id}><FormNama p={p} onSelesai={(judul) => { setUbah(null); if (judul !== null && judul.trim() !== p.judul) void pintu.gantiNama(agen, isOwner, p.id, judul); }} /></li>
            ) : (
              <li key={p.id} className="rk-cakap" data-aktif={p.id === aktif}>
                <button type="button" title={p.judul} aria-current={p.id === aktif ? "true" : undefined} onClick={() => onPilih(p.id)}>
                  {p.sematan ? <Pin size={14} className="cb-muted flex-none" aria-hidden="true" /> : null}
                  <span className="min-w-0 flex-1 truncate">{p.judul}</span>
                  <time className="cb-muted flex-none text-[12.5px] font-normal" dateTime={new Date(p.at).toISOString()}>{p.sematan ? kapital(hariTeks(p.at, now)) : waktuTeks(p.at, now).split(" jam ")[1]}</time>
                </button>
                <button type="button" className="rk-titiktiga" aria-label={`Opsi ${p.judul}`} aria-haspopup="menu" onClick={(e) => bukaMenu(e, p)}><MoreHorizontal size={18} aria-hidden="true" /></button>
              </li>
            ))}</ul>
          </section>
        )) : <Kosong icon={Search} teks={cari ? "Percakapan tidak ditemukan" : "Belum ada percakapan"}>{cari ? <button type="button" className="cb-btn" onClick={() => setCari("")}>Hapus pencarian</button> : null}</Kosong>}
      </div>

      <div ref={menu} popover="auto" role="menu" aria-label="Opsi percakapan" className="rk-menuopsi" style={{ top: pilih?.top, left: pilih?.left, width: LEBAR }} onKeyDown={tombolMenu}>
        <button type="button" role="menuitem" onClick={jalankan((p) => void pintu.sematkan(agen, isOwner, p.id, !p.sematan))}>{pilih?.p.sematan ? <PinOff size={16} aria-hidden="true" /> : <Pin size={16} aria-hidden="true" />}{pilih?.p.sematan ? "Lepas sematan" : "Sematkan"}</button>
        <button type="button" role="menuitem" onClick={jalankan((p) => setUbah(p.id))}><Pencil size={16} aria-hidden="true" />Ganti nama</button>
        <button type="button" role="menuitem" className="text-[var(--cb-down)]" onClick={jalankan(setHapus)}><Trash2 size={16} aria-hidden="true" />Hapus</button>
      </div>
      <Konfirmasi buka={!!hapus} judul="Hapus percakapan?" aksi="Hapus" onBatal={() => setHapus(null)} onYa={async () => { if (!hapus) return; const r = await pintu.hapusPercakapan(agen, isOwner, hapus.id); if (r.ok) onHapus(hapus.id); setHapus(null); }}>
        <b className="font-semibold text-[var(--cb-text)]">{hapus?.judul}</b> dan semua pesannya akan hilang. Belanja dan promo yang sudah dibuat tetap ada.
      </Konfirmasi>
    </>
  );
}

function FormNama({ p, onSelesai }: { p: Percakapan; onSelesai: (judul: string | null) => void }) {
  // Enter dan Esc menutup kolom, lalu blur menyusul; hanya yang pertama dihitung.
  const beres = useRef(false);
  const tutup = (judul: string | null) => { if (beres.current) return; beres.current = true; onSelesai(judul); };
  return (
    <form onSubmit={(e) => { e.preventDefault(); tutup(String(new FormData(e.currentTarget).get("judul") ?? "")); }}>
      <input name="judul" aria-label="Nama percakapan" className="cb-input h-[46px]!" defaultValue={p.judul} maxLength={120} autoFocus autoComplete="off" onFocus={(e) => e.currentTarget.select()} onBlur={(e) => tutup(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); tutup(null); } }} />
    </form>
  );
}
