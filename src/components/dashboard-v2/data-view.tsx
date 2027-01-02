"use client";
// Menu & Supplier (Data Usaha di PRD): bahan dan stok, menu dan resep, supplier, serta batas usaha. Semuanya bisa ditambah dan diubah.

import { useState, type FormEvent } from "react";
import { Check, CircleAlert, Coffee, Package, Pencil, Plus, Save, Search, Trash2, Truck } from "lucide-react";
import { calculateOfferHpp, formatQty, formatRupiah, minPriceIdr, normalizeQty, type BaseUnit, type CatalogOffer } from "@/lib/umkm-engine";
import type { Bahan, Menu, Workspace } from "./kedai";
import { Bola, Isian, KepalaPanel, Kosong, Kotak, PanelKanan, Tab, angka, persen, ribuan } from "./bagian";
import { FormSupplier } from "./belanja";
import { keAngka, keTeks } from "./belanja-model";
import { ramah } from "./bahasa";
import { kedaiKini, pintu, useKirim } from "./pintu";

type Bagian = "bahan" | "menu" | "supplier" | "batas";
type Form = { jenis: "bahan"; item?: Bahan } | { jenis: "menu"; offer?: Menu } | { jenis: "supplier"; quoteId?: string; itemId?: string };
const ID = "data-panel-judul";

/** Pemilik mengisi per liter atau kilogram, mesin menyimpan per ml atau gram. */
export const BESAR: Record<BaseUnit, { nama: string; kali: number }> = { ml: { nama: "liter", kali: 1000 }, g: { nama: "kg", kali: 1000 }, pcs: { nama: "pcs", kali: 1 } };
export const desimal = (s: string) => s.replace(/[^\d,]/g, "").replace(/(,.*),/g, "$1");
export { keAngka, keTeks };
const modal = (o: CatalogOffer, ws: Workspace) => calculateOfferHpp(o, ws.items);

/** Berapa porsi yang masih bisa dibuat dari satu bahan, dihitung dari resep yang paling boros. */
export function cukupUntuk(item: Bahan, ws: Workspace): { porsi: number; menu: string } | null {
  let hasil: { porsi: number; menu: string } | null = null;
  for (const o of ws.offers) if (o.active !== false) for (const c of o.components) {
    if (c.itemId !== item.id) continue;
    const q = normalizeQty(c.qty, c.unit ?? item.baseUnit, item.baseUnit);
    if (!q.ok || !(q.qty > 0)) continue;
    const porsi = Math.floor((item.stock ?? 0) / q.qty);
    if (!hasil || porsi < hasil.porsi) hasil = { porsi, menu: o.name };
  }
  return hasil;
}

export function DataView({ ws, toast }: { ws: Workspace; toast: (t: string) => void }) {
  const [bagian, setBagian] = useState<Bagian>(() => (!ws.items.length ? "bahan" : ws.offers.length && !ws.quotes.length ? "supplier" : "menu"));
  const [cari, setCari] = useState("");
  const [form, setForm] = useState<(Form & { kunci: number }) | null>(null);
  const [isi, setIsi] = useState(form);
  if (form && form !== isi) setIsi(form);
  const buka = (f: Form) => setForm({ ...f, kunci: Date.now() });
  const tutup = (pesan?: string) => { setForm(null); if (pesan) toast(pesan); };
  const cocok = (s: string) => s.toLowerCase().includes(cari.trim().toLowerCase());
  const tambah = bagian === "bahan" ? { label: "Tambah bahan", f: { jenis: "bahan" } as Form } : bagian === "menu" ? { label: "Tambah menu", f: { jenis: "menu" } as Form } : { label: "Tambah supplier", f: { jenis: "supplier" } as Form };

  const daftarBahan = ws.items.filter((x) => cocok(x.name)).map((x) => ({ x, c: cukupUntuk(x, ws) })).sort((a, b) => (a.c?.porsi ?? 1e9) - (b.c?.porsi ?? 1e9));
  const daftarMenu = ws.offers.filter((x) => cocok(x.name));
  const daftarSupplier = ws.quotes.filter((q) => cocok(q.supplierName) || cocok(ws.items.find((i) => i.id === q.itemId)?.name ?? ""));
  const tidakAda = <Kosong icon={Search} teks={`Tidak ada yang cocok dengan "${cari.trim()}"`}><button type="button" className="cb-btn" onClick={() => setCari("")}>Hapus pencarian</button></Kosong>;

  return (
    <div className="rk grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="max-sm:w-full"><Tab label="Bagian data" value={bagian} onChange={(v) => { setBagian(v); setCari(""); }} items={[{ id: "menu", label: "Menu", jumlah: ws.offers.length }, { id: "bahan", label: "Bahan", jumlah: ws.items.length }, { id: "supplier", label: "Supplier", jumlah: ws.quotes.length }, { id: "batas", label: "Batas" }]} /></div>
        {bagian !== "batas" ? (
          <>
            <label className="relative ml-auto min-w-0 flex-1 sm:max-w-[280px]"><span className="sr-only">Cari {bagian}</span><Search size={17} className="cb-muted pointer-events-none absolute left-4 top-1/2 -translate-y-1/2" aria-hidden="true" /><input type="search" className="cb-input h-11! rounded-full! pl-11!" placeholder={`Cari ${bagian}`} value={cari} onChange={(e) => setCari(e.target.value)} /></label>
            <button type="button" className="cb-btn cb-btn-ink h-11!" onClick={() => buka(tambah.f)}><Plus size={16} aria-hidden="true" />{tambah.label}</button>
          </>
        ) : null}
      </div>

      {bagian === "bahan" ? (
        <Kotak key="bahan" label="Bahan dan stok" className="px-5 py-2 max-sm:px-4">
          {!ws.items.length ? <Kosong icon={Package} teks="Belum ada bahan"><button type="button" className="cb-btn cb-btn-ink" onClick={() => buka({ jenis: "bahan" })}><Plus size={16} aria-hidden="true" />Tambah bahan</button></Kosong> : daftarBahan.length ? (
            <ul className="divide-y divide-[var(--cb-line)]">
              {daftarBahan.map(({ x, c }) => {
                const s = x.stock === null ? ["Belum dihitung", "awas"] : x.stock === 0 ? ["Habis", "stop"] : c && c.porsi < 20 ? ["Menipis", "awas"] : ["Aman", ""];
                return (
                  <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5">
                    <div className="min-w-[170px] flex-1"><p className="font-semibold">{x.name}</p><p className="cb-muted text-[13px]">{c?.porsi === 0 ? `Belum cukup untuk 1 ${c.menu}` : c ? `Cukup untuk ${c.porsi.toLocaleString("id-ID")} ${c.menu}` : "Belum dipakai di menu"}</p></div>
                    <p className="text-[16px] font-semibold sm:w-[110px] sm:text-right">{x.stock === null ? "Belum ada" : formatQty(x.stock, x.baseUnit)}</p>
                    <p className={`w-[150px] text-right text-[13px] max-md:hidden ${x.unitCostIdr === null ? "font-semibold text-[var(--cb-warn)]" : "cb-muted"}`}>{x.unitCostIdr === null ? "Harga belum diisi" : `${formatRupiah(x.unitCostIdr * BESAR[x.baseUnit].kali)} per ${BESAR[x.baseUnit].nama}`}</p>
                    <span className="w-[118px] max-sm:w-auto"><span className={`rk-status is-${s[1]} inline-block`}>{s[0]}</span></span>
                    <button type="button" className="cb-btn max-sm:ml-auto" aria-label={`Ubah ${x.name}`} onClick={() => buka({ jenis: "bahan", item: x })}><Pencil size={15} aria-hidden="true" />Ubah</button>
                  </li>
                );
              })}
            </ul>
          ) : tidakAda}
        </Kotak>
      ) : bagian === "menu" ? (
        !ws.offers.length ? <Kotak label="Menu"><Kosong icon={Coffee} teks={ws.items.length ? "Belum ada menu" : "Tambah bahan dulu, lalu susun menunya"}><button type="button" className="cb-btn cb-btn-ink" onClick={() => (ws.items.length ? buka({ jenis: "menu" }) : (setBagian("bahan"), buka({ jenis: "bahan" })))}><Plus size={16} aria-hidden="true" />{ws.items.length ? "Tambah menu" : "Tambah bahan"}</button></Kosong></Kotak> : daftarMenu.length ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {daftarMenu.map((o, i) => { const h = modal(o, ws); return (
              <Kotak key={o.id} i={i} label={o.name} className="flex flex-col p-5">
                <div className="flex items-start justify-between gap-3"><div><h2 className="text-[17px] font-semibold tracking-[-0.01em]">{o.name}</h2><p className={o.priceIdr ? "cb-muted" : "font-semibold text-[var(--cb-warn)]"}>{o.priceIdr ? `Dijual ${formatRupiah(o.priceIdr)}` : "Harga jual belum diisi"}</p>{o.active === false ? <span className="rk-status is-tunggu mt-1.5 inline-block">Tidak dijual</span> : null}</div><button type="button" className="cb-btn cb-btn-sm" aria-label={`Ubah ${o.name}`} onClick={() => buka({ jenis: "menu", offer: o })}><Pencil size={14} aria-hidden="true" />Ubah</button></div>
                <ul className="mb-4 mt-2 divide-y divide-[var(--cb-line)]">{o.components.map((c) => { const b = ws.items.find((x) => x.id === c.itemId); const kosong = b?.unitCostIdr === null; return <li key={c.itemId} className="flex justify-between gap-3 py-2"><span className={kosong ? "font-semibold text-[var(--cb-warn)]" : ""}>{b?.name ?? "Bahan dihapus"}</span><span className="cb-muted">{c.qty.toLocaleString("id-ID")} {c.unit ?? b?.baseUnit}</span></li>; })}</ul>
                <div className="rk-dalam mt-auto flex items-center justify-between gap-3 p-4">
                  {h.ok ? <><div><p className="cb-muted text-[12.5px]">Modal</p><p className="text-[18px] font-semibold tracking-[-0.02em]">{formatRupiah(h.hppIdr)}</p></div><div className="text-right"><p className="cb-muted text-[12.5px]">Harga paling rendah</p><p className="text-[18px] font-semibold tracking-[-0.02em]">{formatRupiah(minPriceIdr(h.hppIdr, ws.policy.marginThresholdPct))}</p></div></>
                    : <><p className="flex items-center gap-2 font-medium"><CircleAlert size={17} className="flex-none text-[var(--cb-warn)]" aria-hidden="true" />Harga {h.issues[0].name} belum ada</p><button type="button" className="cb-btn cb-btn-ink cb-btn-sm" onClick={() => { const item = ws.items.find((x) => x.id === h.issues[0].itemId); if (item) buka({ jenis: "bahan", item }); }}>Isi harga</button></>}
                </div>
              </Kotak>
            ); })}
          </div>
        ) : <Kotak label="Menu">{tidakAda}</Kotak>
      ) : bagian === "supplier" ? (
        <Kotak key="supplier" label="Supplier" className="px-5 py-2 max-sm:px-4">
          {!ws.quotes.length ? <Kosong icon={Truck} teks="Belum ada supplier">{ws.items.length ? <button type="button" className="cb-btn cb-btn-ink" onClick={() => buka({ jenis: "supplier" })}><Plus size={16} aria-hidden="true" />Tambah supplier</button> : null}</Kosong> : daftarSupplier.length ? (
            <ul className="divide-y divide-[var(--cb-line)]">
              {daftarSupplier.map((q) => { const b = ws.items.find((x) => x.id === q.itemId); return (
                <li key={q.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5">
                  <Bola icon={Truck} warna="mati" />
                  <div className="min-w-[150px] flex-1"><p className="font-semibold">{q.supplierName}{q.isActive ? "" : <span className="rk-status is-tunggu ml-2 inline-block">Tidak dipakai</span>}</p><p className="cb-muted text-[13px]">{b?.name}, dikirim {q.leadTimeDays} hari, minimal {q.moqPacks}</p></div>
                  <p className="text-right font-semibold">{formatRupiah(q.pricePerPackIdr)}<span className="cb-muted block text-[12.5px] font-medium">{q.packLabel}</span></p>
                  <button type="button" className="cb-btn max-sm:ml-auto" aria-label={`Ubah ${q.supplierName}, ${b?.name ?? ""}`} onClick={() => buka({ jenis: "supplier", quoteId: q.id, itemId: q.itemId })}><Pencil size={15} aria-hidden="true" />Ubah</button>
                </li>
              ); })}
            </ul>
          ) : tidakAda}
        </Kotak>
      ) : <Batas ws={ws} toast={toast} />}

      <PanelKanan buka={!!form} onClose={() => tutup()} judulId={ID}>
        {isi?.jenis === "bahan" ? <FormBahan key={isi.kunci} item={isi.item} onClose={tutup} />
          : isi?.jenis === "menu" ? <FormMenu key={isi.kunci} offer={isi.offer} ws={ws} onClose={tutup} />
          : isi?.jenis === "supplier" ? <FormSupplier key={isi.kunci} itemId="" quoteId={isi.quoteId} ws={ws} judulId={ID} onClose={() => tutup()} onPanel={() => tutup()} /> : null}
      </PanelKanan>
    </div>
  );
}

function Kaki({ galat, sibuk }: { galat: string; sibuk: boolean }) {
  return <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5">{galat ? <p role="alert" className="mb-3 font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}<button type="submit" className="cb-btn cb-btn-ink h-12! w-full" disabled={sibuk}><Save size={16} aria-hidden="true" />{sibuk ? "Menyimpan" : "Simpan"}</button></footer>;
}

function FormBahan({ item, onClose }: { item?: Bahan; onClose: (pesan?: string) => void }) {
  const [unit, setUnit] = useState<BaseUnit>(item?.baseUnit ?? "ml");
  const { nama: satuan, kali } = BESAR[unit];
  const [nama, setNama] = useState(item?.name ?? "");
  const [stok, setStok] = useState(item?.stock == null ? "" : keTeks(item.stock / kali));
  const [harga, setHarga] = useState(item?.unitCostIdr == null ? "" : String(Math.round(item.unitCostIdr * kali)));
  const [kemasan, setKemasan] = useState(item?.kind === "PACKAGING");
  const [jual, setJual] = useState(item?.kind === "SKU_PRODUCT");
  const [basi, setBasi] = useState(item?.isPerishable ?? false);
  const [alasan, setAlasan] = useState("");
  const stokBaru = stok === "" ? null : Math.round(keAngka(stok) * kali), berubah = !!item && stokBaru !== item.stock;
  const { sibuk, galat, setGalat, kirim } = useKirim("Bahan gagal disimpan.");
  const simpan = async (e: FormEvent) => {
    e.preventDefault();
    if (nama.trim().length < 2) return setGalat("Isi nama bahannya.");
    const stock = stokBaru;
    const unitCostIdr = harga === "" ? null : Number(harga) / kali;
    if (stock !== null && !Number.isFinite(stock)) return setGalat("Periksa lagi angka stoknya.");
    if (berubah && stock === null) return setGalat("Isi angka stoknya. Tulis 0 kalau habis.");
    if (berubah && alasan.trim().length < 3) return setGalat("Tulis alasan stoknya diubah.");
    if (await kirim(() => (item ? pintu.ubahBahan(item, { name: nama.trim(), unitCostIdr, isPerishable: basi }, berubah ? { jadi: stock!, alasan } : undefined)
      : pintu.tambahBahan({ name: nama, kind: jual ? "SKU_PRODUCT" : kemasan ? "PACKAGING" : "RAW_MATERIAL", baseUnit: unit, unitCostIdr, stock, isPerishable: basi })))) onClose(`${nama.trim()} tersimpan`);
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex min-h-0 flex-1 flex-col">
      <KepalaPanel id={ID} judul={item ? item.name : "Tambah bahan"} onClose={() => onClose()} />
      <div className="cb-scroll grid flex-1 grid-cols-2 content-start gap-4 overflow-y-auto px-6 pb-6 max-sm:px-5">
        <Isian lebar label="Nama bahan"><input className="cb-input h-12!" value={nama} maxLength={60} autoComplete="off" onChange={(e) => setNama(e.target.value)} /></Isian>
        {!item ? <fieldset className="col-span-2"><legend className="mb-1.5 text-[13px] font-medium">Dihitung dalam</legend><div className="flex gap-2">{(["ml", "g", "pcs"] as BaseUnit[]).map((u) => <label key={u} className="rk-opsi"><input type="radio" name="unit" checked={unit === u} onChange={() => setUnit(u)} />{kapitalSatuan(u)}</label>)}</div></fieldset> : null}
        <Isian label={`Stok sekarang (${satuan})`}><input className="cb-input h-12!" inputMode="decimal" value={stok} maxLength={9} onChange={(e) => setStok(desimal(e.target.value))} /></Isian>
        {berubah ? <Isian lebar label="Alasan stok diubah"><input className="cb-input h-12!" value={alasan} maxLength={150} placeholder="Selisih hitung fisik" onChange={(e) => setAlasan(e.target.value)} /></Isian> : null}
        <Isian label={`Harga beli per ${satuan} (Rp)`}><input className="cb-input h-12!" inputMode="numeric" value={ribuan(harga)} maxLength={12} onChange={(e) => setHarga(angka(e.target.value))} /></Isian>
        <div className="col-span-2 flex flex-wrap gap-2">{!item ? <label className="rk-opsi"><input type="checkbox" checked={kemasan} onChange={(e) => { setKemasan(e.target.checked); setJual(false); }} />Ini kemasan</label> : null}{!item ? <label className="rk-opsi"><input type="checkbox" checked={jual} onChange={(e) => { setJual(e.target.checked); setKemasan(false); }} />Barang jadi</label> : null}<label className="rk-opsi"><input type="checkbox" checked={basi} onChange={(e) => setBasi(e.target.checked)} />Mudah basi</label></div>
      </div>
      <Kaki galat={galat} sibuk={sibuk} />
    </form>
  );
}
const kapitalSatuan = (u: BaseUnit) => (u === "ml" ? "Liter" : u === "g" ? "Kilogram" : "Buah");

function FormMenu({ offer, ws, onClose }: { offer?: Menu; ws: Workspace; onClose: (pesan?: string) => void }) {
  const [nama, setNama] = useState(offer?.name ?? "");
  const [resep, setResep] = useState<{ itemId: string; qty: string }[]>(offer ? offer.components.map((c) => { const b = ws.items.find((x) => x.id === c.itemId); const q = b ? normalizeQty(c.qty, c.unit ?? b.baseUnit, b.baseUnit) : null; return { itemId: c.itemId, qty: keTeks(q?.ok ? q.qty : c.qty) }; }) : [{ itemId: ws.items[0]?.id ?? "", qty: "" }]);
  const [harga, setHarga] = useState(String(offer?.priceIdr ?? ""));
  const [aktif, setAktif] = useState(offer?.active !== false);
  const [paket, setPaket] = useState(offer?.isBundle ?? false);
  const { sibuk, galat, setGalat, kirim } = useKirim("Menu gagal disimpan.");
  const isi = resep.filter((r) => r.itemId && keAngka(r.qty) > 0).map((r) => ({ itemId: r.itemId, qty: keAngka(r.qty) }));
  const h = isi.length ? calculateOfferHpp({ id: "x", name: nama, isBundle: false, components: isi }, ws.items) : null;
  const sisa = ws.items.filter((x) => !resep.some((r) => r.itemId === x.id));
  const atur = (i: number, p: Partial<{ itemId: string; qty: string }>) => setResep((l) => l.map((r, n) => (n === i ? { ...r, ...p } : r)));
  const simpan = async (e: FormEvent) => {
    e.preventDefault();
    if (nama.trim().length < 3) return setGalat("Isi nama menunya, minimal 3 huruf.");
    if (isi.length !== resep.length) return setGalat("Isi takaran semua bahannya.");
    const data = { name: nama.trim(), isBundle: paket, components: isi, priceIdr: Number(harga) || null, active: aktif };
    if (await kirim(() => pintu.simpanMenu(offer, data))) onClose(`${nama.trim()} tersimpan`);
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex min-h-0 flex-1 flex-col">
      <KepalaPanel id={ID} judul={offer ? "Ubah menu" : "Tambah menu"} onClose={() => onClose()} />
      <div className="cb-scroll flex-1 space-y-6 overflow-y-auto px-6 pb-6 max-sm:px-5">
        <Isian label="Nama menu"><input className="cb-input h-12!" value={nama} maxLength={60} autoComplete="off" onChange={(e) => setNama(e.target.value)} /></Isian>
        <Isian label="Harga jual di kasir (Rp)"><input className="cb-input h-12!" inputMode="numeric" value={ribuan(harga)} maxLength={11} onChange={(e) => setHarga(angka(e.target.value))} /></Isian>
        <div className="flex flex-wrap gap-2"><label className="rk-opsi"><input type="checkbox" checked={paket} onChange={(e) => setPaket(e.target.checked)} />Ini paket</label>{offer ? <label className="rk-opsi"><input type="checkbox" checked={aktif} onChange={(e) => setAktif(e.target.checked)} />Masih dijual</label> : null}</div>
        <fieldset><legend className="mb-3 font-semibold">Bahan untuk satu porsi</legend>
          <ul className="grid gap-2">
            {resep.map((r, i) => { const b = ws.items.find((x) => x.id === r.itemId); return (
              <li key={i} className="flex items-center gap-2">
                <select aria-label={`Bahan ${i + 1}`} className="cb-input h-12! min-w-0 flex-1" value={r.itemId} onChange={(e) => atur(i, { itemId: e.target.value })}>{ws.items.filter((x) => x.id === r.itemId || sisa.includes(x)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
                <span className="relative w-[104px] flex-none"><input aria-label={`Takaran ${b?.name ?? ""}`} className="cb-input h-12! pr-11!" inputMode="decimal" value={r.qty} maxLength={7} onChange={(e) => atur(i, { qty: desimal(e.target.value) })} /><span className="cb-muted pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-[12.5px]">{b?.baseUnit}</span></span>
                <button type="button" aria-label={`Hapus ${b?.name ?? "bahan"}`} className="grid h-11 w-11 flex-none place-items-center rounded-full hover:bg-[var(--cb-well)] disabled:opacity-30" disabled={resep.length === 1} onClick={() => setResep((l) => l.filter((_, n) => n !== i))}><Trash2 size={17} aria-hidden="true" /></button>
              </li>
            ); })}
          </ul>
          {sisa.length ? <button type="button" className="cb-btn mt-3" onClick={() => setResep((l) => [...l, { itemId: sisa[0].id, qty: "" }])}><Plus size={16} aria-hidden="true" />Tambah bahan</button> : null}
        </fieldset>
        {h ? <div className="cb-well flex flex-wrap justify-between gap-4 rounded-[20px] p-5" aria-live="polite">{h.ok ? <><div><p className="cb-muted text-[13px]">Modal per porsi</p><p className="text-[22px] font-semibold tracking-[-0.02em]">{formatRupiah(h.hppIdr)}</p></div><div className="text-right"><p className="cb-muted text-[13px]">Harga paling rendah</p><p className="text-[22px] font-semibold tracking-[-0.02em]">{formatRupiah(minPriceIdr(h.hppIdr, ws.policy.marginThresholdPct))}</p></div></> : <p>Harga {h.issues.map((x) => x.name).join(", ")} belum diisi</p>}</div> : null}
      </div>
      <Kaki galat={galat} sibuk={sibuk} />
    </form>
  );
}

function Batas({ ws, toast }: { ws: Workspace; toast: (t: string) => void }) {
  const [untung, setUntung] = useState(keTeks(ws.policy.marginThresholdPct));
  const [belanja, setBelanja] = useState(ws.policy.spendingLimitIdr === null ? "" : String(ws.policy.spendingLimitIdr));
  // Versi yang sedang diubah; sesudah tersimpan, formulir memakai versi yang baru.
  const [versi, setVersi] = useState(ws.policy.version);
  const { sibuk, galat, setGalat, kirim } = useKirim("Batas gagal disimpan.");
  const pct = keAngka(untung), limit = belanja === "" ? null : Number(belanja);
  const berubah = pct !== ws.policy.marginThresholdPct || limit !== ws.policy.spendingLimitIdr;
  const contoh = ws.offers.map((o) => ({ o, h: modal(o, ws) })).find((x) => x.h.ok);
  const terdampak = ws.drafts.filter((d) => d.status === "PENDING" || d.status === "BLOCKED").length;
  const simpan = async (e: FormEvent) => {
    e.preventDefault();
    if (untung === "" || !(pct >= 0 && pct < 100)) return setGalat("Untung minimal harus antara 0 dan 99%.");
    if (await kirim(() => pintu.simpanBatas({ marginThresholdPct: pct, spendingLimitIdr: limit, version: versi }))) { setVersi(kedaiKini().policy.version); toast("Batas usaha tersimpan"); }
  };
  return (
    <Kotak key="batas" label="Batas usaha" className="max-w-[720px] p-6 max-sm:p-5">
      <form onSubmit={simpan} noValidate className="grid gap-6">
        <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
          <div><Isian label="Untung minimal (%)"><input className="cb-input h-12!" inputMode="decimal" value={untung} maxLength={5} onChange={(e) => setUntung(desimal(e.target.value))} /></Isian>
            {contoh?.h.ok && pct >= 0 && pct < 100 ? <p className="cb-muted mt-2 text-[13px]">{contoh.o.name} paling murah {formatRupiah(minPriceIdr(contoh.h.hppIdr, pct))}, untung {persen(pct / 100)}</p> : null}</div>
          <div><Isian label="Belanja maksimal per promo (Rp)"><input className="cb-input h-12!" inputMode="numeric" value={ribuan(belanja)} placeholder="Tanpa batas" maxLength={13} onChange={(e) => setBelanja(angka(e.target.value))} /></Isian>
            <p className="cb-muted mt-2 text-[13px]">Belanja di atas ini tertahan sampai kamu ubah.</p></div>
        </div>
        {berubah && terdampak ? <p className="rk-poin"><CircleAlert size={16} aria-hidden="true" />{terdampak} belanja yang menunggu akan perlu dihitung ulang</p> : null}
        {galat ? <p role="alert" className="font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}
        <button type="submit" className="cb-btn cb-btn-ink h-12! justify-self-start max-sm:w-full" disabled={!berubah || sibuk}>{berubah ? <Save size={16} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}{berubah ? "Simpan" : "Tersimpan"}</button>
      </form>
    </Kotak>
  );
}
