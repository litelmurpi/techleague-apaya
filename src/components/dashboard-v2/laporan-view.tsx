"use client";
// Laporan harian dan bulanan, daftar transaksi, dan Kabar untuk Pemilik.

import { useEffect, useState } from "react";
import { Check, ClipboardCheck, ClipboardList, FileText, Inbox, Minus, Package, Plus, type LucideIcon } from "lucide-react";
import { formatQty, formatRupiah } from "@/lib/umkm-engine";
import type { JenisLaporan, Kabar, Laporan, Workspace } from "./kedai";
import { Bola, Kosong, Kotak, Tab, type Panel, type Tujuan } from "./bagian";
import { jamTeks, kapital, untungTeks, waktuTeks } from "./bahasa";
import { EmailLaporan } from "./email-laporan";
import { Transaksi } from "./kasir-view";
import { pintu, useKirim } from "./pintu";
import { judulLaporan } from "./operasional";

const JADWAL: Record<JenisLaporan, { judul: string; isi: (jam: string) => string }> = {
  harian: { judul: "Laporan harian", isi: (jam) => `Setiap hari jam ${jam}, merangkum kemarin` },
  bulanan: { judul: "Laporan bulanan", isi: (jam) => `Setiap tanggal 1 jam ${jam}, merangkum bulan lalu` },
};

/** Jadwal yang dijalankan server. Dipakai di Laporan dan Tugas. */
export function JadwalLaporan({ ws, i = 1 }: { ws: Workspace; i?: number }) {
  const { sibuk, galat, kirim } = useKirim("Jadwal belum berubah.");
  const [now] = useState(Date.now);
  return (
    <Kotak i={i} label="Jadwal laporan" className="px-5 py-2">
      {galat ? <p role="alert" className="pt-3 font-semibold text-[var(--cb-down)]">{galat}</p> : null}
      <ul className="divide-y divide-[var(--cb-line)]">{ws.jadwal.map((j) => { const t = JADWAL[j.jenis]; return (
        <li key={j.id} className="flex items-center gap-4 py-4"><div className="min-w-0 flex-1"><p className="font-semibold">{t.judul}</p><p className="cb-muted text-[13px]">{t.isi(jamTeks(j.jam))}</p><p className="cb-muted mt-1 text-[13px]">{!j.nyala ? "Sedang mati" : j.berikut ? `Berikutnya ${waktuTeks(j.berikut, now)}` : "Menunggu jadwal berikutnya"}</p></div>
          <button type="button" role="switch" aria-checked={j.nyala} aria-label={`Nyalakan ${t.judul.toLowerCase()}`} className="rk-saklar" disabled={sibuk} onClick={() => void kirim(() => pintu.aturLaporan(j, !j.nyala))}><i /></button></li>
      ); })}</ul>
    </Kotak>
  );
}

/** Hasil pemantau stok: apa yang ditemukan, kapan, dan apakah sudah aman lagi. Dibaca dari server, jadi tetap ada setelah dimuat ulang. */
function TemuanStok({ ws }: { ws: Workspace }) {
  const [now] = useState(Date.now);
  return (
    <Kotak i={2} label="Pemantau stok" className="px-5 py-2">
      <p className="pt-3 font-semibold">Pemantau stok</p>
      <p className="cb-muted text-[13px]">Stok dicek setiap kali berubah.</p>
      {ws.temuanStok.length ? <ul className="mt-2 divide-y divide-[var(--cb-line)]">{ws.temuanStok.map((t) => (
        <li key={t.id} className="py-3.5"><p className="flex flex-wrap items-center justify-between gap-2 font-semibold">{t.nama}<span className={`rk-status text-[11px]! ${t.selesaiAt ? "" : "is-awas"}`}>{t.selesaiAt ? "Sudah aman" : "Menipis"}</span></p>
          <p className="cb-muted text-[13px]">Saat ditemukan sisa {formatQty(t.stok, t.unit)}, perlu {formatQty(t.butuh, t.unit)}</p>
          <p className="cb-muted text-[13px]">Ditemukan {waktuTeks(t.at, now)}{t.selesaiAt ? `, aman lagi ${waktuTeks(t.selesaiAt, now)}` : ""}</p></li>
      ))}</ul> : <p className="cb-muted py-3.5 text-[13px]">Belum ada bahan yang menipis.</p>}
    </Kotak>
  );
}

export function LaporanView({ ws, toast }: { ws: Workspace; toast: (t: string) => void }) {
  const [tab, setTab] = useState<"laporan" | "transaksi">("laporan");
  const [now] = useState(Date.now);
  const [buka, setBuka] = useState<string | null>(null);
  const laporan = ws.laporan;
  return (
    <div className="rk grid gap-4">
      <div className="max-sm:w-full sm:w-max"><Tab label="Bagian laporan" value={tab} onChange={setTab} items={[{ id: "laporan", label: "Laporan" }, { id: "transaksi", label: "Transaksi" }]} /></div>
      {tab === "transaksi" ? <Transaksi ws={ws} isOwner toast={toast} /> : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <Kotak key="laporan" label="Daftar laporan" className="px-5 py-2 max-sm:px-4">
            {laporan.length ? <ul className="divide-y divide-[var(--cb-line)]">{laporan.map((l) => <Baris key={l.id} l={l} buka={buka === l.id} onBuka={() => setBuka(buka === l.id ? null : l.id)} now={now} />)}</ul> : <Kosong icon={FileText} teks="Belum ada laporan" />}
          </Kotak>
          <div className="grid gap-4"><JadwalLaporan ws={ws} /><EmailLaporan ws={ws} /><TemuanStok ws={ws} /></div>
        </div>
      )}
    </div>
  );
}

function Baris({ l, buka, onBuka, now }: { l: Laporan; buka: boolean; onBuka: () => void; now: number }) {
  return (
    <li>
      <button type="button" aria-expanded={buka} className="flex w-full items-center gap-3 py-3.5 text-left" onClick={onBuka}>
        {buka ? <Minus size={17} className="cb-muted flex-none" aria-hidden="true" /> : <Plus size={17} className="cb-muted flex-none" aria-hidden="true" />}
        <span className="min-w-0 flex-1"><b className="block font-semibold">{judulLaporan(l)}</b><span className="cb-muted text-[13px]">{l.jenis === "bulanan" ? "Laporan bulanan" : "Laporan harian"}, {waktuTeks(l.at, now)}{l.hariTercatat < l.hari ? `. Data ${l.hariTercatat} dari ${l.hari} hari` : ""}</span></span>
        <span className="text-right"><b className="block font-semibold">{formatRupiah(l.omzet)}</b><span className={`text-[13px] ${l.laba < 0 ? "text-[var(--cb-down)]" : "text-[var(--cb-up)]"}`}>{l.laba < 0 ? "Rugi" : "Laba"} {formatRupiah(Math.abs(l.laba))}</span></span>
      </button>
      {buka ? (
        <div className="rk-muncul pb-5 sm:pl-[29px]">
          {l.diulang ? <p className="rk-poin mb-3">Dihitung ulang karena ada transaksi yang dibatalkan</p> : null}
          <dl className="cb-well grid grid-cols-2 gap-4 rounded-[20px] p-4 sm:grid-cols-4">{[["Modal bahan", formatRupiah(l.modal)], ["Untung", l.omzet ? untungTeks((l.laba / l.omzet) * 100) : "0%"], ["Porsi", l.porsi.toLocaleString("id-ID")], ["Transaksi", l.transaksi.toLocaleString("id-ID")]].map(([k, v]) => <div key={k}><dt className="cb-muted text-[12.5px]">{k}</dt><dd className="text-[16px] font-semibold">{v}</dd></div>)}</dl>
          {l.catatanAi ? <p className="rk-poin mt-3 items-start! text-[13.5px]!"><span><b className="font-semibold">Catatan AI.</b> {l.catatanAi}</span></p> : null}
          <table className="mt-3 w-full text-left"><thead className="cb-muted text-[12.5px]"><tr><th className="py-2 font-medium">Menu</th><th className="py-2 text-right font-medium">Porsi</th><th className="py-2 text-right font-medium">Omzet</th><th className="py-2 text-right font-medium max-sm:hidden">Laba</th></tr></thead>
            <tbody>{l.menu.map((m) => <tr key={m.nama} className="border-t border-[var(--cb-line)]"><td className="py-2.5 pr-2">{m.nama}</td><td className="py-2.5 text-right">{m.cup}</td><td className="py-2.5 text-right">{formatRupiah(m.omzet)}</td><td className="py-2.5 text-right max-sm:hidden">{formatRupiah(m.laba)}</td></tr>)}</tbody></table>
        </div>
      ) : null}
    </li>
  );
}

const JENIS: Record<Kabar["jenis"], { icon: LucideIcon; warna: "ops" | "untung" | "hq" | "mati"; ke: Tujuan; aksi: string }> = {
  STOK: { icon: Package, warna: "ops", ke: "tugas-staf", aksi: "Lihat tugas" },
  BELANJA: { icon: ClipboardCheck, warna: "hq", ke: "approvals", aksi: "Tinjau" },
  LAPORAN: { icon: FileText, warna: "untung", ke: "laporan", aksi: "Buka laporan" },
  TUGAS: { icon: ClipboardList, warna: "mati", ke: "tugas-staf", aksi: "Lihat tugas" },
};

export function KabarView({ ws, onPanel, onGo }: { ws: Workspace; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void }) {
  const [saring, setSaring] = useState<"semua" | "tunggu">("semua");
  const [now] = useState(Date.now);
  // Tanda "baru" bertahan selama halaman terbuka, walaupun server sudah mencatatnya terbaca.
  const [awal] = useState(() => new Set(ws.kabar.filter((k) => k.baru).map((k) => k.id)));
  const terbaru = ws.kabar.some((k) => k.baru) ? Math.max(...ws.kabar.map((k) => k.at)) : 0;
  useEffect(() => { if (terbaru) void pintu.bacaKabar(terbaru); }, [terbaru]);
  const semua = ws.kabar;
  const daftar = saring === "tunggu" ? semua.filter((k) => k.tunggu) : semua;
  return (
    <div className="rk grid gap-4">
      <div className="max-sm:w-full sm:w-max"><Tab label="Saring kabar" value={saring} onChange={setSaring} items={[{ id: "semua", label: "Semua" }, { id: "tunggu", label: "Perlu tindakan", jumlah: semua.filter((k) => k.tunggu).length }]} /></div>
      <Kotak key={saring} label="Kabar" className="px-5 py-2 max-sm:px-4">
        {daftar.length ? <ul className="divide-y divide-[var(--cb-line)]">{daftar.map((k) => { const j = JENIS[k.jenis]; return (
          <li key={k.id} className="flex flex-wrap items-center gap-3 py-3.5">
            <Bola icon={j.icon} warna={j.warna} />
            <div className="min-w-[190px] flex-1"><p className="flex flex-wrap items-center gap-2 font-semibold">{k.judul}{k.baru || awal.has(k.id) ? <span className="rk-status is-awas text-[11px]!">Baru</span> : null}</p><p className="cb-muted text-[13px]">{k.isi.replace(/\.$/, "")}. {kapital(waktuTeks(k.at, now))}</p></div>
            <button type="button" className={`cb-btn max-sm:w-full ${k.tunggu ? "cb-btn-ink" : ""}`} aria-label={`${j.aksi}: ${k.judul}`} onClick={() => (k.draftId ? onPanel({ type: "po", id: k.draftId }) : onGo(j.ke))}>{j.aksi}</button>
          </li>
        ); })}</ul> : <Kosong icon={saring === "tunggu" ? Check : Inbox} teks={saring === "tunggu" ? "Tidak ada yang perlu ditindak" : "Belum ada kabar"} />}
      </Kotak>
    </div>
  );
}
