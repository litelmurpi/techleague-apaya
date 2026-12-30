"use client";
// Penunjuk arah: jejak promo, langkah mulai untuk usaha baru, kerja agen, dan halaman Panduan.

import { useState } from "react";
import { BadgePercent, Ban, Bot, Check, CircleCheck, ClipboardCheck, ClipboardList, ListChecks, Megaphone, MessageSquare, Package, PiggyBank, Rocket, ShoppingBasket, Sunrise, TrendingUp, Truck, type LucideIcon } from "lucide-react";
import { formatRupiah } from "./mesin/umkm-engine";
import type { PromoPlan, Role, Workspace } from "./mesin/workspace-model";
import { Judul, Karakter, Kotak, type Panel, type Tujuan } from "./bagian";
import { drafTerbuka } from "./belanja-model";
import { AGEN, kapital } from "./bahasa";
import { kabarBaru } from "./operasional";
import { jejakPromo, kerjaAgen, kesiapan, type Langkah } from "./arah";
import { TombolWa, nomorSupplier, pesanPesanan } from "./wa";

const IKON: Record<Langkah["id"], LucideIcon> = { harga: BadgePercent, belanja: ClipboardCheck, barang: Truck, jual: ShoppingBasket, hasil: TrendingUp };
const ARTI: Record<Langkah["keadaan"], string> = { beres: "beres", kini: "sedang di sini", nanti: "belum", henti: "berhenti" };

/** Lima tahap satu promo dan satu tombol untuk langkah berikutnya. Tanpa `onGo`, hanya jejaknya yang tampil. */
export function JejakPromo({ p, ws, onPanel, onGo }: { p: PromoPlan; ws: Workspace; onPanel?: (p: Panel) => void; onGo?: (v: Tujuan) => void }) {
  const { langkah, lanjut } = jejakPromo(ws, p);
  const aksi = !lanjut || !onGo || !onPanel ? null
    : lanjut.jenis === "harga" ? { teks: "Untungnya di bawah batasmu", tombol: "Pilih harga", icon: BadgePercent, jalan: () => onGo("chat") }
    : lanjut.jenis === "tinjau" ? { teks: "Belanjanya menunggu keputusanmu", tombol: "Tinjau", icon: ClipboardCheck, jalan: () => onPanel({ type: "po", id: lanjut.draftId }) }
    : lanjut.jenis === "jual" ? { teks: "Siap dijual dengan harga promo", tombol: "Buka kasir", icon: ShoppingBasket, jalan: () => onGo("kasir") }
    : lanjut.jenis === "lagi" ? { teks: langkah.every((l) => l.keadaan === "beres") ? "Promo ini selesai" : "Belanjanya kamu tolak", tombol: "Rencanakan lagi", icon: Megaphone, jalan: () => onGo("chat") } : null;
  return (
    <div className="@container">
      <ol className="grid gap-x-2 @[520px]:grid-cols-5" aria-label="Perjalanan promo">
        {langkah.map((l, i) => { const Ikon = l.keadaan === "beres" ? Check : l.keadaan === "henti" ? Ban : IKON[l.id], kini = l.keadaan === "kini" || l.keadaan === "henti"; return (
          <li key={l.id} aria-current={kini ? "step" : undefined} className="relative flex min-h-[52px] gap-3 @[520px]:block @[520px]:min-h-0">
            {i < langkah.length - 1 ? <span className={`absolute left-[17px] top-9 h-[calc(100%-36px)] w-0.5 @[520px]:left-11 @[520px]:top-[17px] @[520px]:h-0.5 @[520px]:w-[calc(100%-44px)] ${l.keadaan === "beres" ? "bg-[var(--cb-up)]" : "bg-[var(--cb-line-2)]"}`} aria-hidden="true" /> : null}
            <span className={`relative grid h-9 w-9 flex-none place-items-center rounded-full ${l.keadaan === "beres" ? "bg-[var(--cb-up-soft)] text-[var(--cb-up)]" : l.keadaan === "henti" ? "bg-[var(--cb-down-soft)] text-[var(--cb-down)]" : kini ? "bg-[var(--cb-pill)] text-[var(--cb-on-pill)]" : "bg-[var(--cb-well)] text-[var(--cb-faint)]"}`}><Ikon size={16} aria-hidden="true" /></span>
            <span className="min-w-0 pb-2 @[520px]:mt-2 @[520px]:block @[520px]:pb-0"><b className={`block text-[14px] font-semibold ${l.keadaan === "nanti" ? "cb-muted" : ""}`}>{l.judul}<span className="sr-only">, {ARTI[l.keadaan]}</span></b><span className="cb-muted block text-[12.5px]">{l.isi}</span></span>
          </li>
        ); })}
      </ol>
      {onGo && lanjut?.jenis === "pesan" ? (
        <div className="cb-well mt-4 flex flex-wrap items-center gap-3 rounded-[18px] p-3 pl-5"><p className="min-w-[180px] flex-1 font-medium">Pesan ke {lanjut.po.supplierName}, lalu catat barangnya datang di Stok</p><TombolWa pesan={pesanPesanan(ws, { ...lanjut.draf, poNumber: lanjut.po.poNumber })} nomor={nomorSupplier(ws, lanjut.po.supplierName)} label="Kirim pesanan" className="max-sm:w-full" /></div>
      ) : onGo && lanjut?.jenis === "hasil" ? <p className="cb-well mt-4 rounded-[18px] p-4 pl-5 font-medium">Targetnya tercapai. Simpan hasilnya di bawah</p>
        : aksi ? <div className="cb-well mt-4 flex flex-wrap items-center gap-3 rounded-[18px] p-3 pl-5"><p className="min-w-[180px] flex-1 font-medium">{aksi.teks}</p><button type="button" className="cb-btn cb-btn-ink max-sm:w-full" onClick={aksi.jalan}><aksi.icon size={16} aria-hidden="true" />{aksi.tombol}</button></div> : null}
    </div>
  );
}

/** Daftar mulai. Hanya langkah pertama yang belum beres yang punya tombol utama. */
export function MulaiUsaha({ ws, onGo }: { ws: Workspace; onGo: (v: Tujuan) => void }) {
  const isi = kesiapan(ws), kini = isi.findIndex((x) => !x.beres);
  return (
    <>
      <Judul icon={Rocket} extra={<span className="cb-muted ml-auto text-[13px]">{isi.filter((x) => x.beres).length} dari {isi.length} beres</span>}>Siapkan usahamu</Judul>
      <ol className="mt-2 divide-y divide-[var(--cb-line)]">{isi.map((x, i) => (
        <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-2.5 py-3.5" aria-current={i === kini ? "step" : undefined}>
          <span className={`grid h-9 w-9 flex-none place-items-center rounded-full text-[14px] font-bold ${x.beres ? "bg-[var(--cb-up-soft)] text-[var(--cb-up)]" : i === kini ? "bg-[var(--cb-pill)] text-[var(--cb-on-pill)]" : "cb-well"}`}>{x.beres ? <Check size={16} aria-label="Beres" /> : i + 1}</span>
          <span className="min-w-[150px] flex-1"><b className="block font-semibold">{x.judul}</b><span className="cb-muted text-[13px]">{x.isi}</span></span>
          {x.beres ? null : <button type="button" className={`cb-btn max-sm:w-full ${i === kini ? "cb-btn-ink" : ""}`} onClick={() => onGo(x.ke)}>{x.tombol}</button>}
        </li>
      ))}</ol>
    </>
  );
}

export function KerjaAgen({ ws, now }: { ws: Workspace; now: number }) {
  const { kerja, hemat, hargaDitahan } = kerjaAgen(ws, now);
  const dampak = [
    ...(hemat ? [{ icon: PiggyBank, nilai: `Hemat ${formatRupiah(hemat)}`, isi: "Belanja di supplier termurah" }] : []),
    ...(hargaDitahan ? [{ icon: CircleCheck, nilai: `${hargaDitahan} harga ditahan`, isi: "Untungnya di bawah batasmu" }] : []),
  ];
  return (
    <>
      <Judul icon={Bot} extra={<span className="cb-muted ml-auto text-[13px]">7 hari terakhir</span>}>Kerja agen</Judul>
      <ul className="mt-4 grid gap-x-6 gap-y-4 @[560px]:grid-cols-2 @[1000px]:grid-cols-4">{kerja.map((k) => (
        <li key={k.agen} className="flex gap-3"><Karakter agen={k.agen} ukuran={38} /><div className="min-w-0"><b className="font-semibold">{AGEN[k.agen].nama}</b>{k.isi.length ? k.isi.map((x) => <p key={x} className="cb-muted text-[13.5px]">{x}</p>) : <p className="cb-muted text-[13.5px]">Belum ada</p>}</div></li>
      ))}</ul>
      {dampak.length ? <ul className="mt-5 flex flex-wrap gap-2.5">{dampak.map((d) => <li key={d.nilai} className="flex min-w-[220px] flex-1 items-center gap-3 rounded-[18px] bg-[var(--cb-up-soft)] px-4 py-3"><d.icon size={20} className="flex-none text-[var(--cb-up)]" aria-hidden="true" /><span><b className="block font-semibold">{d.nilai}</b><span className="text-[13px]">{d.isi}</span></span></li>)}</ul> : null}
    </>
  );
}

type Baris = { icon: LucideIcon; judul: string; isi: string; tombol: string; ke: Tujuan; jumlah?: number };
const Daftar = ({ isi, onGo, urut = false }: { isi: Baris[]; onGo: (v: Tujuan) => void; urut?: boolean }) => {
  const L = urut ? "ol" : "ul";
  return (
    <L className="mt-2 divide-y divide-[var(--cb-line)]">{isi.map((x, i) => (
      <li key={x.judul} className="flex flex-wrap items-center gap-x-4 gap-y-2.5 py-3.5">
        <span className="cb-well grid h-10 w-10 flex-none place-items-center rounded-full" aria-hidden="true">{urut ? <b className="text-[14px]">{i + 1}</b> : <x.icon size={18} />}</span>
        <span className="min-w-[180px] flex-1"><b className="flex items-center gap-2 font-semibold">{x.judul}{x.jumlah ? <span className="rk-hitung">{x.jumlah}</span> : null}</b><span className="cb-muted block text-[13.5px]">{x.isi}</span></span>
        <button type="button" className="cb-btn max-sm:w-full" aria-label={`${x.tombol}, ${x.judul}`} onClick={() => onGo(x.ke)}><x.icon size={16} aria-hidden="true" />{x.tombol}</button>
      </li>
    ))}</L>
  );
};

export function PanduanView({ ws, role, onGo }: { ws: Workspace; role: Role; onGo: (v: Tujuan) => void }) {
  const [now] = useState(Date.now);
  if (role === "STAFF") return (
    <div className="rk max-w-[820px]"><Kotak label="Pekerjaan harian" className="p-5"><Judul icon={ListChecks}>Pekerjaan harian</Judul><Daftar onGo={onGo} isi={[
      { icon: ShoppingBasket, judul: "Catat penjualan", isi: "Pilih promonya dulu kalau pembeli ikut promo", tombol: "Buka kasir", ke: "kasir" },
      { icon: Truck, judul: "Catat barang datang", isi: "Cocokkan jumlahnya dengan pesanan", tombol: "Buka stok", ke: "stok" },
      { icon: ClipboardList, judul: "Selesaikan tugas", isi: "Tulis hasil hitungmu, Pemilik yang mengubah stoknya", tombol: "Buka tugas", ke: "tugas-staf", jumlah: (ws.staffTasks ?? []).filter((t) => !t.selesaiAt).length },
      { icon: MessageSquare, judul: "Tanya Asisten", isi: "Soal stok, resep, dan promo", tombol: "Tanya", ke: "chat" },
    ]} /></Kotak></div>
  );
  const belum = kesiapan(ws).some((x) => !x.beres);
  return (
    <div className="rk grid items-start gap-4 lg:grid-cols-2">
      {belum ? <Kotak label="Siapkan usahamu" className="p-5 lg:col-span-2"><MulaiUsaha ws={ws} onGo={onGo} /></Kotak> : null}
      <Kotak i={1} label="Setiap hari" className="p-5"><Judul icon={Sunrise}>Setiap hari</Judul><Daftar onGo={onGo} isi={[
        { icon: TrendingUp, judul: "Baca Brief HQ", isi: "Omzet, laba, dan yang perlu perhatian", tombol: "Ringkasan", ke: "dashboard" },
        { icon: ClipboardCheck, judul: "Putuskan belanja", isi: "Agen menyiapkan, kamu yang menyetujui", tombol: "Persetujuan", ke: "approvals", jumlah: drafTerbuka(ws).length },
        { icon: ListChecks, judul: "Cek kabar", isi: "Stok habis, laporan, dan hasil kerja staf", tombol: "Kabar", ke: "kabar", jumlah: kabarBaru(ws, now) },
      ]} /></Kotak>
      <Kotak i={2} label="Satu promo sampai selesai" className="p-5"><Judul icon={Megaphone}>Satu promo sampai selesai</Judul><Daftar urut onGo={onGo} isi={[
        { icon: MessageSquare, judul: "Minta ke HQ", isi: ws.offers[0] ? `Siapkan 50 ${ws.offers[0].name} harga ${formatRupiah(ws.offers[0].priceIdr ?? 20000)}` : "Sebut menu, jumlah, dan harganya", tombol: "Chat HQ", ke: "chat" },
        { icon: ClipboardCheck, judul: "Setujui belanjanya", isi: "Kalau bahannya kurang, pesan ke supplier lewat WhatsApp", tombol: "Persetujuan", ke: "approvals" },
        { icon: Package, judul: "Terima barang", isi: "Dicatat di Stok, barulah stok bertambah", tombol: "Stok", ke: "stok" },
        { icon: ShoppingBasket, judul: "Jual", isi: "Pilih promonya di Kasir supaya hasilnya terhitung", tombol: "Kasir", ke: "kasir" },
        { icon: TrendingUp, judul: "Simpan hasilnya", isi: "Dipakai untuk saran promo berikutnya", tombol: "Promo", ke: "promo" },
      ]} /></Kotak>
      <Kotak i={3} label="Siapa mengerjakan apa" className="p-5 lg:col-span-2"><Judul icon={Bot}>Siapa mengerjakan apa</Judul><ul className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{([["HQ", "membagi tugas dan merangkum jawaban"], ["FINANCE", "menghitung modal, untung, dan laporan"], ["OPS", "memantau stok dan membandingkan supplier"], ["CREATIVE", "membuat poster dan teks promo"]] as const).map(([a, t]) => <li key={a} className="flex gap-3"><Karakter agen={a} ukuran={38} /><p><b className="block font-semibold">{AGEN[a].nama}</b><span className="cb-muted text-[13.5px]">{kapital(t)}</span></p></li>)}</ul></Kotak>
    </div>
  );
}
