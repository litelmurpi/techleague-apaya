"use client";
// Stok untuk Staf: barang datang dari pesanan atau belanja langsung, sisa bahan, dan buku stok. Tanpa harga dan total.

import { useState, type FormEvent } from "react";
import { ArrowDownUp, Check, Package, PackageCheck, PackagePlus, Plus, Search, Truck } from "lucide-react";
import { formatQty } from "@/lib/umkm-engine";
import { stokStaf, type Bahan, type BarisMutasi, type Pesanan, type StokBahan, type Workspace } from "./kedai";
import { Bola, Isian, Judul, KepalaPanel, Kosong, Kotak, PanelKanan, Tab } from "./bagian";
import { waktuTeks } from "./bahasa";
import { BESAR, cukupUntuk, desimal, keAngka, keTeks } from "./data-view";
import { pintu, useAngka, useKirim } from "./pintu";

type Form = { p?: Pesanan; kunci: number };
export const STATUS_STOK: Record<StokBahan["status"], [string, string]> = { HABIS: ["Habis", "stop"], MENIPIS: ["Menipis", "awas"], KOSONG: ["Belum dihitung", "awas"], AMAN: ["Aman", ""] };
const JENIS: Record<BarisMutasi["jenis"], string> = { TERJUAL: "Terjual", BATAL: "Transaksi dibatalkan", DATANG: "Barang datang", KOREKSI: "Koreksi" };

/** Pemilik melihat perkiraan habisnya; Staf hanya status, karena perkiraan memakai data penjualan dan supplier. */
export function StokView({ isOwner, ...p }: { ws: Workspace; isOwner: boolean; toast: (t: string) => void }) {
  return isOwner ? <StokPemilik {...p} /> : <Isi {...p} stok={stokStaf(p.ws)} />;
}
function StokPemilik(p: { ws: Workspace; toast: (t: string) => void }) {
  const { ringkas } = useAngka("7");
  return <Isi {...p} stok={ringkas?.stok ?? stokStaf(p.ws)} />;
}

function Isi({ ws, stok, toast }: { ws: Workspace; stok: StokBahan[]; toast: (t: string) => void }) {
  const [tab, setTab] = useState<"sisa" | "riwayat">("sisa");
  const [cari, setCari] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [isi, setIsi] = useState(form);
  if (form && form !== isi) setIsi(form);
  const [now] = useState(Date.now);
  const buka = (p?: Pesanan) => setForm({ p, kunci: (isi?.kunci ?? 0) + 1 });
  const tutup = (pesan?: string) => { setForm(null); if (pesan) toast(pesan); };
  const pesanan = ws.pesanan;
  const cocok = (n: string) => n.toLowerCase().includes(cari.trim().toLowerCase());
  const daftar = stok.filter((s) => cocok(s.nama) && ws.items.some((b) => b.id === s.itemId));

  return (
    <div className="rk grid gap-4">
      {pesanan.length ? (
        <Kotak label="Menunggu barang datang" className="p-5">
          <Judul icon={Truck} extra={<span className="rk-hitung">{pesanan.length}</span>}>Menunggu barang datang</Judul>
          <ul className="mt-2 divide-y divide-[var(--cb-line)]">{pesanan.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 py-3">
              <Bola icon={Truck} warna="ops" />
              <div className="min-w-[180px] flex-1"><p className="font-semibold">{p.baris.filter((b) => b.sisa > 0).map((b) => `${b.nama} ${formatQty(b.sisa, b.unit)}`).join(", ")}</p><p className="cb-muted text-[13px]">{p.poNumber}, dipesan {waktuTeks(p.at, now)}{p.baris.some((b) => b.datang > 0) ? ", sudah datang sebagian" : ""}</p></div>
              <button type="button" className="cb-btn cb-btn-ink max-sm:h-12! max-sm:w-full" onClick={() => buka(p)}><PackageCheck size={16} aria-hidden="true" />Barang datang</button>
            </li>
          ))}</ul>
        </Kotak>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <div className="max-sm:w-full"><Tab label="Bagian stok" value={tab} onChange={setTab} items={[{ id: "sisa", label: "Sisa bahan" }, { id: "riwayat", label: "Buku stok" }]} /></div>
        <label className="relative ml-auto min-w-0 flex-1 sm:max-w-[280px]"><span className="sr-only">Cari bahan</span><Search size={17} className="cb-muted pointer-events-none absolute left-4 top-1/2 z-[1] -translate-y-1/2" aria-hidden="true" /><input type="search" className="cb-input h-11! rounded-full! pl-11!" placeholder="Cari bahan" value={cari} onChange={(e) => setCari(e.target.value)} /></label>
        {ws.items.length ? <button type="button" className={`cb-btn h-11! max-sm:w-full ${pesanan.length ? "" : "cb-btn-ink"}`} onClick={() => buka()}><PackagePlus size={16} aria-hidden="true" />Catat barang masuk</button> : null}
      </div>

      {tab === "riwayat" ? <Buku ws={ws} cocok={cocok} now={now} /> : (
        <Kotak key="sisa" label="Sisa bahan" className="px-5 py-2 max-sm:px-4">
          {daftar.length ? <ul className="divide-y divide-[var(--cb-line)]">{daftar.map((s) => { const c = cukupUntuk(ws.items.find((b) => b.id === s.itemId)!, ws); const [teks, nada] = STATUS_STOK[s.status]; return (
            <li key={s.itemId} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3.5">
              <div className="min-w-[150px] flex-1"><p className="font-semibold">{s.nama}</p><p className="cb-muted text-[13px]">{[c && c.porsi ? `Bisa ${c.porsi.toLocaleString("id-ID")} ${c.menu}` : c ? `Belum cukup untuk 1 ${c.menu}` : "Belum dipakai di menu", s.stok && s.hariLagi !== null ? `sekitar ${Math.floor(s.hariLagi)} hari lagi` : ""].filter(Boolean).join(", ")}</p></div>
              <b className="text-[17px] font-semibold sm:w-[110px] sm:text-right">{s.stok === null ? "Belum ada" : formatQty(s.stok, s.unit)}</b>
              <span className="sm:w-[118px]"><span className={`rk-status is-${nada} inline-block`}>{teks}</span></span>
            </li>
          ); })}</ul> : <Kosong icon={ws.items.length ? Search : Package} teks={ws.items.length ? "Bahan tidak ditemukan" : "Belum ada bahan"} />}
        </Kotak>
      )}

      <PanelKanan buka={!!form} onClose={() => tutup()} judulId="stok-panel">
        {isi?.p ? <FormPesanan key={isi.kunci} p={isi.p} onClose={tutup} /> : isi ? <FormMasuk key={isi.kunci} bahan={ws.items} onClose={tutup} /> : null}
      </PanelKanan>
    </div>
  );
}

function Buku({ ws, cocok, now }: { ws: Workspace; cocok: (n: string) => boolean; now: number }) {
  const [banyak, setBanyak] = useState(40);
  const semua = ws.mutasi;
  const baris = semua.filter((m) => cocok(m.nama));
  return (
    <Kotak key="riwayat" label="Buku stok" className="px-5 py-2 max-sm:px-4">
      {baris.length ? <ul className="divide-y divide-[var(--cb-line)]">{baris.slice(0, banyak).map((m) => (
        <li key={m.id} className="flex items-center gap-4 py-3"><div className="min-w-0 flex-1"><p className="font-semibold">{m.nama}</p><p className="cb-muted text-[13px]">{JENIS[m.jenis]}, {waktuTeks(m.at, now)}{m.alasan ? `. ${m.alasan}` : ""}</p></div><p className="text-right"><b className={`font-semibold ${m.delta > 0 ? "text-[var(--cb-up)]" : ""}`}>{m.delta > 0 ? "+" : "−"}{formatQty(Math.abs(m.delta), m.unit)}</b><span className="cb-muted block text-[12.5px]">Sisa {formatQty(m.sisa, m.unit)}</span></p></li>
      ))}</ul> : <Kosong icon={ArrowDownUp} teks={semua.length ? "Bahan tidak ditemukan" : "Belum ada perubahan stok"} />}
      {baris.length > banyak ? <button type="button" className="cb-btn mx-auto my-3 flex!" onClick={() => setBanyak((n) => n + 40)}><Plus size={16} aria-hidden="true" />Tampilkan lagi</button> : null}
    </Kotak>
  );
}

const Kaki = ({ galat, sibuk }: { galat: string; sibuk: boolean }) => <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5">{galat ? <p role="alert" className="mb-3 font-semibold text-[var(--cb-down)]">{galat}</p> : null}<button type="submit" className="cb-btn cb-btn-ink h-12! w-full" disabled={sibuk}><Check size={16} aria-hidden="true" />{sibuk ? "Menyimpan" : "Tambahkan ke stok"}</button></footer>;
const Jumlah = ({ value, onChange, satuan, label }: { value: string; onChange: (v: string) => void; satuan: string; label: string }) => (
  <Isian label={label}><span className="relative"><input className="cb-input h-12! pr-14! text-[16px]!" inputMode="decimal" value={value} maxLength={9} onChange={(e) => onChange(desimal(e.target.value))} /><span className="cb-muted pointer-events-none absolute right-4 top-1/2 -translate-y-1/2">{satuan}</span></span></Isian>
);

/** Terisi sesuai pesanan; staf cukup mengubah yang datangnya kurang. */
function FormPesanan({ p, onClose }: { p: Pesanan; onClose: (pesan?: string) => void }) {
  const baris = p.baris.filter((b) => b.sisa > 0);
  const [isi, setIsi] = useState<Record<string, string>>(() => Object.fromEntries(baris.map((b) => [b.itemId, keTeks(b.sisa / BESAR[b.unit].kali)])));
  const { sibuk, galat, setGalat, kirim } = useKirim("Barang gagal dicatat.");
  const simpan = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const alasan = String(new FormData(e.currentTarget).get("catatan") ?? "");
    if (await kirim(() => pintu.terimaBarang({ pesanan: p, isi: Object.fromEntries(baris.map((b) => [b.itemId, keAngka(isi[b.itemId]) * BESAR[b.unit].kali])), alasan }))) onClose("Stok bertambah");
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex min-h-0 flex-1 flex-col">
      <KepalaPanel id="stok-panel" judul="Barang datang" sub={p.poNumber} onClose={() => onClose()} />
      <div className="cb-scroll grid flex-1 content-start gap-4 overflow-y-auto px-6 pb-6 max-sm:px-5">
        {baris.map((b) => <div key={b.itemId} className="cb-well grid gap-3 rounded-[20px] p-4"><p className="flex justify-between gap-3"><b className="font-semibold">{b.nama}</b><span className="cb-muted">Ditunggu {formatQty(b.sisa, b.unit)}</span></p><Jumlah label="Yang datang" satuan={BESAR[b.unit].nama} value={isi[b.itemId]} onChange={(v) => setIsi((x) => ({ ...x, [b.itemId]: v }))} /></div>)}
        <Isian label="Catatan"><input name="catatan" className="cb-input h-12!" maxLength={150} placeholder="Boleh dikosongkan" /></Isian>
      </div>
      <Kaki galat={galat} sibuk={sibuk} />
    </form>
  );
}

function FormMasuk({ bahan, onClose }: { bahan: Bahan[]; onClose: (pesan?: string) => void }) {
  const [item, setItem] = useState(bahan[0]?.id ?? "");
  const [jumlah, setJumlah] = useState("");
  const { sibuk, galat, setGalat, kirim } = useKirim("Barang gagal dicatat.");
  const b = bahan.find((x) => x.id === item)!;
  const masuk = keAngka(jumlah) * BESAR[b.baseUnit].kali;
  const simpan = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const alasan = String(new FormData(e.currentTarget).get("alasan") ?? "");
    if (await kirim(() => pintu.terimaBarang({ isi: { [item]: masuk }, alasan }))) onClose(`Stok ${b.name} bertambah`);
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex min-h-0 flex-1 flex-col">
      <KepalaPanel id="stok-panel" judul="Catat barang masuk" sub="Untuk barang di luar pesanan" onClose={() => onClose()} />
      <div className="cb-scroll grid flex-1 content-start gap-4 overflow-y-auto px-6 pb-6 max-sm:px-5">
        <Isian label="Bahan"><select className="cb-input h-12!" value={item} onChange={(e) => setItem(e.target.value)}>{bahan.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Isian>
        <Jumlah label="Jumlah yang masuk" satuan={BESAR[b.baseUnit].nama} value={jumlah} onChange={setJumlah} />
        <Isian label="Dari mana"><input name="alasan" className="cb-input h-12!" maxLength={150} placeholder="Beli di pasar" /></Isian>
        {masuk > 0 ? <p className="cb-well rounded-[20px] p-4">Stok {b.name} jadi <b className="font-semibold">{formatQty((b.stock ?? 0) + masuk, b.baseUnit)}</b></p> : null}
      </div>
      <Kaki galat={galat} sibuk={sibuk} />
    </form>
  );
}
