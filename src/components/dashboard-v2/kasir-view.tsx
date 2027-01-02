"use client";
// Kasir untuk Staf: menu, keranjang, promo, kembalian, dan daftar transaksi (dipakai juga di Laporan untuk Pemilik). Harga serta stok dihitung di server; penjualan.ts hanya menghitung sisa porsi untuk layar.

import { useState, type FormEvent } from "react";
import { Ban, Check, Minus, Plus, ReceiptText, Search, ShoppingBasket, Tag, X } from "lucide-react";
import { formatRupiah } from "@/lib/umkm-engine";
import type { Menu, Penjualan, PromoKasir, Workspace } from "./kedai";
import { Isian, KepalaPanel, Kosong, Kotak, PanelKanan, Tab, angka, ribuan } from "./bagian";
import { kapital, waktuTeks } from "./bahasa";
import { sisaPorsi, type Keranjang } from "./penjualan";
import { pintu, useKirim } from "./pintu";

const UANG = [20_000, 50_000, 100_000];
const HALANGAN: Record<NonNullable<Menu["halangan"]>, string> = { NO_PRICE: "Harga belum diisi", DATA_INCOMPLETE: "Resep belum lengkap", OUT_OF_STOCK: "Bahan habis" };
type Umum = { ws: Workspace; toast: (t: string) => void };

export function KasirView({ ws, isOwner, toast }: Umum & { isOwner: boolean }) {
  const [tab, setTab] = useState<"jual" | "transaksi">("jual");
  return (
    <div className="rk grid gap-4">
      <div className="max-sm:w-full sm:w-max"><Tab label="Bagian kasir" value={tab} onChange={setTab} items={[{ id: "jual", label: "Pesanan baru" }, { id: "transaksi", label: "Transaksi" }]} /></div>
      {/* Pesanan tetap terpasang supaya keranjang tidak hilang saat melihat transaksi. */}
      <div hidden={tab !== "jual"}><Jual ws={ws} toast={toast} /></div>
      {tab === "transaksi" ? <Transaksi ws={ws} isOwner={isOwner} toast={toast} /> : null}
    </div>
  );
}

function Jual({ ws, toast }: Umum) {
  const [isi, setIsi] = useState<Keranjang>({});
  const [promoId, setPromoId] = useState("");
  const [uang, setUang] = useState("");
  const [cari, setCari] = useState("");
  const [buka, setBuka] = useState(false);
  const { sibuk, galat, setGalat, kirim } = useKirim("Transaksi gagal disimpan.");
  const [struk, setStruk] = useState<{ total: number; kembali: number | null } | null>(null);

  const daftar = ws.offers.filter((o) => o.active !== false);
  const promos = ws.promoKasir;
  const promo = promos.find((p) => p.planId === promoId);
  const harga = (o: Menu) => (promo?.offerId === o.id ? promo.priceIdr : (o.priceIdr ?? null));
  /** Porsi promo yang masih bisa masuk keranjang ini: sisa bahannya, dan jatah promo dari server. */
  const maksPromo = (p: PromoKasir) => Math.min(p.maks ?? Infinity, sisaPorsi(ws, p.offerId, { ...isi, [p.offerId]: 0 }));
  const sisa = (o: Menu) => Math.max(0, Math.min(sisaPorsi(ws, o.id, isi), promo?.offerId === o.id ? maksPromo(promo) - (isi[o.id] ?? 0) : Infinity));
  // Menu tanpa harga biasa tetap bisa dijual dengan harga promo.
  const halangan = (o: Menu) => (o.halangan === "NO_PRICE" && harga(o) ? (sisaPorsi(ws, o.id, {}) ? null : HALANGAN.OUT_OF_STOCK) : o.halangan ? HALANGAN[o.halangan] : null);
  const baris = daftar.flatMap((o) => { const h = harga(o); return isi[o.id] && h ? [{ o, h, n: isi[o.id] }] : []; });
  const total = baris.reduce((s, b) => s + b.h * b.n, 0), jumlah = baris.reduce((s, b) => s + b.n, 0);
  const diterima = Number(uang) || 0;
  const tampil = daftar.filter((o) => o.name.toLowerCase().includes(cari.trim().toLowerCase()));

  const atur = (o: Menu, d: 1 | -1) => {
    setGalat(""); setStruk(null);
    if (d > 0 && !sisa(o)) return;
    const n = Math.max(0, (isi[o.id] ?? 0) + d);
    setIsi((x) => ({ ...x, [o.id]: n }));
    if (!n && promo?.offerId === o.id) setPromoId("");
  };
  const pakaiPromo = (id: string, offerId: string, maks: number) => {
    setGalat(""); setStruk(null);
    if (promoId === id) return setPromoId("");
    setPromoId(id); setIsi((x) => ({ ...x, [offerId]: Math.min(maks, x[offerId] || 1) }));
  };
  const kosongkan = () => { setIsi({}); setPromoId(""); setUang(""); setGalat(""); };
  const bayar = async () => {
    if (!(await kirim(() => pintu.jual(baris.map(({ o, h, n }) => ({ offerId: o.id, qty: n, harga: h })), promo && isi[promo.offerId] ? promo : undefined)))) return;
    setStruk({ total, kembali: diterima ? diterima - total : null });
    kosongkan(); toast("Transaksi tersimpan");
  };

  if (!daftar.length) return <Kotak label="Menu"><Kosong icon={ShoppingBasket} teks="Belum ada menu di kedai ini" /></Kotak>;

  const keranjang = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="cb-scroll flex-1 overflow-y-auto px-5">
        {struk && !baris.length ? (
          <div role="status" className="grid justify-items-center gap-2 py-8 text-center"><span className="rk-sukses h-14! w-14!"><Check size={24} strokeWidth={2.6} aria-hidden="true" /></span><p className="mt-3 text-[18px] font-semibold">{formatRupiah(struk.total)} tersimpan</p>{struk.kembali !== null ? <p className="text-[22px] font-semibold tracking-[-0.02em]">Kembalian {formatRupiah(struk.kembali)}</p> : null}</div>
        ) : !baris.length ? <Kosong icon={ShoppingBasket} teks="Ketuk menu untuk mulai" /> : (
          <ul className="divide-y divide-[var(--cb-line)]">{baris.map(({ o, h, n }) => (
            <li key={o.id} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1"><p className="font-semibold leading-tight">{o.name}</p><p className="cb-muted text-[13px]">{formatRupiah(h * n)}{promo?.offerId === o.id ? ", harga promo" : ""}</p></div>
              <div className="cb-well flex items-center rounded-full">
                <button type="button" className="grid h-11 w-11 place-items-center rounded-full" aria-label={`Kurangi ${o.name}`} onClick={() => atur(o, -1)}><Minus size={16} aria-hidden="true" /></button>
                <b className="w-6 text-center font-semibold">{n}</b>
                <button type="button" className="grid h-11 w-11 place-items-center rounded-full disabled:opacity-30" disabled={!sisa(o)} aria-label={`Tambah lagi ${o.name}`} onClick={() => atur(o, 1)}><Plus size={16} aria-hidden="true" /></button>
              </div>
            </li>
          ))}</ul>
        )}
      </div>
      {baris.length ? (
        <div className="grid gap-3 border-t border-[var(--cb-line)] p-5">
          <p className="flex items-baseline justify-between"><span className="cb-muted">Total</span><b className="text-[28px] font-semibold tracking-[-0.03em]">{formatRupiah(total)}</b></p>
          <Isian label="Uang diterima"><input className="cb-input h-12! text-[16px]!" inputMode="numeric" placeholder="Boleh dikosongkan" value={ribuan(uang)} maxLength={12} onChange={(e) => setUang(angka(e.target.value))} /></Isian>
          <div className="flex flex-wrap gap-2"><button type="button" className="cb-btn cb-btn-sm" onClick={() => setUang(String(total))}>Uang pas</button>{UANG.filter((v) => v > total).map((v) => <button key={v} type="button" className="cb-btn cb-btn-sm" onClick={() => setUang(String(v))}>{formatRupiah(v)}</button>)}</div>
          {diterima ? <p className={`flex justify-between rounded-[14px] px-4 py-3 font-semibold ${diterima >= total ? "bg-[var(--cb-up-soft)] text-[var(--cb-up)]" : "bg-[var(--cb-warn-soft)] text-[var(--cb-warn)]"}`}><span>{diterima >= total ? "Kembalian" : "Masih kurang"}</span><span>{formatRupiah(Math.abs(diterima - total))}</span></p> : null}
          {galat ? <p role="alert" className="font-semibold text-[var(--cb-down)]">{galat}</p> : null}
          <button type="button" className="cb-btn cb-btn-ink h-13! text-[15px]!" disabled={sibuk || (diterima > 0 && diterima < total)} onClick={() => void bayar()}><Check size={17} aria-hidden="true" />{sibuk ? "Menyimpan" : "Simpan transaksi"}</button>
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="grid items-start gap-4 max-lg:pb-20 lg:grid-cols-[minmax(0,1fr)_350px]">
      <div className="grid gap-4">
        {promos.length ? (
          <Kotak label="Promo aktif" className="p-4">
            <h2 className="flex items-center gap-2 font-semibold"><Tag size={17} className="cb-muted" aria-hidden="true" />Promo aktif</h2>
            <div className="mt-3 flex flex-wrap gap-2">{promos.map((p) => { const maks = maksPromo(p), pakai = promoId === p.planId; return <button key={p.planId} type="button" aria-pressed={pakai} disabled={!maks} className={`cb-btn h-11! ${pakai ? "cb-btn-ink" : ""}`} onClick={() => pakaiPromo(p.planId, p.offerId, maks)}>{pakai ? <X size={15} aria-hidden="true" /> : null}{p.offerName} {formatRupiah(p.priceIdr)}{maks ? "" : ", bahan habis"}</button>; })}</div>
          </Kotak>
        ) : null}
        <label className="relative"><span className="sr-only">Cari menu</span><Search size={17} className="cb-muted pointer-events-none absolute left-4 top-1/2 z-[1] -translate-y-1/2" aria-hidden="true" /><input type="search" className="cb-input h-12! rounded-full! pl-11!" placeholder="Cari menu" value={cari} onChange={(e) => setCari(e.target.value)} /></label>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-4">
          {tampil.map((o) => { const n = isi[o.id] ?? 0, h = harga(o), mati = halangan(o), s = sisa(o); return (
            <li key={o.id}><button type="button" disabled={!!mati || !s} className={`rk-menu ${n ? "is-pilih" : ""}`} onClick={() => atur(o, 1)} aria-label={`Tambah ${o.name}`}>
              <span className="text-[16px] font-semibold leading-tight tracking-[-0.01em]">{o.name}</span>
              <span className="mt-auto flex w-full items-end justify-between gap-2"><span><b className="block text-[15px] font-semibold">{h ? formatRupiah(h) : "Belum ada harga"}</b><span className={`text-[12.5px] ${mati ? "font-semibold text-[var(--cb-down)]" : s <= 5 ? "font-semibold text-[var(--cb-warn)]" : "cb-muted"}`}>{mati ?? (s ? `Bisa ${s} porsi lagi` : "Sudah maksimal")}</span></span>{n ? <span className="rk-hitung">{n}</span> : null}</span>
            </button></li>
          ); })}
        </ul>
        {!tampil.length ? <Kotak label="Hasil pencarian"><Kosong icon={Search} teks="Menu tidak ditemukan"><button type="button" className="cb-btn" onClick={() => setCari("")}>Hapus pencarian</button></Kosong></Kotak> : null}
      </div>
      <Kotak i={1} label="Pesanan" className="flex max-h-[calc(100dvh-215px)] min-h-[300px] flex-col max-lg:hidden lg:sticky lg:top-0">
        <header className="flex min-h-16 items-center justify-between px-5 py-3"><h2 className="text-[17px] font-semibold">Pesanan</h2>{baris.length ? <button type="button" className="cb-btn cb-btn-sm" onClick={kosongkan}>Kosongkan</button> : null}</header>
        {keranjang}
      </Kotak>
      {jumlah ? <button type="button" className="cb-btn cb-btn-ink fixed inset-x-4 bottom-[calc(max(12px,env(safe-area-inset-bottom))+72px)] z-30 h-14! justify-between! px-6! text-[15px]! lg:hidden!" onClick={() => setBuka(true)}><span>{jumlah} porsi</span><span>Bayar {formatRupiah(total)}</span></button> : null}
      <PanelKanan buka={buka} onClose={() => setBuka(false)} judulId="kasir-panel"><KepalaPanel id="kasir-panel" judul="Pesanan" onClose={() => setBuka(false)} />{keranjang}{struk && !baris.length ? <div className="p-5"><button type="button" className="cb-btn cb-btn-ink h-12! w-full" onClick={() => { setBuka(false); setStruk(null); }}>Pesanan berikutnya</button></div> : null}</PanelKanan>
    </div>
  );
}

export function Transaksi({ ws, isOwner, toast }: Umum & { isOwner: boolean }) {
  const [batal, setBatal] = useState<Penjualan | null>(null);
  const [isi, setIsi] = useState<Penjualan | null>(null);
  if (batal && batal !== isi) setIsi(batal);
  const [banyak, setBanyak] = useState(30);
  const [now] = useState(Date.now);
  const semua = ws.sales;
  if (!semua.length) return <Kotak label="Transaksi"><Kosong icon={ReceiptText} teks="Belum ada transaksi" /></Kotak>;
  return (
    <Kotak label="Transaksi terbaru" className="px-5 py-2 max-sm:px-4">
      <ul className="divide-y divide-[var(--cb-line)]">{semua.slice(0, banyak).map((t) => (
        <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5">
          <div className="min-w-[200px] flex-1"><p className="font-semibold">{t.baris.map((b) => `${b.qty} ${b.nama}`).join(", ")}</p><p className="cb-muted text-[13px]">{kapital(waktuTeks(t.at, now))}{t.promo ? ", harga promo" : ""}{t.alasanBatal ? `. Dibatalkan: ${t.alasanBatal}` : ""}</p></div>
          <b className={`text-[16px] font-semibold ${t.batal ? "cb-muted line-through" : ""}`}>{formatRupiah(t.totalIdr)}</b>
          {t.batal ? <span className="rk-status is-stop">Dibatalkan</span> : isOwner ? <button type="button" className="cb-btn" onClick={() => setBatal(t)}><Ban size={15} aria-hidden="true" />Batalkan</button> : null}
        </li>
      ))}</ul>
      {semua.length > banyak ? <button type="button" className="cb-btn mx-auto my-3 flex!" onClick={() => setBanyak((n) => n + 30)}><Plus size={16} aria-hidden="true" />Tampilkan lagi</button> : null}
      <PanelKanan buka={!!batal} onClose={() => setBatal(null)} judulId="batal-panel">{isi ? <FormBatal key={isi.id} t={isi} toast={toast} onClose={() => setBatal(null)} /> : null}</PanelKanan>
    </Kotak>
  );
}

function FormBatal({ t, toast, onClose }: { t: Penjualan; toast: (t: string) => void; onClose: () => void }) {
  const { sibuk, galat, setGalat, kirim } = useKirim("Transaksi gagal dibatalkan.");
  const simpan = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const alasan = String(new FormData(e.currentTarget).get("alasan") ?? "");
    if (await kirim(() => pintu.batalkanTransaksi(t, alasan))) { toast("Transaksi dibatalkan, stok dikembalikan"); onClose(); }
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex min-h-0 flex-1 flex-col">
      <KepalaPanel id="batal-panel" judul="Batalkan transaksi" sub={formatRupiah(t.totalIdr)} onClose={onClose} />
      <div className="cb-scroll flex-1 space-y-5 overflow-y-auto px-6 pb-6 max-sm:px-5">
        <ul className="cb-well rounded-[20px] px-5 py-2">{t.baris.map((b) => <li key={b.offerId ?? b.nama} className="flex justify-between gap-4 py-2"><span>{b.qty} {b.nama}</span><b className="font-semibold">{formatRupiah(b.qty * b.hargaIdr)}</b></li>)}</ul>
        <Isian label="Alasan"><input name="alasan" autoFocus className="cb-input h-12!" maxLength={200} placeholder="Salah input pesanan" /></Isian>
      </div>
      <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5">{galat ? <p role="alert" className="mb-3 font-semibold text-[var(--cb-down)]">{galat}</p> : null}<button type="submit" className="cb-btn cb-btn-ink h-12! w-full" disabled={sibuk}><Ban size={16} aria-hidden="true" />Batalkan dan kembalikan stok</button></footer>
    </form>
  );
}
