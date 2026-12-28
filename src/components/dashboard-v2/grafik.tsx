"use client";
// Bagian grafik yang dipakai bersama: penunjuk kursor, kotak angka, tanda naik atau turun, garis tren, dan batang.

import { useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { motion } from "motion/react";
import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import { persen } from "./bagian";

const F_LENGKAP = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", weekday: "long", day: "numeric", month: "short" });
export const namaTitik = (at: string) => (at.includes("T") ? `Jam ${at.slice(11, 13)}.00` : F_LENGKAP.format(Date.parse(at)));

export type Arah = "naik" | "turun" | "sama";
/** Null bila tidak ada yang bisa dibandingkan. Selisih di bawah `batas` dianggap sama. */
export function arah(kini: number, lalu: number | null | undefined, batas = 0.0005): Arah | null {
  if (lalu === null || lalu === undefined || !lalu) return null;
  const n = (kini - lalu) / Math.abs(lalu);
  return Math.abs(n) < batas ? "sama" : n > 0 ? "naik" : "turun";
}
const IKON = { naik: TrendingUp, turun: TrendingDown, sama: Minus };
const KATA = { naik: "Naik", turun: "Turun", sama: "Sama" };
/** Warna selalu ditemani ikon dan kata, jadi tetap terbaca tanpa membedakan hijau dan merah. */
export function TandaArah({ a, teks, terang = false }: { a: Arah; teks?: string; terang?: boolean }) {
  const Icon = IKON[a];
  return <span className={`rk-arah is-${a} ${terang ? "is-terang" : ""}`}><Icon size={14} strokeWidth={2.4} aria-hidden="true" />{KATA[a]}{a !== "sama" && teks ? ` ${teks}` : ""}</span>;
}

/** Titik yang ditunjuk kursor, jari, atau panah keyboard. `tengah`: titik berada di tengah kolomnya (batang), bukan di ujung ke ujung (garis). */
export function useSorot(jumlah: number, tengah: boolean) {
  const [i, setI] = useState<number | null>(null);
  const dari = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), x = (e.clientX - r.left) / (r.width || 1);
    setI(Math.min(jumlah - 1, Math.max(0, tengah ? Math.floor(x * jumlah) : Math.round(x * (jumlah - 1)))));
  };
  const kini = i === null ? null : Math.min(i, jumlah - 1);
  return {
    i: kini,
    x: kini === null ? 0 : tengah ? ((kini + 0.5) / jumlah) * 100 : jumlah > 1 ? (kini / (jumlah - 1)) * 100 : 50,
    pasang: {
      onPointerMove: dari, onPointerDown: dari, onPointerLeave: () => setI(null), onBlur: () => setI(null),
      onKeyDown: (e: KeyboardEvent) => {
        const ke = e.key === "ArrowRight" ? (kini ?? -1) + 1 : e.key === "ArrowLeft" ? (kini ?? jumlah) - 1 : e.key === "Home" ? 0 : e.key === "End" ? jumlah - 1 : null;
        if (e.key === "Escape") return setI(null);
        if (ke === null) return;
        e.preventDefault();
        setI(Math.min(jumlah - 1, Math.max(0, ke)));
      },
    },
  };
}

type BarisPetunjuk = [label: string, nilai: string, garis?: "kini" | "lalu"];
/** Kotak angka di atas titik yang ditunjuk. Digeser sebanding posisinya, jadi tidak pernah keluar dari grafik. */
export function Petunjuk({ x, judul, baris, bawah }: { x: number; judul: string; baris: BarisPetunjuk[]; bawah?: ReactNode }) {
  return (
    <div role="status" className="rk-petunjuk" style={{ left: `${x}%`, transform: `translateX(${-x}%)` }}>
      <p className="font-semibold">{judul}</p>
      <dl>{baris.map(([k, v, g]) => <div key={k}><dt>{g ? <i className={`is-${g}`} aria-hidden="true" /> : null}{k}</dt><dd>{v}</dd></div>)}</dl>
      {bawah}
    </div>
  );
}

export type TitikGaris = { at: string; n: number; lalu: number | null };
/** Garis tren kecil. Garis putus-putus adalah periode sebelumnya. */
export function Tren({ titik, nama, format, warna = "", className = "" }: { titik: TitikGaris[]; nama: string; format: (n: number) => string; warna?: string; className?: string }) {
  const { i, x, pasang } = useSorot(titik.length, false);
  if (titik.length < 2) return <div className={`h-11 ${className}`} />;
  const semua = titik.flatMap((t) => (t.lalu === null ? [t.n] : [t.n, t.lalu]));
  const min = Math.min(...semua), beda = Math.max(...semua) - min || 1;
  const kiri = (k: number) => (k / (titik.length - 1)) * 100, atas = (n: number) => 38 - ((n - min) / beda) * 34;
  const jalur = (nilai: (number | null)[]) => nilai.map((n, k) => (n === null ? "" : `${k && nilai[k - 1] !== null ? "L" : "M"}${kiri(k).toFixed(2)} ${atas(n).toFixed(2)}`)).join("");
  const p = titik[i ?? titik.length - 1], a = arah(p.n, p.lalu);
  return (
    <div className={`rk-grafik relative mx-1.5 h-11 ${className}`} tabIndex={0} role="group" aria-label={`Tren ${nama.toLowerCase()}. Panah kiri dan kanan untuk membaca tiap titik.`} {...pasang}>
      <svg viewBox="0 0 100 42" preserveAspectRatio="none" className="h-full w-full overflow-visible" aria-hidden="true">
        <path d={jalur(titik.map((t) => t.lalu))} fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 4" opacity=".5" vectorEffect="non-scaling-stroke" />
        <path d={jalur(titik.map((t) => t.n))} fill="none" stroke={warna || "currentColor"} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {i !== null ? <i className="rk-garisbidik" style={{ left: `${x}%` }} aria-hidden="true" /> : null}
      <i className="rk-titik" style={{ left: `${kiri(i ?? titik.length - 1)}%`, top: `${(atas(p.n) / 42) * 100}%`, background: warna || "currentColor" }} aria-hidden="true" />
      {i !== null ? <Petunjuk x={x} judul={namaTitik(p.at)} baris={[[nama, format(p.n), "kini"], ["Sebelumnya", p.lalu === null ? "Belum ada" : format(p.lalu), "lalu"]]} bawah={a ? <TandaArah a={a} teks={persen((p.n - p.lalu!) / p.lalu!)} /> : null} /> : null}
    </div>
  );
}

/** Batang mendatar satu warna, dengan rincian saat ditunjuk. Angka dan statusnya tertulis di sebelah batang. */
export function Batang({ lebar, judul, baris }: { lebar: number; judul: string; baris: BarisPetunjuk[] }) {
  const [x, setX] = useState<number | null>(null);
  const dari = (e: PointerEvent<HTMLElement>) => { const r = e.currentTarget.getBoundingClientRect(); setX(Math.min(100, Math.max(0, ((e.clientX - r.left) / (r.width || 1)) * 100))); };
  return (
    <div className="rk-grafik relative py-2" onPointerMove={dari} onPointerDown={dari} onPointerLeave={() => setX(null)}>
      <div className="rk-lintasan"><motion.i initial={{ width: 0 }} animate={{ width: `${Math.min(100, Math.max(0, lebar * 100))}%` }} transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }} /></div>
      {x !== null ? <Petunjuk x={x} judul={judul} baris={baris} /> : null}
    </div>
  );
}
