"use client";
// Menu landing di layar kecil. Menutup sendiri setelah tautan dipilih atau halaman digulir.
import { useEffect, useRef, useState } from "react";
import { Menu, X } from "lucide-react";

export function MenuHp({ tautan }: { tautan: [string, string][] }) {
  const [buka, setBuka] = useState(false), akar = useRef<HTMLDivElement>(null), tombol = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!buka) return;
    const tutup = () => setBuka(false);
    const luar = (e: PointerEvent) => { if (!akar.current?.contains(e.target as Node)) tutup(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { tutup(); tombol.current?.focus(); } };
    window.addEventListener("scroll", tutup, { passive: true }); window.addEventListener("pointerdown", luar); window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("scroll", tutup); window.removeEventListener("pointerdown", luar); window.removeEventListener("keydown", esc); };
  }, [buka]);
  return (
    <div ref={akar} className="relative lg:hidden">
      <button ref={tombol} type="button" className="cb-btn h-11! max-sm:px-3.5!" aria-expanded={buka} aria-controls="ld-menu" onClick={() => setBuka((x) => !x)}>{buka ? <X size={17} aria-hidden="true" /> : <Menu size={17} aria-hidden="true" />}Menu</button>
      <nav id="ld-menu" aria-label="Menu halaman" className="ld-menu" data-buka={buka}>{tautan.map(([t, h]) => <a key={h} href={h} className="ld-tautan text-[var(--cb-text)]!" onClick={() => setBuka(false)}>{t}</a>)}</nav>
    </div>
  );
}
