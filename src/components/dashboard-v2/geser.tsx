"use client";
// Lensa navigasi yang bisa ditarik, seperti tab bar iOS: ditekan terangkat, ditarik mengikuti jari, dilepas menempel ke menu terdekat.
// Tap, keyboard, dan pembaca layar tetap memakai tombol aslinya; tarikan hanya cara tambahan.

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from "react";
import { animate, useMotionValue, useReducedMotion, useTransform, useVelocity, type MotionValue } from "motion/react";

const PEGAS = { type: "spring", stiffness: 380, damping: 32, mass: 0.9 } as const;
const ANGKAT = { type: "spring", stiffness: 420, damping: 22 } as const;
/** Jarak sebelum tekanan dianggap tarikan, supaya tap yang sedikit goyah tetap tap. */
const AMBANG = 5;

type Kotak = { id: string; x: number; y: number; w: number; h: number };
const ukur = (jalur: HTMLElement | null): Kotak[] => [...(jalur?.querySelectorAll<HTMLElement>("[data-geser]") ?? [])].filter((el) => el.offsetWidth).map((el) => ({ id: el.dataset.geser!, x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }));
const jepit = (n: number, min: number, maks: number) => Math.min(Math.max(n, min), Math.max(min, maks));

/** `jalur` berisi tombol dengan `data-geser={id}`; arahnya mengikuti flex-direction. `nilai` null berarti tidak ada yang aktif; `cadangan` dipakai kalau tombolnya sedang tidak tampil. */
export function useGeser({ jalur, nilai, cadangan, pilih, skala = 1.2, aktif = true }: { jalur: RefObject<HTMLElement | null>; nilai: string | null; cadangan?: string; pilih: (id: string) => void; skala?: number; aktif?: boolean }) {
  const reduce = useReducedMotion();
  const x = useMotionValue(0), y = useMotionValue(0), w = useMotionValue(0), h = useMotionValue(0), opacity = useMotionValue(0), scale = useMotionValue(1);
  // Melar ke arah geraknya, seperti cairan.
  const melar = (v: number) => 1 + (Math.min(Math.abs(v), 2500) / 2500) * 0.16;
  const scaleX = useTransform(useVelocity(x), melar), scaleY = useTransform(useVelocity(y), melar);

  const [ditekan, setDitekan] = useState(false);
  const [ditarik, setDitarik] = useState<string | null>(null);
  // Lensa langsung berada di tujuan, tidak menunggu halamannya terbuka.
  const [tuju, setTuju] = useState<{ id: string; dari: string | null } | null>(null);
  if (tuju && tuju.dari !== nilai) setTuju(null);
  const target = tuju?.id ?? nilai;
  useEffect(() => { if (!tuju) return; const t = window.setTimeout(() => setTuju(null), 4000); return () => window.clearTimeout(t); }, [tuju]);

  const tekan = useRef<{ id: number; x: number; y: number; geser: boolean } | null>(null);
  const baruDitarik = useRef(false), tampil = useRef(false);

  const ke = (mv: MotionValue<number>, n: number, halus: boolean) => { if (halus && !reduce) animate(mv, n, PEGAS); else mv.jump(n); };
  const taruh = useEffectEvent((halus: boolean) => {
    const kotak = ukur(jalur.current), k = kotak.find((b) => b.id === target) ?? kotak.find((b) => b.id === cadangan);
    if (!k) { tampil.current = false; animate(opacity, 0, { duration: 0.2 }); return; }
    const gerak = halus && tampil.current;
    ke(x, k.x, gerak); ke(y, k.y, gerak); ke(w, k.w, gerak); ke(h, k.h, gerak);
    if (!tampil.current) animate(opacity, 1, { duration: 0.25 });
    tampil.current = true;
  });

  useLayoutEffect(() => { if (ditarik === null) taruh(true); }, [target, cadangan, ditarik]);
  useEffect(() => {
    const el = jalur.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { if (!tekan.current?.geser) taruh(false); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [jalur]);
  useEffect(() => { animate(scale, ditekan && !reduce ? skala : 1, ANGKAT); }, [ditekan, reduce, scale, skala]);

  const tujuKe = (id: string) => { if (id !== target) setTuju({ id, dari: nilai }); };
  const lepas = (batal: boolean) => {
    const t = tekan.current;
    tekan.current = null;
    setDitekan(false);
    if (!t?.geser) return;
    baruDitarik.current = true; // klik yang menyusul tarikan bukan tap
    window.setTimeout(() => { baruDitarik.current = false; }, 0);
    if (!batal && ditarik && ditarik !== target) { tujuKe(ditarik); pilih(ditarik); }
    setDitarik(null);
  };

  return {
    /** Menu yang sedang di bawah lensa: yang ditarik, atau yang aktif. */
    di: ditarik ?? target,
    ditekan,
    ditarik: ditarik !== null,
    lensa: { x, y, width: w, height: h, scaleX, scaleY, opacity },
    scale,
    /** Geseran untuk salinan isi jalur di dalam lensa, supaya tetap berada tepat di atas aslinya. */
    balik: { x: useTransform(x, (n) => -n), y: useTransform(y, (n) => -n) },
    pasang: {
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        baruDitarik.current = false;
        if (!aktif || e.button !== 0 || !e.isPrimary || !(e.target as Element).closest("[data-geser]")) return;
        tekan.current = { id: e.pointerId, x: e.clientX, y: e.clientY, geser: false };
        if (tampil.current) setDitekan(true);
      },
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        const t = tekan.current, el = e.currentTarget;
        if (!t || t.id !== e.pointerId) return;
        const tegak = getComputedStyle(el).flexDirection === "column";
        if (!t.geser) {
          if (!(e.buttons & 1)) return lepas(true); // dilepas di luar jalur sebelum sempat ditarik
          if (Math.abs(tegak ? e.clientY - t.y : e.clientX - t.x) < AMBANG) return;
          t.geser = true;
          el.setPointerCapture(e.pointerId);
          setDitekan(true);
        }
        const kotak = ukur(el), awal = kotak[0], akhir = kotak.at(-1);
        if (!awal || !akhir) return;
        const r = el.getBoundingClientRect(), p = tegak ? e.clientY - r.top : e.clientX - r.left;
        const jarak = (k: Kotak) => Math.abs((tegak ? k.y + k.h / 2 : k.x + k.w / 2) - p);
        const k = kotak.reduce((a, b) => (jarak(b) < jarak(a) ? b : a));
        const kx = tegak ? k.x : jepit(p - k.w / 2, awal.x, akhir.x + akhir.w - k.w), ky = tegak ? jepit(p - k.h / 2, awal.y, akhir.y + akhir.h - k.h) : k.y;
        const gerak = tampil.current;
        ke(x, kx, gerak); ke(y, ky, gerak); ke(w, k.w, gerak); ke(h, k.h, gerak);
        if (!gerak) { tampil.current = true; animate(opacity, 1, { duration: 0.15 }); }
        setDitarik(k.id);
      },
      onPointerUp: () => lepas(false),
      onPointerCancel: () => lepas(true),
      onClickCapture: (e: MouseEvent<HTMLElement>) => {
        if (baruDitarik.current) { baruDitarik.current = false; e.preventDefault(); e.stopPropagation(); return; }
        const id = (e.target as Element).closest<HTMLElement>("[data-geser]")?.dataset.geser;
        if (id) tujuKe(id);
      },
    },
  };
}
