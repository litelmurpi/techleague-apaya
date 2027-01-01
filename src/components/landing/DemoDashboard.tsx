"use client";
// Dashboard demo di dalam bingkai. Datanya hanya di memori browser: kodenya tidak memanggil server, dan next.config.ts menutup jalurnya ke /api.
// Roda gulir di atas bingkai tetap menggulir halaman sampai pengunjung mengkliknya, supaya tidak terjebak di dalam demo.
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { DEMO } from "./tautan";

export function DemoDashboard() {
  const bingkai = useRef<HTMLIFrameElement>(null), kotak = useRef<HTMLDivElement>(null), [pakai, setPakai] = useState(false), [siap, setSiap] = useState(false);
  // Diisi setelah terpasang, supaya muat ulang selalu mulai dari Ringkasan.
  useEffect(() => { if (bingkai.current) bingkai.current.src = DEMO; }, []);
  // Dashboardnya baru tergambar sesudah kodenya jalan, jadi peristiwa load terlalu awal. Selama itu, atau kalau diblokir, gambar Ringkasan yang tampil.
  useEffect(() => {
    const cek = setInterval(() => { if (bingkai.current?.contentDocument?.querySelector("main")) { setSiap(true); clearInterval(cek); } }, 200);
    return () => clearInterval(cek);
  }, []);
  useEffect(() => {
    if (!pakai) return;
    const lepas = (e: PointerEvent) => { if (!kotak.current?.contains(e.target as Node)) setPakai(false); };
    const io = new IntersectionObserver((e) => { if (!e[e.length - 1].isIntersecting) setPakai(false); }, { threshold: 0.25 });
    if (kotak.current) io.observe(kotak.current);
    document.addEventListener("pointerover", lepas); document.addEventListener("pointerdown", lepas);
    return () => { io.disconnect(); document.removeEventListener("pointerover", lepas); document.removeEventListener("pointerdown", lepas); };
  }, [pakai]);
  /** Klik pertama langsung diteruskan ke tombol di bawahnya, jadi tidak perlu diulang. */
  const mulai = (e: MouseEvent<HTMLDivElement>) => {
    setPakai(true);
    const f = bingkai.current, r = f?.getBoundingClientRect(), doc = f?.contentDocument;
    if (!f || !r || !doc) return;
    const skala = r.width / f.offsetWidth || 1, el = doc.elementFromPoint((e.clientX - r.left) / skala, (e.clientY - r.top) / skala);
    f.contentWindow?.focus();
    const sasaran = el?.closest<HTMLElement>("button,a,input,textarea,select,[role=button],[role=tab],[role=switch]");
    sasaran?.focus({ preventScroll: true }); sasaran?.click();
  };
  return (
    <div ref={kotak} className="ld-demo" data-siap={siap || undefined}>
      <iframe ref={bingkai} title="Demo dashboard Kopilot" sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-popups" />
      {pakai ? null : <div className="absolute inset-0 cursor-pointer" aria-hidden="true" onClick={mulai} />}
    </div>
  );
}
