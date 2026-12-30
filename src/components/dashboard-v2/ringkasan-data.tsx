"use client";
// Pelengkap data Ringkasan: rentang tanggal, kartu angka, grafik dengan pembanding, komposisi omzet, perkiraan stok, dan pola akhir pekan.

import { useEffect, useRef, useState, type FormEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CalendarRange, ChartColumn, ChartPie, History, Package, TrendingUp, Wallet } from "lucide-react";
import { formatQty, formatRupiah } from "@/lib/umkm-engine";
import type { AngkaTitik, Pola as DataPola, Ringkas, StokBahan, Workspace } from "./kedai";
import { Isian, Judul, Kosong, Tab, persen, type Tujuan } from "./bagian";
import { PELAKU, STATUS_PROMO, aksiTeks, kapital, untungTeks, waktuTeks } from "./bahasa";
import { Batang, Petunjuk, TandaArah, Tren, arah, namaTitik, useSorot, type Arah, type TitikGaris } from "./grafik";
import { judulLaporan } from "./operasional";
import { HARI, PERIODE, tgl, type Periode } from "./penjualan";
import { STATUS_STOK } from "./stok-view";

const F_HARI = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", weekday: "short" });
const F_TGL = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", day: "numeric", month: "short" });
const singkat = (n: number) => (n >= 1e6 ? `${(n / 1e6).toLocaleString("id-ID", { maximumFractionDigits: 2 })} jt` : n ? `${Math.round(n / 1000)} rb` : "0");
export const rpSingkat = (n: number) => `Rp${singkat(n)}`;
const desimal = (n: number) => n.toLocaleString("id-ID", { maximumFractionDigits: 1 });

/* ── periode ── */
export function PilihPeriode({ value, onChange, now }: { value: Periode; onChange: (p: Periode) => void; now: number }) {
  const [buka, setBuka] = useState(false);
  const [galat, setGalat] = useState("");
  const akar = useRef<HTMLDivElement>(null), tombol = useRef<HTMLButtonElement>(null);
  const sendiri = value.includes("/") ? value.split("/") : null;
  // Server membaca paling banyak 366 hari sekali jalan.
  const awal = tgl(now - 365 * HARI), akhir = tgl(now);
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
    if (dari < awal) return setGalat("Paling jauh satu tahun ke belakang.");
    onChange(`${dari}/${sampai}`); setBuka(false); setGalat("");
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
                <Isian label="Dari"><input type="date" name="dari" className="cb-input h-12! px-3!" min={awal} max={akhir} defaultValue={sendiri?.[0] ?? tgl(now - 13 * HARI)} /></Isian>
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
export const selesai = (u: Ringkas) => u.titik.filter((t) => !t.kosong && !t.berjalan);
/** Deret satu ukuran untuk garis tren. Titik yang tidak punya nilai (misalnya untung tanpa omzet) dilewati. */
export const deret = (u: Ringkas, hitung: (t: AngkaTitik) => number | null): TitikGaris[] => selesai(u).flatMap((t) => { const n = hitung(t); return n === null ? [] : [{ at: t.at, n, lalu: t.lalu && hitung(t.lalu) }]; });

type KartuAngka = { judul: string; nilai: string; beda: number | null; satuan?: "poin"; lalu?: string; catatan?: string; tren: TitikGaris[]; format: (n: number) => string };
const bulat = (n: number) => Math.round(n).toLocaleString("id-ID");
export function kartuAngka(u: Ringkas): KartuAngka[] {
  const l = u.lalu;
  const rata = u.transaksi ? u.omzet / u.transaksi : 0, rataLalu = l?.transaksi ? l.omzet / l.transaksi : 0;
  const banding = (a: number, b?: number) => (b ? a / b - 1 : null);
  return [
    { judul: "Untung", nilai: u.omzet ? persen(u.margin, 1) : "0%", satuan: "poin", beda: l?.omzet && u.omzet ? (u.margin - (l.omzet - l.modal) / l.omzet) * 100 : null, lalu: l?.omzet ? persen((l.omzet - l.modal) / l.omzet, 1) : undefined, catatan: `Modal ${rpSingkat(u.modal)}`, tren: deret(u, (t) => (t.omzet ? 1 - t.modal / t.omzet : null)), format: (n) => `${n < 0 ? "−" : ""}${persen(n, 1)}` },
    { judul: "Porsi terjual", nilai: bulat(u.porsi), beda: banding(u.porsi, l?.porsi), lalu: l ? bulat(l.porsi) : undefined, tren: deret(u, (t) => t.porsi), format: bulat },
    { judul: "Transaksi", nilai: bulat(u.transaksi), beda: banding(u.transaksi, l?.transaksi), lalu: l ? bulat(l.transaksi) : undefined, tren: deret(u, (t) => t.transaksi), format: bulat },
    { judul: "Rata-rata belanja", nilai: formatRupiah(Math.round(rata)), beda: banding(rata, rataLalu), lalu: rataLalu ? formatRupiah(Math.round(rataLalu)) : undefined, catatan: "Per transaksi", tren: deret(u, (t) => (t.transaksi ? t.omzet / t.transaksi : null)), format: (n) => formatRupiah(Math.round(n)) },
  ];
}
const WARNA: Record<Arah, string> = { naik: "var(--cb-up)", turun: "var(--cb-down)", sama: "var(--cb-text)" };
export function IsiKartu({ k }: { k: KartuAngka }) {
  const a: Arah | null = k.beda === null ? null : Math.abs(k.beda) < (k.satuan ? 0.05 : 0.0005) ? "sama" : k.beda > 0 ? "naik" : "turun";
  return (
    <div className="flex h-full flex-col p-5 max-sm:p-4">
      <div className="flex items-baseline justify-between gap-2"><h2 className="text-[15px] font-semibold">{k.judul}</h2>{k.catatan ? <span className="cb-muted truncate text-[12.5px] max-sm:hidden">{k.catatan}</span> : null}</div>
      <p className="mt-2 whitespace-nowrap text-[clamp(19px,2.2cqw,27px)] font-semibold tracking-[-0.03em] max-sm:text-[21px]">{k.nilai}</p>
      <p className="mb-3 mt-2 flex min-h-[25px] flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">{a ? <><TandaArah a={a} teks={k.satuan ? `${desimal(Math.abs(k.beda!))} poin` : persen(k.beda!, 1)} /><span className="cb-muted">{a === "sama" ? "dengan" : "dari"} {k.lalu}</span></> : null}</p>
      <Tren titik={k.tren} nama={k.judul} format={k.format} warna={a ? WARNA[a] : undefined} className="mt-auto text-[var(--cb-text)]" />
    </div>
  );
}

/* ── grafik ── */
export function Grafik({ u }: { u: Ringkas }) {
  const s = u.titik;
  const [pilih, setPilih] = useState(() => Math.max(0, s.findLastIndex((x) => x.omzet > 0)));
  const { i: sorot, x, pasang } = useSorot(s.length, true);
  if (sorot !== null && sorot !== pilih) setPilih(sorot);
  const p = s[Math.min(pilih, s.length - 1)];
  const puncak = Math.max(1, ...s.flatMap((t) => [t.omzet, t.lalu?.omzet ?? 0]));
  const langkah = [1e4, 2e4, 25e3, 5e4, 1e5, 2e5, 25e4, 5e5, 1e6].find((n) => n * 4 >= puncak) ?? Math.ceil(puncak / 4e6) * 1e6;
  const lompat = Math.ceil(s.length / 8), rapat = s.length > 16, tinggi = (n: number) => `calc((100% - 24px) * ${n / (langkah * 4)})`;
  // Yang belum selesai belum adil dibandingkan dengan satu hari atau satu jam penuh.
  const arahnya = (t: (typeof s)[number]) => (t.kosong || t.berjalan ? null : arah(t.omzet, t.lalu?.omzet, 0.005));
  const hitung = (a: Arah) => s.filter((t) => arahnya(t) === a).length, naik = hitung("naik"), turun = hitung("turun");
  const a = arahnya(p), satuan = u.perJam ? "jam" : "hari", ada = s.some((t) => t.lalu);
  const status = p.berjalan ? `${u.perJam ? "Jam" : "Hari"} ini belum selesai` : p.kosong ? "Belum ada catatan" : "";
  return (
    <>
      <header className="mb-4">
        <Judul icon={ChartColumn}>{u.perJam ? "Omzet per jam" : "Omzet per hari"}</Judul>
        {naik + turun ? <p className="mt-1.5 text-[14px] font-medium">{[naik && `${naik} ${satuan} naik`, turun && `${turun} ${satuan} turun`].filter(Boolean).join(", ")} dibanding periode sebelumnya.</p> : null}
        <ul className="cb-muted mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px]">{ada ? <><li className="flex items-center gap-1.5"><span className="text-[10px]" aria-hidden="true">▲</span>Naik</li><li className="flex items-center gap-1.5"><span className="text-[10px]" aria-hidden="true">▼</span>Turun</li><li className="flex items-center gap-1.5"><i className="w-3.5 border-t-2 border-dashed border-[var(--cb-muted)]" />Periode sebelumnya</li></> : <li>Belum ada periode sebelumnya untuk dibandingkan.</li>}{s.some((t) => t.berjalan) ? <li className="flex items-center gap-1.5"><i className="cb-hatch h-2.5 w-2.5 rounded-[3px]" />Belum selesai</li> : null}</ul>
      </header>
      <div className="relative min-h-[190px] flex-1">
        <div className="absolute inset-x-0 bottom-6 top-2 flex flex-col justify-between" aria-hidden="true">{[4, 3, 2, 1, 0].map((n) => <div key={n} className="relative h-0 border-t border-[var(--cb-line)]"><span className="cb-faint absolute -top-[9px] left-0 bg-[var(--cb-float)] pr-1.5 text-[11px]">{singkat(langkah * n)}</span></div>)}</div>
        <div className="rk-grafik absolute bottom-0 left-[46px] right-0 top-2 flex" tabIndex={0} role="group" aria-label={`Grafik omzet. Panah kiri dan kanan untuk membaca tiap ${satuan}.`} {...pasang}>
          {s.map((t, i) => { const n = arahnya(t); return (
            <div key={t.at} aria-hidden="true" className="relative flex h-full min-w-0 flex-1 flex-col justify-end" style={{ paddingInline: s.length > 62 ? 0 : "clamp(1px,.35cqw,6px)" }}>
              <motion.span className={`mx-auto block w-full max-w-9 rounded-t-[4px] ${t.berjalan ? "cb-hatch" : `rk-kolomgrafik ${i === pilih ? "is-pilih" : ""}`}`} initial={{ height: 0 }} animate={{ height: tinggi(t.omzet) }} transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1], delay: Math.min(0.3, i * 0.015) }} />
              {n && n !== "sama" && !rapat && t.omzet > puncak * 0.12 ? <span className="absolute inset-x-0 bottom-[30px] text-center text-[10px] leading-none text-[var(--cb-float)]">{n === "naik" ? "▲" : "▼"}</span> : null}
              {t.lalu?.omzet ? <i className="absolute inset-x-0 mx-auto max-w-11 border-t-2 border-dashed border-[var(--cb-muted)]" style={{ bottom: `calc(24px + ${tinggi(t.lalu.omzet)})` }} /> : null}
              <span className={`flex h-6 justify-center whitespace-nowrap pt-1.5 text-[11px] ${i === pilih ? "font-bold" : "cb-faint"}`}>{i % lompat ? "" : u.perJam ? t.at.slice(11) : s.length <= 7 ? F_HARI.format(Date.parse(t.at)) : Number(t.at.slice(8))}</span>
            </div>
          ); })}
          {sorot !== null ? <><i className="rk-garisbidik bottom-6!" style={{ left: `${x}%` }} aria-hidden="true" />
            <Petunjuk x={x} judul={namaTitik(p.at)} baris={[["Omzet", p.kosong ? "Belum ada" : formatRupiah(p.omzet), "kini"], ["Sebelumnya", p.lalu ? formatRupiah(p.lalu.omzet) : "Belum ada", "lalu"]]} bawah={a ? <TandaArah a={a} teks={`${persen(p.omzet / p.lalu!.omzet - 1)}, ${rpSingkat(Math.abs(p.omzet - p.lalu!.omzet))}`} /> : status ? <p className="cb-muted">{status}</p> : null} /></> : null}
        </div>
      </div>
      <table className="sr-only"><caption>Omzet per {satuan}</caption><thead><tr><th>Waktu</th><th>Omzet</th><th>Periode sebelumnya</th></tr></thead><tbody>{s.filter((t) => !t.kosong).map((t) => <tr key={t.at}><th>{namaTitik(t.at)}</th><td>{formatRupiah(t.omzet)}</td><td>{t.lalu ? formatRupiah(t.lalu.omzet) : "Belum ada"}</td></tr>)}</tbody></table>
      <div className="mt-4 border-t border-[var(--cb-line)] pt-3">
        <p className="cb-muted text-[12.5px]">{namaTitik(p.at)}{status ? `, ${status.toLowerCase()}` : ""}</p>
        <dl className="mt-1.5 grid grid-cols-4 gap-3 max-sm:grid-cols-2">{[["Omzet", formatRupiah(p.omzet)], ["Modal bahan", formatRupiah(p.modal)], ["Laba kotor", formatRupiah(p.omzet - p.modal)], ["Porsi", p.porsi.toLocaleString("id-ID")]].map(([k, v]) => <div key={k} className="min-w-0"><dt className="cb-muted text-[12.5px]">{k}</dt><dd className="truncate font-semibold">{v}</dd></div>)}</dl>
      </div>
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
          <ul className="grid min-w-[200px] flex-1 grid-cols-[minmax(0,1fr)] gap-0.5">{busur.map((b) => <li key={b.nama} className={`flex cursor-crosshair items-center gap-2.5 rounded-[10px] px-2 py-1.5 transition-colors ${pilih === b.i ? "bg-[var(--cb-well)]" : ""}`} onPointerEnter={() => setPilih(b.i)} onPointerLeave={() => setPilih(null)}><i className="h-2.5 w-2.5 flex-none rounded-full" style={{ background: warna(b.i) }} aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{b.nama}</span><span className="cb-muted text-[12.5px] @max-[440px]:hidden">{rpSingkat(b.omzet)}</span><b className="w-9 text-right font-semibold">{persen(b.bagian)}</b></li>)}</ul>
        </div>
      ) : <Kosong icon={ChartPie} teks="Belum ada penjualan di periode ini" />}
    </>
  );
}

/* ── stok ── */
export function StokHabis({ ws, stok }: { ws: Workspace; stok: StokBahan[] }) {
  // Kekurangan untuk promo yang masih berjalan digabung dengan perkiraan dari pemakaian harian.
  const butuh = new Map<string, number>();
  ws.plans.filter((p) => p.stock && ["AWAITING_APPROVAL", "BLOCKED", "READY", "EXECUTED"].includes(p.status) && !ws.evaluations.some((e) => e.planId === p.id)).forEach((p) => p.stock!.lines.forEach((l) => butuh.set(l.itemId, (butuh.get(l.itemId) ?? 0) + l.need)));
  const dibeli = new Set(ws.drafts.filter((d) => ws.purchaseOrders.some((po) => po.draftId === d.id && po.datang !== "LENGKAP")).flatMap((d) => d.items.map((i) => i.itemId)));
  const baris = stok.map((s) => ({ ...s, kurang: Math.max(0, (butuh.get(s.itemId) ?? 0) - (s.stok ?? 0)) })).sort((a, b) => Number(b.kurang > 0) - Number(a.kurang > 0)).slice(0, 8);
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
              <Batang lebar={penuh} judul={s.nama} baris={[["Sisa", s.stok === null ? "Belum dihitung" : formatQty(s.stok, s.unit)], ["Terpakai per hari", s.pakai ? formatQty(Math.round(s.pakai * 10) / 10, s.unit) : "Belum ada"], ["Cukup untuk", s.hariLagi === null ? "Belum diketahui" : `Sekitar ${Math.floor(s.hariLagi)} hari`], ["Lama kirim", s.kirim === null ? "Belum ada supplier" : `${s.kirim} hari`]]} />
              <p className="cb-faint text-[12.5px]">{s.stok === null ? "Belum dihitung" : `Sisa ${formatQty(s.stok, s.unit)}`}, {s.kurang ? `promo perlu ${formatQty(butuh.get(s.itemId)!, s.unit)}` : s.kirim === null ? "belum ada supplier" : `kirim ${s.kirim} hari`}</p>
            </li>
          );
        })}</ul>
      ) : <Kosong icon={Package} teks="Belum ada bahan" />}
    </>
  );
}

/* ── pola akhir pekan ── */
export function Pola({ p }: { p: DataPola | null }) {
  if (!p) return <><Judul icon={TrendingUp}>Akhir pekan dan hari kerja</Judul><Kosong icon={TrendingUp} teks="Muncul setelah 28 hari penjualan" /></>;
  const beda = p.kerja ? p.pekan / p.kerja - 1 : p.pekan ? 1 : 0, maks = Math.max(p.pekan, p.kerja, 1);
  return (
    <>
      <Judul icon={TrendingUp}>Akhir pekan dan hari kerja</Judul>
      <p className="my-5 text-[20px] font-medium leading-[1.35] tracking-[-0.02em]">{Math.abs(beda) < 0.01 ? "Akhir pekan dan hari kerja sama ramainya." : `Akhir pekan ${persen(beda)} lebih ${beda > 0 ? "ramai" : "sepi"} dari hari kerja.`}</p>
      <ul className="grid gap-4">{([["Akhir pekan", p.pekan, p.hariPekan], ["Hari kerja", p.kerja, p.hariKerja]] as const).map(([k, n, h]) => <li key={k}><p className="flex items-baseline justify-between gap-3"><span className="font-semibold">{k} <span className="cb-faint text-[12.5px] font-normal">{h} hari</span></span><span className="flex-none font-semibold">{desimal(n)} porsi per hari</span></p><Batang lebar={n / maks} judul={k} baris={[["Rata-rata", `${desimal(n)} porsi per hari`], ["Dihitung dari", `${h} hari`]]} /></li>)}</ul>
    </>
  );
}

export function MenuUntung({ u, batas }: { u: Ringkas; batas: number }) {
  const menu = u.menu.slice(0, 6), maks = Math.max(1, ...menu.map((m) => m.laba));
  return (
    <>
      <Judul icon={TrendingUp}>Menu paling untung</Judul>
      {menu.length ? <ul className="mt-3 grid gap-3">{menu.map((m) => { const tipis = m.margin * 100 < batas; return (
        <li key={m.nama}>
          <p className="flex items-baseline justify-between gap-3"><span className="min-w-0 font-semibold">{m.nama}</span><span className="flex-none font-semibold">{formatRupiah(m.laba)}</span></p>
          <Batang lebar={m.laba / maks} judul={m.nama} baris={[["Omzet", formatRupiah(m.omzet)], ["Modal", formatRupiah(m.omzet - m.laba)], ["Laba", `${m.laba < 0 ? "−" : ""}${formatRupiah(Math.abs(m.laba))}`], ...(u.laba > 0 && m.laba > 0 ? [["Bagian dari laba", persen(m.laba / u.laba)] as [string, string]] : [])]} />
          <p className="cb-faint flex justify-between gap-3 text-[12.5px]"><span>{m.cup.toLocaleString("id-ID")} porsi, omzet {formatRupiah(m.omzet)}</span><span className={`flex-none ${tipis ? "font-semibold text-[var(--cb-warn)]" : ""}`}>Untung {untungTeks(m.margin * 100)}{tipis ? `, di bawah batas ${batas}%` : ""}</span></p>
        </li>
      ); })}</ul> : <Kosong icon={TrendingUp} teks="Belum ada penjualan di periode ini" />}
    </>
  );
}

/* ── promo, belanja, kegiatan ── */
export function PromoBelanja({ ws, onGo }: { ws: Workspace; onGo: (v: Tujuan) => void }) {
  const tunggu = ws.drafts.filter((d) => d.status === "PENDING").reduce((s, d) => s + d.totalIdr, 0), batas = ws.policy.spendingLimitIdr;
  const rencana = ws.plans.findLast((p) => p.status !== "SUPERSEDED"), hasil = ws.evaluations.at(-1), laporan = ws.laporan[0];
  const baris: { judul: string; isi: string; nilai: string; ke: Tujuan }[] = [
    { judul: "Rencana terakhir", isi: rencana ? `${rencana.targetQty} ${rencana.offerName}` : "Belum ada", nilai: rencana ? STATUS_PROMO[rencana.status].teks : "", ke: "promo" },
    { judul: "Hasil promo terakhir", isi: hasil ? `${hasil.offerName}, ${hasil.actualUnitsSold} dari ${hasil.targetQty} terjual` : "Belum dicatat", nilai: hasil ? `Laba ${formatRupiah(hasil.actualGrossProfitIdr)}` : "", ke: "promo" },
    { judul: "Laporan terakhir", isi: laporan ? judulLaporan(laporan) : "Belum ada", nilai: laporan ? `Omzet ${formatRupiah(laporan.omzet)}` : "", ke: "laporan" },
  ];
  return (
    <>
      <Judul icon={Wallet}>Promo dan belanja</Judul>
      <div className="mt-4"><p className="flex items-baseline justify-between gap-3"><span className="font-semibold">Batas belanja</span><span className="font-semibold">{batas === null ? "Tanpa batas" : formatRupiah(batas)}</span></p>{batas !== null ? <div className="rk-lintasan my-1.5"><motion.i initial={{ width: 0 }} animate={{ width: `${Math.min(100, (tunggu / batas) * 100)}%` }} transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }} /></div> : null}<p className={`text-[12.5px] ${batas !== null && tunggu > batas ? "font-semibold text-[var(--cb-down)]" : "cb-faint"}`}>{tunggu ? `${formatRupiah(tunggu)} menunggu keputusan${batas !== null && tunggu > batas ? ", melewati batas" : ""}` : "Tidak ada belanja yang menunggu"}</p></div>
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
