"use client";
// Pelengkap data Ringkasan: rentang tanggal, kartu angka, grafik dengan pembanding, komposisi omzet, perkiraan stok, dan pola akhir pekan.

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CalendarRange, ChartColumn, ChartPie, History, Package, TrendingUp, Wallet } from "lucide-react";
import { formatQty, formatRupiah } from "./mesin/umkm-engine";
import type { Workspace } from "./mesin/workspace-model";
import { Isian, Judul, Kosong, Tab, persen, type Tujuan } from "./bagian";
import { PELAKU, STATUS_PROMO, aksiTeks, kapital, untungTeks, waktuTeks } from "./bahasa";
import { daftarLaporan, judulLaporan, pantauan, polaPekan } from "./operasional";
import { PERIODE, tgl, type Periode, type Ringkas } from "./penjualan";
import { STATUS_STOK } from "./stok-view";

const F_HARI = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", weekday: "short" });
const F_LENGKAP = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", weekday: "long", day: "numeric", month: "short" });
const F_TGL = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", day: "numeric", month: "short" });
const singkat = (n: number) => (n >= 1e6 ? `${(n / 1e6).toLocaleString("id-ID", { maximumFractionDigits: 2 })} jt` : n ? `${Math.round(n / 1000)} rb` : "0");
export const rpSingkat = (n: number) => `Rp${singkat(n)}`;
const desimal = (n: number) => n.toLocaleString("id-ID", { maximumFractionDigits: 1 });

/* ── periode ── */
export function PilihPeriode({ ws, value, onChange, now }: { ws: Workspace; value: Periode; onChange: (p: Periode) => void; now: number }) {
  const [buka, setBuka] = useState(false);
  const [galat, setGalat] = useState("");
  const akar = useRef<HTMLDivElement>(null), tombol = useRef<HTMLButtonElement>(null);
  const sendiri = value.includes("/") ? value.split("/") : null;
  const awal = ws.sales?.length ? tgl(ws.sales[0].at) : tgl(now), akhir = tgl(now);
  useEffect(() => {
    if (!buka) return;
    const luar = (e: PointerEvent) => { if (!akar.current?.contains(e.target as Node)) setBuka(false); };
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") { setBuka(false); tombol.current?.focus(); } };
    window.addEventListener("pointerdown", luar); window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("pointerdown", luar); window.removeEventListener("keydown", esc); };
  }, [buka]);
  const terapkan = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget), dari = String(f.get("dari")), sampai = String(f.get("sampai"));
    if (!dari || !sampai) return setGalat("Isi kedua tanggalnya.");
    if (dari > sampai) return setGalat("Tanggal awal harus sebelum tanggal akhir.");
    if (sampai > akhir) return setGalat("Tanggal akhir tidak bisa lewat dari hari ini.");
    if (sampai < awal) return setGalat(`Catatan penjualan baru ada mulai ${F_TGL.format(Date.parse(awal))}.`);
    onChange(`${dari < awal ? awal : dari}/${sampai}`); setBuka(false); setGalat("");
  };
  return (
    <div className="flex flex-wrap gap-2 max-sm:w-full">
      <div className="max-sm:w-full"><Tab label="Periode" value={value} onChange={onChange} items={PERIODE} /></div>
      <div ref={akar} className="relative max-sm:w-full">
        <button ref={tombol} type="button" className={`cb-btn h-[46px]! max-sm:w-full ${sendiri ? "cb-btn-ink" : ""}`} aria-expanded={buka} onClick={() => { setGalat(""); setBuka((x) => !x); }}><CalendarRange size={16} aria-hidden="true" />{sendiri ? sendiri[0] === sendiri[1] ? F_TGL.format(Date.parse(sendiri[0])) : `${F_TGL.format(Date.parse(sendiri[0]))} sampai ${F_TGL.format(Date.parse(sendiri[1]))}` : "Rentang"}</button>
        <AnimatePresence>
          {buka ? (
            <motion.form onSubmit={terapkan} noValidate className="cb-float absolute left-0 top-[calc(100%+8px)] z-40 grid w-[330px] gap-4 rounded-[22px] p-4 max-sm:w-full" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }} transition={{ duration: 0.22 }} onChange={() => setGalat("")}>
              <div className="grid grid-cols-2 gap-3">
                <Isian label="Dari"><input type="date" name="dari" className="cb-input h-12! px-3!" min={awal} max={akhir} defaultValue={sendiri?.[0] ?? tgl(now - 13 * 86_400_000)} /></Isian>
                <Isian label="Sampai"><input type="date" name="sampai" className="cb-input h-12! px-3!" min={awal} max={akhir} defaultValue={sendiri?.[1] ?? akhir} /></Isian>
              </div>
              {galat ? <p role="alert" className="font-semibold text-[var(--cb-down)]">{galat}</p> : null}
              <button type="submit" className="cb-btn cb-btn-ink h-11!">Terapkan</button>
            </motion.form>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}

/* ── kartu angka ── */
export const selesai = (u: Ringkas) => u.titik.filter((t) => !t.nanti && !t.berjalan);
/** Garis tren tanpa sumbu; angkanya ada di kartu dan di grafik utama. */
export function Tren({ nilai, className = "" }: { nilai: (number | null)[]; className?: string }) {
  const isi = nilai.flatMap((n, i) => (n === null ? [] : [{ n, i }]));
  if (isi.length < 2) return <div className={`h-9 ${className}`} />;
  const min = Math.min(...isi.map((x) => x.n)), beda = Math.max(...isi.map((x) => x.n)) - min || 1;
  const titik = isi.map((x) => [((x.i - isi[0].i) / (isi.at(-1)!.i - isi[0].i)) * 100, 30 - ((x.n - min) / beda) * 26] as const);
  const [ax, ay] = titik.at(-1)!;
  return (
    <div className={`relative mr-1.5 h-9 ${className}`} aria-hidden="true">
      <svg viewBox="0 0 100 34" preserveAspectRatio="none" className="h-full w-full overflow-visible"><path d={`M${titik.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" /></svg>
      <i className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current" style={{ left: `${ax}%`, top: `${(ay / 34) * 100}%` }} />
    </div>
  );
}

type KartuAngka = { judul: string; nilai: string; beda: number | null; satuan?: "poin"; lalu?: string; catatan?: string; tren: (number | null)[] };
export function kartuAngka(u: Ringkas): KartuAngka[] {
  const terisi = selesai(u), l = u.lalu;
  const rata = u.transaksi ? u.omzet / u.transaksi : 0, rataLalu = l?.transaksi ? l.omzet / l.transaksi : 0;
  const banding = (a: number, b?: number) => (b ? a / b - 1 : null);
  return [
    { judul: "Untung", nilai: u.omzet ? persen(u.margin, 1) : "0%", satuan: "poin", beda: l?.omzet && u.omzet ? (u.margin - (l.omzet - l.modal) / l.omzet) * 100 : null, lalu: l?.omzet ? persen((l.omzet - l.modal) / l.omzet, 1) : undefined, catatan: `Modal ${rpSingkat(u.modal)}`, tren: terisi.map((t) => (t.omzet ? 1 - t.modal / t.omzet : null)) },
    { judul: "Porsi terjual", nilai: u.porsi.toLocaleString("id-ID"), beda: banding(u.porsi, l?.porsi), lalu: l?.porsi.toLocaleString("id-ID"), tren: terisi.map((t) => t.porsi) },
    { judul: "Transaksi", nilai: u.transaksi.toLocaleString("id-ID"), beda: banding(u.transaksi, l?.transaksi), lalu: l?.transaksi.toLocaleString("id-ID"), tren: terisi.map((t) => t.transaksi) },
    { judul: "Rata-rata belanja", nilai: formatRupiah(Math.round(rata)), beda: banding(rata, rataLalu), lalu: rataLalu ? formatRupiah(Math.round(rataLalu)) : undefined, catatan: "Per transaksi", tren: terisi.map((t) => (t.transaksi ? t.omzet / t.transaksi : null)) },
  ];
}
export function IsiKartu({ k }: { k: KartuAngka }) {
  const sama = k.beda !== null && Math.abs(k.beda) < (k.satuan ? 0.05 : 0.0005);
  return (
    <div className="flex h-full flex-col p-5 max-sm:p-4">
      <div className="flex items-baseline justify-between gap-2"><h2 className="text-[15px] font-semibold">{k.judul}</h2>{k.catatan ? <span className="cb-muted truncate text-[12.5px] max-sm:hidden">{k.catatan}</span> : null}</div>
      <p className="mt-2 whitespace-nowrap text-[clamp(19px,2.2cqw,27px)] font-semibold tracking-[-0.03em] max-sm:text-[21px]">{k.nilai}</p>
      <p className="mt-2 flex min-h-[25px] flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">{k.beda !== null ? <><span className={`rk-status px-2.5! py-[3px]! ${sama ? "is-tunggu" : k.beda > 0 ? "" : "is-stop"}`}>{sama ? "Sama" : `${k.beda > 0 ? "Naik" : "Turun"} ${k.satuan ? `${desimal(Math.abs(k.beda))} poin` : persen(k.beda, 1)}`}</span><span className="cb-muted">dari {k.lalu}</span></> : null}</p>
      <Tren nilai={k.tren} className="mt-auto pt-0 text-[var(--cb-text)] opacity-80" />
    </div>
  );
}

/* ── grafik ── */
export function Grafik({ u }: { u: Ringkas }) {
  const s = u.titik;
  const [pilih, setPilih] = useState(() => Math.max(0, s.findLastIndex((x) => x.omzet > 0)));
  const puncak = Math.max(1, ...s.flatMap((x) => [x.omzet, x.lalu ?? 0]));
  const langkah = [1e4, 2e4, 25e3, 5e4, 1e5, 2e5, 25e4, 5e5, 1e6].find((x) => x * 4 >= puncak) ?? Math.ceil(puncak / 4e6) * 1e6;
  const p = s[pilih], ada = s.some((x) => x.lalu !== null);
  const nama = (at: string) => (u.perJam ? `Jam ${at.slice(11)}.00` : F_LENGKAP.format(Date.parse(at)));
  const lompat = Math.ceil(s.length / 8);
  const tinggi = (n: number) => `calc((100% - 24px) * ${n / (langkah * 4)})`;
  const tombol = (e: KeyboardEvent) => { const n = pilih + (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0); if (n === pilih || !s[n]) return; e.preventDefault(); setPilih(n); };
  return (
    <>
      <header className="mb-4 flex min-h-[46px] flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div><Judul icon={ChartColumn}>{u.perJam ? "Omzet per jam" : "Omzet per hari"}</Judul>{ada ? <p className="cb-muted mt-1.5 flex gap-4 text-[12.5px]"><span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-[3px] bg-[var(--cb-text)]" />Periode ini</span><span className="flex items-center gap-1.5"><i className="w-3.5 border-t-2 border-dashed border-[var(--cb-muted)]" />Sebelumnya</span></p> : null}</div>
        <p className="text-right"><b className="text-[17px] font-semibold">{formatRupiah(p.omzet)}</b><span className="cb-muted block text-[12.5px]">{nama(p.at)}</span></p>
      </header>
      <div className="relative min-h-[190px] flex-1" tabIndex={0} role="group" aria-label="Grafik omzet. Panah kiri dan kanan untuk berpindah." onKeyDown={tombol}>
        <div className="absolute inset-x-0 bottom-6 top-2 flex flex-col justify-between" aria-hidden="true">{[4, 3, 2, 1, 0].map((n) => <div key={n} className="relative h-0 border-t border-[var(--cb-line)]"><span className="cb-faint absolute -top-[9px] left-0 bg-[var(--cb-float)] pr-1.5 text-[11px]">{singkat(langkah * n)}</span></div>)}</div>
        <div className="absolute bottom-0 left-[46px] right-0 top-2 flex">
          {s.map((x, i) => (
            <button key={x.at} type="button" tabIndex={-1} aria-label={`${nama(x.at)}: ${formatRupiah(x.omzet)}`} className="relative flex h-full min-w-0 flex-1 flex-col justify-end px-[clamp(1px,.35cqw,6px)]" onPointerEnter={() => setPilih(i)} onClick={() => setPilih(i)}>
              <motion.span className={`mx-auto block w-full max-w-9 rounded-t-[5px] ${i === pilih ? "bg-[var(--cb-text)]" : "cb-hatch"}`} initial={{ height: 0 }} animate={{ height: tinggi(x.omzet) }} transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1], delay: Math.min(0.3, i * 0.015) }} />
              {x.lalu ? <i className="absolute inset-x-0 mx-auto max-w-11 border-t-2 border-dashed border-[var(--cb-muted)]" style={{ bottom: `calc(24px + ${tinggi(x.lalu)})` }} aria-hidden="true" /> : null}
              <span className={`flex h-6 justify-center whitespace-nowrap pt-1.5 text-[11px] ${i === pilih ? "font-bold" : "cb-faint"}`}>{i % lompat ? "" : u.perJam ? x.at.slice(11) : s.length <= 7 ? F_HARI.format(Date.parse(x.at)) : Number(x.at.slice(8))}</span>
            </button>
          ))}
        </div>
      </div>
      <table className="sr-only"><caption>Omzet per titik</caption><tbody>{s.filter((x) => !x.nanti).map((x) => <tr key={x.at}><th>{nama(x.at)}</th><td>{formatRupiah(x.omzet)}</td></tr>)}</tbody></table>
      <dl className="mt-4 grid grid-cols-4 gap-3 border-t border-[var(--cb-line)] pt-3 max-sm:grid-cols-2" aria-live="polite">{[["Sebelumnya", p.lalu === null ? "Belum ada" : formatRupiah(p.lalu)], ["Modal bahan", formatRupiah(p.modal)], ["Laba kotor", formatRupiah(p.omzet - p.modal)], ["Porsi", p.porsi.toLocaleString("id-ID")]].map(([k, v]) => <div key={k} className="min-w-0"><dt className="cb-muted text-[12.5px]">{k}</dt><dd className="truncate font-semibold">{v}</dd></div>)}</dl>
    </>
  );
}

/* ── komposisi omzet ── */
const JARI = 40, KELILING = 2 * Math.PI * JARI, CELAH = 2.4;
const TEBAL = 15;
/** Satu potongan donat bersudut membulat: bentuknya dikecilkan sebesar sudut, lalu garis tepi berujung bulat mengembalikan ukurannya. */
function potongan(mulai: number, bagian: number) {
  const a = mulai * 2 * Math.PI, b = a + bagian * 2 * Math.PI, sudut = Math.max(0.3, Math.min(3.5, (bagian * KELILING - CELAH) / 2.6));
  const luar = JARI + TEBAL / 2 - sudut, dalam = JARI - TEBAL / 2 + sudut;
  const sisi = (r: number) => { const geser = Math.min((CELAH / 2 + sudut) / r, (b - a) / 2); return [a + geser, b - geser]; };
  const titik = (r: number, t: number) => `${(50 + r * Math.cos(t)).toFixed(2)} ${(50 + r * Math.sin(t)).toFixed(2)}`;
  const [la, lb] = sisi(luar), [da, db] = sisi(dalam);
  return { d: `M${titik(luar, la)}A${luar} ${luar} 0 ${lb - la > Math.PI ? 1 : 0} 1 ${titik(luar, lb)}L${titik(dalam, db)}A${dalam} ${dalam} 0 ${db - da > Math.PI ? 1 : 0} 0 ${titik(dalam, da)}Z`, strokeWidth: sudut * 2 };
}
export function Komposisi({ u }: { u: Ringkas }) {
  const [pilih, setPilih] = useState<number | null>(null);
  const urut = [...u.menu].sort((a, b) => b.omzet - a.omzet), lain = urut.slice(4);
  const isi = [...urut.slice(0, 4).map((m) => ({ nama: m.nama, omzet: m.omzet })), ...(lain.length ? [{ nama: lain.length === 1 ? lain[0].nama : `${lain.length} menu lain`, omzet: lain.reduce((s, m) => s + m.omzet, 0) }] : [])];
  const warna = (i: number) => (i === 4 ? "var(--rk-lain)" : `var(--rk-seri-${i + 1})`);
  const busur = isi.map((x, i) => ({ ...x, i, bagian: x.omzet / u.omzet, mulai: isi.slice(0, i).reduce((s, y) => s + y.omzet, 0) / u.omzet }));
  const p = pilih === null ? null : busur[pilih];
  return (
    <>
      <Judul icon={ChartPie}>Komposisi omzet</Judul>
      {isi.length ? (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-x-5 gap-y-5">
          <div className="relative h-[168px] w-[168px] flex-none">
            <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" aria-hidden="true">{busur.map((b) => {
              const gaya = { className: "origin-center transition-[scale,opacity] duration-200", style: { scale: pilih === b.i ? 1.04 : 1 }, opacity: pilih === null || pilih === b.i ? 1 : 0.35, onPointerEnter: () => setPilih(b.i), onPointerLeave: () => setPilih(null) };
              return isi.length === 1 ? <circle key={b.nama} cx="50" cy="50" r={JARI} fill="none" stroke={warna(b.i)} strokeWidth={TEBAL} {...gaya} /> : <path key={b.nama} {...potongan(b.mulai, b.bagian)} fill={warna(b.i)} stroke={warna(b.i)} strokeLinejoin="round" {...gaya} />;
            })}</svg>
            <p className="pointer-events-none absolute inset-0 grid place-content-center text-center"><b className="text-[17px] font-semibold tracking-[-0.02em]">{rpSingkat(p?.omzet ?? u.omzet)}</b><span className="cb-muted text-[12px]">{p ? persen(p.bagian) : "omzet"}</span></p>
          </div>
          <ul className="grid min-w-[200px] flex-1 grid-cols-[minmax(0,1fr)] gap-0.5">{busur.map((b) => <li key={b.nama} className={`flex items-center gap-2.5 rounded-[10px] px-2 py-1.5 transition-colors ${pilih === b.i ? "bg-[var(--cb-well)]" : ""}`} onPointerEnter={() => setPilih(b.i)} onPointerLeave={() => setPilih(null)}><i className="h-2.5 w-2.5 flex-none rounded-full" style={{ background: warna(b.i) }} aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{b.nama}</span><span className="cb-muted text-[12.5px] @max-[440px]:hidden">{rpSingkat(b.omzet)}</span><b className="w-9 text-right font-semibold">{persen(b.bagian)}</b></li>)}</ul>
        </div>
      ) : <Kosong icon={ChartPie} teks="Belum ada penjualan di periode ini" />}
    </>
  );
}

/* ── stok ── */
export function StokHabis({ ws, now }: { ws: Workspace; now: number }) {
  // Kekurangan untuk promo yang masih berjalan digabung dengan perkiraan dari pemakaian harian.
  const butuh = new Map<string, number>();
  ws.plans.filter((p) => p.stock && !p.prakiraan && ["AWAITING_APPROVAL", "BLOCKED", "READY", "EXECUTED"].includes(p.status) && !ws.evaluations.some((e) => e.planId === p.id)).forEach((p) => p.stock!.lines.forEach((l) => butuh.set(l.itemId, (butuh.get(l.itemId) ?? 0) + l.need)));
  const dibeli = new Set(ws.drafts.filter((d) => ws.purchaseOrders.some((po) => po.draftId === d.id && !po.receivedAt)).flatMap((d) => d.items.map((i) => i.itemId)));
  const baris = pantauan(ws, now).map((s) => ({ ...s, kurang: Math.max(0, (butuh.get(s.itemId) ?? 0) - (s.stok ?? 0)) })).sort((a, b) => Number(b.kurang > 0) - Number(a.kurang > 0)).slice(0, 8);
  return (
    <>
      <Judul icon={Package}>Perkiraan stok habis</Judul>
      {baris.length ? (
        <ul className="mt-4 grid gap-x-8 gap-y-5 @[560px]:grid-cols-2 @[960px]:grid-cols-4">{baris.map((s) => {
          const [teks, nada] = dibeli.has(s.itemId) ? ["Menunggu barang", "tunggu"] : s.kurang ? [`Kurang ${formatQty(s.kurang, s.unit)}`, s.stok ? "awas" : "stop"] : STATUS_STOK[s.status];
          const penuh = s.stok === null || s.stok <= 0 ? 0 : s.hariLagi === null ? 1 : Math.min(1, s.hariLagi / 14);
          return (
            <li key={s.itemId}>
              <p className="flex min-h-[26px] items-center justify-between gap-3"><span className="min-w-0 truncate font-semibold">{s.nama}</span>{nada ? <span className={`rk-status is-${nada}`}>{teks}</span> : <span className="flex-none font-semibold">{s.hariLagi === null ? "Belum terpakai" : `Sekitar ${Math.floor(s.hariLagi)} hari`}</span>}</p>
              <div className="rk-lintasan my-1.5"><motion.i className={s.status === "MENIPIS" ? "bg-[var(--cb-warn)]!" : ""} initial={{ width: 0 }} animate={{ width: `${penuh * 100}%` }} transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }} /></div>
              <p className="cb-faint text-[12.5px]">{s.stok === null ? "Belum dihitung" : `Sisa ${formatQty(s.stok, s.unit)}`}, {s.kurang ? `promo perlu ${formatQty(butuh.get(s.itemId)!, s.unit)}` : s.kirim === null ? "belum ada supplier" : `kirim ${s.kirim} hari`}</p>
            </li>
          );
        })}</ul>
      ) : <Kosong icon={Package} teks="Belum ada bahan" />}
    </>
  );
}

/* ── pola akhir pekan ── */
export function Pola({ ws, now }: { ws: Workspace; now: number }) {
  const p = polaPekan(ws, now);
  if (!p) return <><Judul icon={TrendingUp}>Akhir pekan dan hari kerja</Judul><Kosong icon={TrendingUp} teks="Muncul setelah 28 hari penjualan" /></>;
  const beda = p.pekan / p.kerja - 1, maks = Math.max(p.pekan, p.kerja);
  return (
    <>
      <Judul icon={TrendingUp}>Akhir pekan dan hari kerja</Judul>
      <p className="my-5 text-[20px] font-medium leading-[1.35] tracking-[-0.02em]">{Math.abs(beda) < 0.01 ? "Akhir pekan dan hari kerja sama ramainya." : `Akhir pekan ${persen(beda)} lebih ${beda > 0 ? "ramai" : "sepi"} dari hari kerja.`}</p>
      <ul className="grid gap-4">{([["Akhir pekan", p.pekan, p.hariPekan], ["Hari kerja", p.kerja, p.hariKerja]] as const).map(([k, n, h]) => <li key={k}><p className="flex items-baseline justify-between gap-3"><span className="font-semibold">{k} <span className="cb-faint text-[12.5px] font-normal">{h} hari</span></span><span className="flex-none font-semibold">{desimal(n)} porsi per hari</span></p><div className="rk-lintasan mt-1.5"><motion.i initial={{ width: 0 }} animate={{ width: `${(n / maks) * 100}%` }} transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }} /></div></li>)}</ul>
    </>
  );
}

export function MenuUntung({ u }: { u: Ringkas }) {
  const menu = u.menu.slice(0, 6), maks = Math.max(1, ...menu.map((m) => m.laba));
  return (
    <>
      <Judul icon={TrendingUp}>Menu paling untung</Judul>
      {menu.length ? <ul className="mt-3 grid gap-4">{menu.map((m) => (
        <li key={m.nama}>
          <p className="flex items-baseline justify-between gap-3"><span className="min-w-0 font-semibold">{m.nama}</span><span className="flex-none font-semibold">{formatRupiah(m.laba)}</span></p>
          <div className="rk-lintasan my-1.5"><motion.i initial={{ width: 0 }} animate={{ width: `${Math.max(0, m.laba / maks) * 100}%` }} transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }} /></div>
          <p className="cb-faint flex justify-between gap-3 text-[12.5px]"><span>{m.cup.toLocaleString("id-ID")} porsi, omzet {formatRupiah(m.omzet)}</span><span className="flex-none">Untung {untungTeks(m.margin * 100)}</span></p>
        </li>
      ))}</ul> : <Kosong icon={TrendingUp} teks="Belum ada penjualan di periode ini" />}
    </>
  );
}

/* ── promo, belanja, kegiatan ── */
export function PromoBelanja({ ws, now, onGo }: { ws: Workspace; now: number; onGo: (v: Tujuan) => void }) {
  const tunggu = ws.drafts.filter((d) => d.status === "PENDING").reduce((s, d) => s + d.totalIdr, 0), batas = ws.policy.spendingLimitIdr;
  const rencana = ws.plans.findLast((p) => !p.automationId && p.status !== "SUPERSEDED"), hasil = ws.evaluations.at(-1), laporan = daftarLaporan(ws, now)[0];
  const baris: { judul: string; isi: string; nilai: string; ke: Tujuan }[] = [
    { judul: "Rencana terakhir", isi: rencana ? `${rencana.targetQty} ${rencana.offerName}` : "Belum ada", nilai: rencana ? STATUS_PROMO[rencana.status].teks : "", ke: "promo" },
    { judul: "Hasil promo terakhir", isi: hasil ? `${hasil.offerName}, ${hasil.actualUnitsSold} dari ${hasil.targetQty} terjual` : "Belum dicatat", nilai: hasil ? `Laba ${formatRupiah(hasil.actualGrossProfitIdr)}` : "", ke: "promo" },
    { judul: "Laporan terakhir", isi: laporan ? judulLaporan(laporan) : "Belum ada", nilai: laporan ? `Omzet ${formatRupiah(laporan.omzet)}` : "", ke: "laporan" },
  ];
  return (
    <>
      <Judul icon={Wallet}>Promo dan belanja</Judul>
      <div className="mt-4"><p className="flex items-baseline justify-between gap-3"><span className="font-semibold">Batas belanja</span><span className="font-semibold">{batas === null ? "Tanpa batas" : formatRupiah(batas)}</span></p>{batas !== null ? <div className="rk-lintasan my-1.5"><motion.i className={tunggu > batas ? "bg-[var(--cb-down)]!" : ""} initial={{ width: 0 }} animate={{ width: `${Math.min(100, (tunggu / batas) * 100)}%` }} transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }} /></div> : null}<p className="cb-faint text-[12.5px]">{tunggu ? `${formatRupiah(tunggu)} menunggu keputusan` : "Tidak ada belanja yang menunggu"}</p></div>
      <ul className="mt-2 divide-y divide-[var(--cb-line)]">{baris.map((b) => <li key={b.judul}><button type="button" className="flex w-full items-center justify-between gap-4 rounded-[10px] py-3 text-left" onClick={() => onGo(b.ke)}><span className="min-w-0"><span className="cb-muted block text-[12.5px]">{b.judul}</span><b className="block truncate font-semibold">{b.isi}</b></span><span className="flex-none text-right font-semibold">{b.nilai}</span></button></li>)}</ul>
    </>
  );
}

export function Kegiatan({ ws, now, onGo }: { ws: Workspace; now: number; onGo: (v: Tujuan) => void }) {
  const baru = [...ws.audit].sort((a, b) => b.at - a.at).slice(0, 5);
  return (
    <>
      <Judul icon={History} extra={baru.length ? <button type="button" className="cb-btn cb-btn-sm ml-auto" onClick={() => onGo("audit")}>Lihat semua</button> : null}>Kegiatan terbaru</Judul>
      {baru.length ? <ul className="mt-2 divide-y divide-[var(--cb-line)]">{baru.map((e) => <li key={e.id} className="flex items-baseline justify-between gap-4 py-3"><span className="min-w-0"><b className="block font-semibold">{aksiTeks(e)}</b><span className="cb-muted text-[12.5px]">{PELAKU[e.actor]}</span></span><span className="cb-muted flex-none text-[12.5px]">{kapital(waktuTeks(e.at, now))}</span></li>)}</ul> : <Kosong icon={History} teks="Belum ada kegiatan" />}
    </>
  );
}
