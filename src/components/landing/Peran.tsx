"use client";
// Pemilik dan Staf: pilih perannya, daftar akses dan layar HP-nya ikut berganti.
import { useState } from "react";
import Image from "next/image";
import { Check, Minus, ShieldCheck, ShoppingBasket } from "lucide-react";
import { Tab } from "@/components/demo/bagian";
import { AKSES } from "./isi";

type Siapa = "pemilik" | "staf";
const LAYAR: Record<Siapa, { gambar: string; alt: string }> = { pemilik: { gambar: "hp-persetujuan", alt: "Pemilik meninjau belanja di layar HP" }, staf: { gambar: "hp-tugas", alt: "Tugas harian staf di layar HP" } };

export function Peran() {
  const [siapa, setSiapa] = useState<Siapa>("pemilik"), Ikon = siapa === "pemilik" ? ShieldCheck : ShoppingBasket;
  return (
    <section id="peran" aria-labelledby="ld-peran" className="ld-layar">
      <div className="ld-lebar grid items-center gap-x-[clamp(36px,6vw,96px)] gap-y-10 lg:grid-cols-[minmax(0,7fr)_auto]">
        <div>
          <h2 id="ld-peran" className="ld-muncul">Pemilik dan staf punya layar sendiri</h2>
          <p className="ld-isi mt-4 max-w-[56ch]">Staf bisa langsung bekerja tanpa melihat keuangan kedai. Undang lewat tautan, dan cabut aksesnya kapan saja.</p>
          <div className="mt-[clamp(18px,3svh,32px)] w-full max-w-[340px]"><Tab label="Pilih peran" value={siapa} onChange={setSiapa} items={[{ id: "pemilik", label: "Pemilik" }, { id: "staf", label: "Staf" }]} /></div>
          <ul className="ld-kartu ld-peran mt-4 divide-y divide-[var(--cb-line)] px-5 sm:px-6" aria-live="polite" aria-label={`Akses ${siapa === "pemilik" ? "Pemilik" : "Staf"}`}>{AKSES.map(([a, p, s]) => { const bisa = siapa === "pemilik" ? p : s; return <li key={a} className="flex min-h-[clamp(44px,6.2svh,54px)] items-center gap-3.5 text-[16px]"><span key={siapa} className={`ld-centang ${bisa ? "" : "is-tidak"}`}>{bisa ? <Check size={16} strokeWidth={2.8} aria-hidden="true" /> : <Minus size={16} strokeWidth={2.6} aria-hidden="true" />}</span><span className={`transition-opacity duration-300 ${bisa ? "font-medium" : "opacity-55"}`}>{a}<span className="sr-only">, {bisa ? "bisa" : "tidak bisa"}</span></span></li>; })}</ul>
        </div>
        <div className="ld-muncul mx-auto grid justify-items-center gap-4">
          <div key={siapa} className="ld-hp rk-muncul"><Image src={`/images/kedai/${LAYAR[siapa].gambar}.webp`} alt={LAYAR[siapa].alt} width={720} height={1558} sizes="320px" /></div>
          <p className="flex items-center gap-2 font-semibold"><Ikon size={18} aria-hidden="true" />Layar {siapa === "pemilik" ? "Pemilik" : "Staf"}</p>
        </div>
      </div>
    </section>
  );
}
