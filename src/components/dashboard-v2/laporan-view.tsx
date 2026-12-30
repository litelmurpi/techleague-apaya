"use client";
// Laporan harian dan bulanan, daftar transaksi, dan Kabar untuk Pemilik.

import { useEffect, useState } from "react";
import { Check, ClipboardCheck, ClipboardList, FileText, Inbox, Minus, Package, Plus, type LucideIcon } from "lucide-react";
import { formatQty, formatRupiah } from "./mesin/umkm-engine";
import type { Workspace } from "./mesin/workspace-model";
import { Bola, Judul, Kosong, Kotak, Tab, type Panel, type Tujuan } from "./bagian";
import { kapital, untungTeks, waktuTeks } from "./bahasa";
import { Transaksi } from "./kasir-view";
import { pintu } from "./pintu";
import { KartuPrakiraan } from "./prakiraan-view";
import { daftarKabar, daftarLaporan, jadwalBerikut, judulLaporan, type JenisLaporan, type Kabar, type Laporan } from "./operasional";

const JADWAL: { id: JenisLaporan; judul: string; isi: string }[] = [
  { id: "harian", judul: "Laporan harian", isi: "Setiap hari jam 07.00, merangkum kemarin" },
  { id: "bulanan", judul: "Laporan bulanan", isi: "Setiap tanggal 1 jam 07.00, merangkum bulan lalu" },
];

export function LaporanView({ ws, toast, onPanel }: { ws: Workspace; toast: (t: string) => void; onPanel: (p: Panel) => void }) {
  const [tab, setTab] = useState<"laporan" | "transaksi">("laporan");
  const [now] = useState(Date.now);
  const [buka, setBuka] = useState<string | null>(null);
  const laporan = daftarLaporan(ws, now);
  return (
    <div className="rk grid gap-4">
      <div className="max-sm:w-full sm:w-max"><Tab label="Bagian laporan" value={tab} onChange={setTab} items={[{ id: "laporan", label: "Laporan" }, { id: "transaksi", label: "Transaksi" }]} /></div>
      {tab === "transaksi" ? <Transaksi ws={ws} isOwner toast={toast} /> : (
        <div className="grid items-start gap-4 max-lg:grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="lg:col-span-2"><KartuPrakiraan ws={ws} now={now} onPanel={onPanel} /></div>
          <Kotak key="laporan" label="Daftar laporan" className="px-5 py-2 max-sm:px-4">
            {laporan.length ? <ul className="divide-y divide-[var(--cb-line)]">{laporan.map((l) => <Baris key={l.id} l={l} buka={buka === l.id} onBuka={() => setBuka(buka === l.id ? null : l.id)} now={now} />)}</ul> : <Kosong icon={FileText} teks="Belum ada laporan" />}
          </Kotak>
          <div className="grid gap-4">
          <Kotak i={1} label="Jadwal laporan" className="px-5 py-2">
            <ul className="divide-y divide-[var(--cb-line)]">{JADWAL.map((j) => { const nyala = !ws.reportsOff?.[j.id]; return (
              <li key={j.id} className="flex items-center gap-4 py-4"><div className="min-w-0 flex-1"><p className="font-semibold">{j.judul}</p><p className="cb-muted text-[13px]">{j.isi}</p><p className="cb-muted mt-1 text-[13px]">{nyala ? `Berikutnya ${waktuTeks(jadwalBerikut(j.id, now), now)}` : "Sedang mati"}</p></div>
                <button type="button" role="switch" aria-checked={nyala} aria-label={`Nyalakan ${j.judul.toLowerCase()}`} className="rk-saklar" onClick={async () => { const r = await pintu.aturLaporan(j.id, !nyala); if (!r.ok) toast(r.message); }}><i /></button></li>
            ); })}</ul>
          </Kotak>
          <PemantauStok ws={ws} now={now} />
          </div>
        </div>
      )}
    </div>
  );
}

/** Apa yang ditemukan pemantau stok, kapan, dan apakah sudah aman lagi. */
function PemantauStok({ ws, now }: { ws: Workspace; now: number }) {
  const daftar = [...(ws.temuanStok ?? [])].sort((a, b) => Number(!!a.selesaiAt) - Number(!!b.selesaiAt) || b.at - a.at).slice(0, 6);
  return (
    <Kotak i={2} label="Pemantau stok" className="p-5">
      <Judul icon={Package}>Pemantau stok</Judul>
      {daftar.length ? <ul className="mt-1.5 divide-y divide-[var(--cb-line)]">{daftar.map((t) => (
        <li key={t.id} className="py-3 last:pb-0"><p className="flex flex-wrap items-center justify-between gap-2 font-semibold">{t.nama}<span className={`rk-status text-[11.5px]! ${t.selesaiAt ? "" : t.stok ? "is-awas" : "is-stop"}`}>{t.selesaiAt ? "Sudah aman" : t.stok ? "Menipis" : "Habis"}</span></p>
          <p className="cb-muted text-[13px]">{t.stok ? `Sisa ${formatQty(t.stok, t.unit)} saat ditemukan` : "Habis saat ditemukan"}{t.butuh ? `, perlu ${formatQty(t.butuh, t.unit)}` : ""}</p>
          <p className="cb-muted text-[13px]">{t.selesaiAt ? `Aman lagi ${waktuTeks(t.selesaiAt, now)}` : kapital(waktuTeks(t.at, now))}</p></li>
      ))}</ul> : <p className="cb-muted mt-3">Belum ada bahan yang menipis</p>}
    </Kotak>
  );
}

function Baris({ l, buka, onBuka, now }: { l: Laporan; buka: boolean; onBuka: () => void; now: number }) {
  return (
    <li>
      <button type="button" aria-expanded={buka} className="flex w-full items-center gap-3 py-3.5 text-left" onClick={onBuka}>
        {buka ? <Minus size={17} className="cb-muted flex-none" aria-hidden="true" /> : <Plus size={17} className="cb-muted flex-none" aria-hidden="true" />}
        <span className="min-w-0 flex-1"><b className="block font-semibold">{judulLaporan(l)}</b><span className="cb-muted text-[13px]">{l.jenis === "bulanan" ? "Laporan bulanan" : "Laporan harian"}, {waktuTeks(l.at, now)}{l.hariTercatat < l.hari ? `. Data ${l.hariTercatat} dari ${l.hari} hari` : ""}</span></span>
        <span className="text-right"><b className="block font-semibold">{formatRupiah(l.omzet)}</b><span className="text-[13px] text-[var(--cb-up)]">Laba {formatRupiah(l.laba)}</span></span>
      </button>
      {buka ? (
        <div className="rk-muncul pb-5 sm:pl-[29px]">
          {l.diulang ? <p className="rk-poin mb-3">Dihitung ulang karena ada transaksi yang dibatalkan</p> : null}
          <dl className="cb-well grid grid-cols-2 gap-4 rounded-[20px] p-4 sm:grid-cols-4">{[["Modal bahan", formatRupiah(l.modal)], ["Untung", l.omzet ? untungTeks((l.laba / l.omzet) * 100) : "0%"], ["Porsi", l.porsi.toLocaleString("id-ID")], ["Transaksi", l.transaksi.toLocaleString("id-ID")]].map(([k, v]) => <div key={k}><dt className="cb-muted text-[12.5px]">{k}</dt><dd className="text-[16px] font-semibold">{v}</dd></div>)}</dl>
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
  // Tanda "baru" memakai waktu baca saat halaman dibuka, lalu semuanya dianggap sudah dibaca.
  const [terakhir] = useState(ws.inboxSeenAt ?? 0);
  useEffect(() => { void pintu.bacaKabar(); }, []);
  const semua = daftarKabar(ws, now);
  const daftar = saring === "tunggu" ? semua.filter((k) => k.tunggu) : semua;
  return (
    <div className="rk grid gap-4">
      <div className="max-sm:w-full sm:w-max"><Tab label="Saring kabar" value={saring} onChange={setSaring} items={[{ id: "semua", label: "Semua" }, { id: "tunggu", label: "Perlu tindakan", jumlah: semua.filter((k) => k.tunggu).length }]} /></div>
      <Kotak key={saring} label="Kabar" className="px-5 py-2 max-sm:px-4">
        {daftar.length ? <ul className="divide-y divide-[var(--cb-line)]">{daftar.map((k) => { const j = JENIS[k.jenis]; return (
          <li key={k.id} className="flex flex-wrap items-center gap-3 py-3.5">
            <Bola icon={j.icon} warna={j.warna} />
            <div className="min-w-[190px] flex-1"><p className="flex flex-wrap items-center gap-2 font-semibold">{k.judul}{k.at > terakhir ? <span className="rk-status is-awas text-[11px]!">Baru</span> : null}</p><p className="cb-muted text-[13px]">{k.isi}. {kapital(waktuTeks(k.at, now))}</p></div>
            <button type="button" className={`cb-btn max-sm:w-full ${k.tunggu ? "cb-btn-ink" : ""}`} aria-label={`${j.aksi}: ${k.judul}`} onClick={() => (k.draftId ? onPanel({ type: "po", id: k.draftId }) : onGo(j.ke))}>{j.aksi}</button>
          </li>
        ); })}</ul> : <Kosong icon={saring === "tunggu" ? Check : Inbox} teks={saring === "tunggu" ? "Tidak ada yang perlu ditindak" : "Belum ada kabar"} />}
      </Kotak>
    </div>
  );
}
