"use client";
// Guliran halus (Lenis), hanya selama landing terbuka. Layar sentuh memakai guliran bawaan, dan saat gerak dikurangi Lenis tidak dipasang.
import { useEffect } from "react";
import Lenis from "lenis";

const TENANG = "(prefers-reduced-motion:reduce)";
let lenis: Lenis | null = null;
/** Dipanggil di bingkai yang sama dengan guliran, supaya animasinya tidak tertinggal satu bingkai. */
export const ikutGulir = new Set<() => void>();
export const sedangHalus = () => lenis?.isScrolling === "smooth";

/** Satu pintu untuk pindah posisi, supaya tidak berebut dengan guliran halus. */
export function gulirKe(y: number, langsung = false) {
  if (lenis) lenis.scrollTo(y, { immediate: langsung, force: true });
  else window.scrollTo({ top: y, behavior: langsung || window.matchMedia(TENANG).matches ? "instant" : "smooth" });
}

/** Dipasang paling akhir di halaman: tautan yang sudah ditangani tumpukan kartu tidak diproses dua kali. */
export function GulirHalus() {
  useEffect(() => {
    const mq = window.matchMedia(TENANG);
    const pasang = () => {
      lenis?.destroy(); lenis = null;
      if (mq.matches) return;
      lenis = new Lenis({ autoRaf: true, lerp: 0.11 });
      lenis.on("scroll", () => { for (const f of ikutGulir) f(); });
    };
    const klik = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.<HTMLAnchorElement>('a[href^="#"]');
      const el = a && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.shiftKey ? document.getElementById(a.hash.slice(1)) : null;
      if (!a || !el) return;
      e.preventDefault(); history.pushState(null, "", a.hash);
      gulirKe(el.id === "atas" ? 0 : el.getBoundingClientRect().top + window.scrollY);
      if (!el.hasAttribute("tabindex")) el.tabIndex = -1;
      el.focus({ preventScroll: true });
    };
    pasang();
    mq.addEventListener("change", pasang); document.addEventListener("click", klik);
    return () => { mq.removeEventListener("change", pasang); document.removeEventListener("click", klik); lenis?.destroy(); lenis = null; };
  }, []);
  return null;
}
