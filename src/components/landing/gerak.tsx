"use client";
// Gerak yang mengikuti guliran: panggung yang tertahan, kartu bertumpuk, dan deret yang bergeser ke samping.
// Hanya variabel CSS yang berubah saat menggulir, jadi React tidak merender ulang. Di HP dan saat gerak dikurangi, isinya tampil biasa.
import { useEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import { gulirKe, ikutGulir, sedangHalus } from "./halus";

/** Sama dengan syarat di gaya landing: layar cukup lebar dan tinggi, dan gerak tidak dikurangi. */
export const PENTAS = "(min-width:1024px) and (min-height:600px) and (prefers-reduced-motion:no-preference)";
const TUMPUK = `(min-height:740px) and (prefers-reduced-motion:no-preference), ${PENTAS}`;
const jepit = (n: number) => Math.min(1, Math.max(0, n));

/** Menjalankan `hitung` paling banyak sekali per bingkai, hanya selama elemennya dekat dengan layar dan syaratnya terpenuhi. */
function useGulir<T extends HTMLElement>(ref: RefObject<T | null>, syarat: string, hitung: (el: T) => void, lepas: (el: T) => void) {
  const kerja = useRef({ hitung, lepas });
  useEffect(() => { kerja.current = { hitung, lepas }; });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mq = window.matchMedia(syarat);
    let bingkai = 0, dekat = false;
    const jalan = () => { bingkai = 0; if (mq.matches) kerja.current.hitung(el); };
    const minta = () => { if (dekat && !bingkai && !sedangHalus()) bingkai = requestAnimationFrame(jalan); };
    const seketika = () => { if (dekat && mq.matches) kerja.current.hitung(el); };
    const ubah = () => { if (mq.matches) jalan(); else kerja.current.lepas(el); };
    const io = new IntersectionObserver((e) => { dekat = e[e.length - 1].isIntersecting; minta(); }, { rootMargin: "60% 0px" });
    io.observe(el); ikutGulir.add(seketika);
    window.addEventListener("scroll", minta, { passive: true }); window.addEventListener("resize", ubah); mq.addEventListener("change", ubah);
    ubah();
    return () => { cancelAnimationFrame(bingkai); io.disconnect(); ikutGulir.delete(seketika); window.removeEventListener("scroll", minta); window.removeEventListener("resize", ubah); mq.removeEventListener("change", ubah); };
  }, [ref, syarat]);
}

type PentasProps = { id?: string; label: string; layar: number; className?: string; children: ReactNode; onMaju?: (p: number) => void };
/** Satu layar yang tertahan selama `layar` kali tinggi layar. Kemajuannya, 0 sampai 1, ada di --p. */
export function Pentas({ id, label, layar, className = "", children, onMaju }: PentasProps) {
  const ref = useRef<HTMLElement>(null);
  useGulir(ref, PENTAS, (el) => {
    const r = el.getBoundingClientRect(), p = jepit(-r.top / Math.max(1, r.height - window.innerHeight));
    el.style.setProperty("--p", p.toFixed(4)); onMaju?.(p);
  }, (el) => { el.style.removeProperty("--p"); });
  return <section ref={ref} id={id} aria-labelledby={label} className={`ld-pentas ${className}`} style={{ "--layar": layar } as CSSProperties}><div className="ld-tahan">{children}</div></section>;
}

/** Kartu yang saling menumpuk. --m = seberapa jauh kartu sudah masuk, --c = seberapa jauh ia tertutup kartu berikutnya. */
export function Tumpuk({ children, label }: { children: ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useGulir(ref, TUMPUK, (el) => {
    const kartu = [...el.children] as HTMLElement[], batas = parseFloat(getComputedStyle(kartu[0]).top) || 0, atas = kartu.map((k) => k.getBoundingClientRect().top), tinggi = kartu.map((k) => k.offsetHeight || 1);
    kartu.forEach((k, i) => {
      k.style.setProperty("--m", jepit(1 - (atas[i] - batas) / tinggi[i]).toFixed(3));
      k.style.setProperty("--c", (i + 1 < kartu.length ? jepit(1 - (atas[i + 1] - batas) / tinggi[i]) : 0).toFixed(3));
    });
  }, (el) => { for (const k of el.children) { (k as HTMLElement).style.removeProperty("--m"); (k as HTMLElement).style.removeProperty("--c"); } });
  // Kartu yang sedang menempel tidak punya posisi asli, jadi tautan ke kartu dihitung dari tinggi kartu sebelumnya.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const tuju = (hash: string, langsung = false) => {
      const kartu = [...el.children] as HTMLElement[], i = hash ? kartu.findIndex((k) => `#${k.id}` === hash) : -1;
      if (i < 0) return false;
      const jarak = parseFloat(getComputedStyle(el).rowGap) || 0, y = kartu.slice(0, i).reduce((n, k) => n + k.offsetHeight + jarak, el.getBoundingClientRect().top + window.scrollY);
      gulirKe(y - 80, langsung); kartu[i].focus({ preventScroll: true });
      return true;
    };
    const klik = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.<HTMLAnchorElement>('a[href^="#"]');
      if (!a || e.ctrlKey || e.metaKey || e.shiftKey || !tuju(a.hash)) return;
      e.preventDefault(); history.pushState(null, "", a.hash);
    };
    const mundur = () => { tuju(location.hash, true); };
    const t = setTimeout(mundur, 60);
    document.addEventListener("click", klik); window.addEventListener("popstate", mundur);
    return () => { clearTimeout(t); document.removeEventListener("click", klik); window.removeEventListener("popstate", mundur); };
  }, []);
  return <div ref={ref} role="group" aria-label={label} className="ld-tumpuk">{children}</div>;
}

/** Deret yang bergeser ke samping sampai habis selagi halaman digulir. Di HP digeser dengan jari. */
export function Geser({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null), rel = useRef<HTMLUListElement>(null);
  useGulir(ref, PENTAS, (el) => {
    const r = rel.current;
    if (!r) return;
    const jarak = Math.max(0, r.scrollWidth - r.clientWidth);
    el.style.setProperty("--jarak", `${jarak}px`);
    const p = jepit(-el.getBoundingClientRect().top / Math.max(1, jarak));
    el.style.setProperty("--p", p.toFixed(4)); r.scrollLeft = p * jarak;
  }, (el) => { el.style.removeProperty("--jarak"); el.style.removeProperty("--p"); });
  return (
    <section ref={ref} id={id} aria-labelledby={label} className="ld-geser">
      <div className="ld-tahan"><ul ref={rel} className="ld-rel" tabIndex={0} aria-labelledby={label}>{children}</ul><span className="ld-maju" aria-hidden="true"><i /></span></div>
    </section>
  );
}
