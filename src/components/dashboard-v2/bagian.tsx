"use client";
// Bagian bersama semua halaman: karakter agen, kotak, panel kanan, dan gaya.

import { useEffect, useId, useRef, type ReactNode } from "react";
import { motion } from "motion/react";
import { Trash2, X, type LucideIcon } from "lucide-react";
import type { Periode } from "./penjualan";
import type { AgentKey } from "./kedai";

export type Tujuan = "dashboard" | "kabar" | "chat" | "kasir" | "approvals" | "promo" | "data" | "laporan" | "tugas-staf" | "audit" | "stok";
export type Panel = { type: "po"; id: string } | { type: "supplier"; itemId: string; draftId?: string } | { type: "uang"; periode?: Periode } | null;
export const persen = (n: number, d = 0) => `${(Math.abs(n) * 100).toFixed(d).replace(".", ",")}%`;

/** Karakter agen, dari JuriscopeAvatar milik Ilyas. Warna membedakan agen; nama selalu tertulis di dekatnya. */
export function Karakter({ agen = "HQ", ukuran = 40, kerja = false }: { agen?: AgentKey; ukuran?: number; kerja?: boolean }) {
  const id = useId().replace(/\W/g, "");
  return (
    <span className={`rk-karakter rk-k-${agen} ${kerja ? "is-kerja" : ""}`} style={{ width: ukuran, height: ukuran }} aria-hidden="true">
      {[["0.72", 4], ["3.2", 1]].map(([f, n], x) => (
        <svg key={x}><filter id={`${id}${x}`}><feTurbulence type="fractalNoise" baseFrequency={f} numOctaves={n} stitchTiles="stitch" /><feColorMatrix type="saturate" values="0" /></filter><rect width="100%" height="100%" filter={`url(#${id}${x})`} /></svg>
      ))}
      <span style={{ gap: ukuran * 0.2 }}>{[0, 60].map((d) => <i key={d} style={{ width: Math.max(3, ukuran * 0.12), height: Math.max(5, ukuran * 0.19), animationDelay: `${d}ms` }} />)}</span>
    </span>
  );
}

export function Kotak({ i = 0, className = "", label, children }: { i?: number; className?: string; label: string; children: ReactNode }) {
  return (
    <motion.section aria-label={label} className={`rk-kotak ${className}`} initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1], delay: 0.05 + i * 0.05 }}>
      {children}
    </motion.section>
  );
}
export function Judul({ icon: Icon, children, extra }: { icon: LucideIcon; children: ReactNode; extra?: ReactNode }) {
  return <header className="flex min-h-8 items-center gap-2"><Icon size={17} className="cb-muted flex-none" aria-hidden="true" /><h2 className="text-[16px] font-semibold tracking-[-0.01em]">{children}</h2>{extra}</header>;
}
export function Bola({ icon: Icon, warna }: { icon: LucideIcon; warna: "hq" | "ops" | "untung" | "stop" | "mati" }) {
  return <span className={`rk-bola h-10 w-10 rk-${warna}`} aria-hidden="true"><Icon size={18} /></span>;
}
export function Kosong({ icon: Icon, teks, children }: { icon: LucideIcon; teks: string; children?: ReactNode }) {
  return <div className="grid justify-items-center gap-3 px-5 py-12 text-center"><Icon size={26} className="cb-muted" aria-hidden="true" /><p className="font-semibold">{teks}</p>{children}</div>;
}
/** Pilihan tab ringkas; panah kiri dan kanan memindahkan pilihan. */
export function Tab<T extends string>({ items, value, onChange, label }: { items: { id: T; label: string; jumlah?: number }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="rk-tab cb-noscroll" onKeyDown={(e) => {
      const arah = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!arah) return;
      e.preventDefault();
      const n = (items.findIndex((x) => x.id === value) + arah + items.length) % items.length;
      onChange(items[n].id);
      (e.currentTarget.children[n] as HTMLElement).focus();
    }}>
      {items.map((x) => <button key={x.id} type="button" role="tab" aria-selected={value === x.id} tabIndex={value === x.id || (x === items[0] && !items.some((y) => y.id === value)) ? 0 : -1} onClick={() => onChange(x.id)}>{x.label}{x.jumlah ? <span>{x.jumlah}</span> : null}</button>)}
    </div>
  );
}

export function PanelKanan({ buka, onClose, judulId, children }: { buka: boolean; onClose: () => void; judulId: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (buka && !el.open) el.showModal();
    if (!buka && el.open) el.close();
  }, [buka]);
  return (
    <dialog ref={ref} className="rk-panel" aria-labelledby={judulId} onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
      <div className="flex h-full flex-col">{children}</div>
    </dialog>
  );
}
/** Konfirmasi kecil di tengah layar untuk tindakan yang tidak bisa dibatalkan. Fokus awal ada di Batal. */
export function Konfirmasi({ buka, judul, aksi, onYa, onBatal, children }: { buka: boolean; judul: string; aksi: string; onYa: () => void; onBatal: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const el = ref.current; if (buka && !el?.open) el?.showModal(); if (!buka && el?.open) el.close(); }, [buka]);
  return (
    <dialog ref={ref} role="alertdialog" className="rk-konfirmasi" aria-labelledby={id} aria-describedby={id + "i"} onClose={(e) => { e.stopPropagation(); onBatal(); }} onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onBatal(); }}>
      <div className="p-6">
        <h2 id={id} className="text-[21px] font-semibold tracking-[-0.02em] [overflow-wrap:anywhere]">{judul}</h2>
        <p id={id + "i"} className="cb-muted mt-2 text-[14.5px] leading-relaxed [overflow-wrap:anywhere]">{children}</p>
        <div className="mt-6 flex justify-end gap-2 max-sm:*:flex-1"><button type="button" autoFocus className="cb-btn h-11!" onClick={onBatal}>Batal</button><button type="button" className="cb-btn h-11! bg-[var(--cb-down)]! text-white!" onClick={onYa}><Trash2 size={16} aria-hidden="true" />{aksi}</button></div>
      </div>
    </dialog>
  );
}
export function KepalaPanel({ id, judul, sub, onClose, extra }: { id: string; judul: string; sub?: string; onClose?: () => void; extra?: ReactNode }) {
  return (
    <header className="flex items-start justify-between gap-4 px-6 pb-4 pt-6 max-sm:px-5">
      <div className="min-w-0"><h2 id={id} className="text-[25px] font-semibold leading-tight tracking-[-0.025em]">{judul}</h2>{sub ? <p className="cb-muted mt-1">{sub}</p> : null}</div>
      {extra}
      {onClose ? <button type="button" onClick={onClose} aria-label="Tutup panel" className="cb-well grid h-11 w-11 flex-none place-items-center rounded-full"><X size={18} aria-hidden="true" /></button> : null}
    </header>
  );
}
export const Isian = ({ label, children, lebar }: { label: string; children: ReactNode; lebar?: boolean }) => <label className={`grid content-start gap-1.5 text-[13px] font-medium ${lebar ? "col-span-2" : ""}`}>{label}{children}</label>;
export const angka = (s: string) => s.replace(/\D/g, "");
export const ribuan = (s: string) => (s ? Number(s).toLocaleString("id-ID") : "");

export const Gaya = () => <style>{GAYA}</style>;
const GAYA = `
.rk-kotak{position:relative;min-width:0;border-radius:26px;background:var(--cb-glass-2);box-shadow:inset 0 0 0 1px var(--cb-rim),var(--cb-shadow)}
.cb .cb-input:focus-visible{outline:none}
.rk-dalam{border-radius:20px;background:var(--cb-float);box-shadow:var(--cb-shadow-lift)}
.rk-bola{display:grid;flex:none;place-items:center;border-radius:50%;color:#fff}
.rk-hq{background:radial-gradient(circle at 30% 20%,#ff9d57,#d9500b 75%)}
.rk-ops{background:radial-gradient(circle at 30% 20%,#9a8cf5,#5a45cf 75%)}
.rk-untung{background:radial-gradient(circle at 30% 20%,#6cc983,#1d7a41 75%)}
.rk-stop{background:radial-gradient(circle at 30% 20%,#e4705a,#a93620 75%)}
.rk-mati{background:var(--cb-well);color:var(--cb-muted)}
.rk-karakter{position:relative;display:inline-grid;flex:none;place-items:center;overflow:hidden;border-radius:50%;box-shadow:0 2px 6px -1px rgba(17,18,17,.24),0 8px 18px -6px rgba(17,18,17,.2),inset 0 0 0 1px rgba(255,255,255,.16);background:radial-gradient(circle at 50% 45%,var(--k1) 0%,var(--k2) 45%,var(--k3) 78%,var(--k4) 100%)}
.rk-karakter::before{content:'';position:absolute;inset:0;background:radial-gradient(ellipse at 30% 24%,rgba(255,255,255,.62),rgba(255,255,255,.08) 50%,transparent 70%),radial-gradient(circle at 62% 68%,rgba(0,0,0,.2),transparent 55%)}
.rk-karakter svg{position:absolute;inset:0;width:100%;height:100%;opacity:.2;mix-blend-mode:overlay}
.rk-karakter>span{position:relative;display:flex;transform:translateY(-6%)}
.rk-karakter i{border-radius:99px;background:linear-gradient(135deg,#fff,#eeeeea);animation:rk-kedip 3.6s ease-in-out infinite}
.rk-karakter.is-kerja>span{animation:rk-lirik 1.8s ease-in-out infinite}
.rk-k-HQ{--k1:#b83c02;--k2:#d9540e;--k3:#f58a42;--k4:#ffd0a8}
.rk-k-FINANCE{--k1:#0f5a2d;--k2:#1d7a41;--k3:#55b56d;--k4:#c4ecca}
.rk-k-OPS{--k1:#3c2aa3;--k2:#5a45cf;--k3:#8d7eee;--k4:#d3ccff}
.rk-k-CREATIVE{--k1:#99204f;--k2:#c2366d;--k3:#e97ba5;--k4:#ffd3e2}
@keyframes rk-kedip{0%,92%,100%{transform:scaleY(1)}96%{transform:scaleY(.12)}}
@keyframes rk-lirik{0%,100%{transform:translate(-9%,-6%)}50%{transform:translate(9%,-6%)}}
.rk-hitung{display:grid;place-items:center;min-width:24px;height:24px;padding:0 7px;border-radius:99px;background:var(--cb-pill);color:var(--cb-on-pill);font-size:12px;font-weight:700}
.rk-poin{display:flex;align-items:center;gap:7px;padding:8px 12px;border-radius:12px;background:var(--cb-well);font-size:12.5px}
.rk-poin svg{flex:none}
.rk-lanjut{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;margin-bottom:-10px;padding:0 4px;color:var(--cb-muted);font-size:12.5px;text-align:left}
.rk-lanjut:hover span:last-child{text-decoration:underline;text-underline-offset:3px}
.rk-oranye,.rk-hijau{color:#17120d}
.rk-oranye{background:radial-gradient(120% 110% at 0 0,#ffd9c2,transparent 52%),linear-gradient(150deg,#ffa566,#ff8534)}
.rk-hijau{background:radial-gradient(120% 110% at 0 0,#e2f3b4,transparent 52%),linear-gradient(150deg,#8fd693,#55b96a)}
.rk-arah{display:inline-flex;flex:none;align-items:center;gap:5px;padding:3px 10px 3px 8px;border-radius:99px;font-size:12.5px;font-weight:700;white-space:nowrap;background:var(--cb-well);color:var(--cb-text)}
.rk-arah.is-naik{background:var(--cb-up-soft);color:var(--cb-up)}
.rk-arah.is-turun{background:var(--cb-down-soft);color:var(--cb-down)}
.rk-arah.is-terang{background:rgba(255,255,255,.9);color:#17120d}
.rk-arah.is-terang.is-naik{color:#1b6148}
.rk-arah.is-terang.is-turun{color:#a23620}
.rk-grafik{cursor:crosshair;touch-action:pan-y;border-radius:8px}
.rk-garisbidik{position:absolute;inset-block:0;width:1px;background:currentColor;opacity:.55;pointer-events:none}
.rk-titik{position:absolute;width:9px;height:9px;translate:-50% -50%;border-radius:50%;pointer-events:none}
.rk-petunjuk{position:absolute;bottom:calc(100% + 8px);z-index:30;display:grid;gap:6px;width:max-content;min-width:180px;max-width:min(260px,100vw - 48px);padding:11px 13px;border-radius:14px;background:var(--cb-float);color:var(--cb-text);box-shadow:var(--cb-shadow-pop),inset 0 0 0 1px var(--cb-line-2);font-size:12.5px;line-height:1.35;pointer-events:none}
.rk-petunjuk .rk-arah{justify-self:start}
.rk-petunjuk dl{display:grid;gap:3px}
.rk-petunjuk dl>div{display:flex;align-items:baseline;justify-content:space-between;gap:18px}
.rk-petunjuk dt{display:flex;align-items:center;gap:7px;color:var(--cb-muted)}
.rk-petunjuk dd{font-size:13.5px;font-weight:700}
.rk-petunjuk dt i{width:12px;border-top:2px solid var(--cb-text)}
.rk-petunjuk dt i.is-lalu{border-top:2px dashed var(--cb-muted)}
.rk-kolomgrafik{background:var(--cb-text);opacity:.62;transition:opacity .15s}
.rk-kolomgrafik.is-pilih{opacity:1}
.rk-rinci{display:grid;place-items:center;width:44px;height:44px;margin:-8px -8px -8px 0;border-radius:50%;background:rgba(255,255,255,.42);transition:background-color .2s}
.rk-rinci:hover{background:rgba(255,255,255,.75)}
.cb .rk-rinci:focus-visible{outline-color:#17120d}
.rk-garis{width:1.5px;height:8px;border-radius:2px;background:rgba(23,18,13,.34)}
.rk-garis.is-batas{height:12px;background:rgba(23,18,13,.8)}
.rk-garis.is-kini{width:3px;height:16px;background:#17120d}
.rk-lintasan{height:8px;overflow:hidden;border-radius:99px;background:var(--cb-well)}
.rk-lintasan i{display:block;height:100%;border-radius:99px;background:var(--cb-text)}
.rk-status{flex:none;padding:4px 11px;border-radius:99px;font-size:12.5px;font-weight:700;white-space:nowrap;background:var(--cb-up-soft);color:var(--cb-up)}
.rk-status.is-awas{background:var(--cb-warn-soft);color:var(--cb-warn)}
.rk-status.is-stop{background:var(--cb-down-soft);color:var(--cb-down)}
.rk-status.is-tunggu{background:var(--cb-well);color:var(--cb-text)}
.rk-tab{display:flex;gap:2px;max-width:100%;overflow-x:auto;padding:4px;border-radius:99px;background:var(--cb-well)}
.rk-tab button{display:flex;flex:1 0 auto;align-items:center;justify-content:center;gap:7px;min-height:38px;padding:0 16px;border-radius:99px;font-size:13.5px;font-weight:600;white-space:nowrap;color:var(--cb-muted);transition:background-color .2s,color .2s}
.rk-tab button[aria-selected=true]{background:var(--cb-float);color:var(--cb-text);box-shadow:var(--cb-shadow-lift)}
.rk-tab button:focus-visible{outline-offset:-3px}
.rk-tab span{font-size:12px;opacity:.75}
.rk-tanya{position:relative;z-index:20;flex:none;width:clamp(200px,17vw,290px);height:46px}
.rk-kolom{position:absolute;inset:0 0 auto auto;width:100%}
@media(max-width:1279.98px){.rk-tanya{width:46px}.rk-kolom{transition:width .28s cubic-bezier(.16,1,.3,1)}.rk-tanya:focus-within .rk-kolom{width:min(380px,calc(100vw - 86px))}.cb .rk-tanya:not(:focus-within) input{padding:0;color:transparent;cursor:pointer}.cb .rk-tanya:not(:focus-within) input::placeholder{color:transparent}.cb .rk-tanya kbd{display:none}}
.rk-tanya input{width:100%;height:46px;padding:0 72px 0 44px;border-radius:99px;background:var(--cb-float);box-shadow:inset 0 0 0 1px var(--cb-line);font-size:16px;color:var(--cb-text);transition:box-shadow .2s}
.rk-tanya:focus-within kbd{display:none}
.rk-tanya:focus-within input{padding-right:20px}
.rk-tanya input::placeholder,.rk-tulis textarea::placeholder{color:var(--cb-faint)}
.cb .rk-tanya input:focus{outline:none;box-shadow:inset 0 0 0 2px var(--cb-text)}
.rk-tanya kbd{position:absolute;right:12px;top:23px;translate:0 -50%;padding:3px 8px;border-radius:8px;background:var(--cb-well);color:var(--cb-muted);font:600 11px/1.4 inherit}
.rk-saran{display:flex;align-items:center;gap:11px;min-height:46px;padding:0 14px;border-radius:14px;cursor:pointer}
.rk-saran[aria-selected=true]{background:var(--cb-well)}
.rk-tulis{display:flex;align-items:flex-end;gap:8px;padding:8px 8px 8px 20px;border-radius:26px;background:var(--cb-float);box-shadow:inset 0 0 0 1px var(--cb-line-2),var(--cb-shadow-lift);transition:box-shadow .2s}
.rk-tulis:focus-within{box-shadow:inset 0 0 0 2px var(--cb-text),var(--cb-shadow-lift)}
.rk-tulis textarea{flex:1;min-width:0;max-height:140px;padding:10px 0;resize:none;border:0;background:transparent;font-size:16px;line-height:1.45;color:var(--cb-text);field-sizing:content}
.cb .rk-tulis textarea:focus-visible{outline:none}
.rk-kirim{display:grid;flex:none;place-items:center;width:44px;height:44px;border-radius:50%;background:var(--cb-pill);color:var(--cb-on-pill);transition:opacity .2s}
.rk-kirim:disabled{opacity:.35;cursor:default}
.rk-contoh{display:flex;width:100%;align-items:center;gap:12px;min-height:44px;padding:6px 12px;border-radius:14px;text-align:left;font-size:14.5px;color:var(--cb-muted);transition:background-color .15s,color .15s}
.rk-contoh:hover{background:var(--cb-well);color:var(--cb-text)}
.cb .cb-trace .text-foreground{color:var(--cb-text)}
.cb .cb-trace .text-foreground\\/80{color:color-mix(in srgb,var(--cb-text) 80%,transparent)}
.cb .cb-trace .text-foreground\\/85{color:color-mix(in srgb,var(--cb-text) 85%,transparent)}
.cb .cb-trace .text-foreground\\/90{color:color-mix(in srgb,var(--cb-text) 90%,transparent)}
.cb .cb-trace .text-muted-foreground{color:var(--cb-muted)}
.cb .cb-trace .text-muted-foreground\\/50{color:color-mix(in srgb,var(--cb-muted) 50%,transparent)}
.cb .cb-trace .text-muted-foreground\\/60{color:color-mix(in srgb,var(--cb-muted) 60%,transparent)}
.cb .cb-trace .text-muted-foreground\\/70{color:color-mix(in srgb,var(--cb-muted) 70%,transparent)}
.cb .cb-trace .text-muted-foreground\\/80{color:color-mix(in srgb,var(--cb-muted) 80%,transparent)}
.cb .cb-trace .bg-muted{background-color:var(--cb-line)}
.cb .cb-trace .bg-muted\\/30{background-color:color-mix(in srgb,var(--cb-line) 30%,transparent)}
.cb .cb-trace .bg-muted\\/40{background-color:color-mix(in srgb,var(--cb-line) 40%,transparent)}
.cb .cb-trace .bg-muted\\/70{background-color:color-mix(in srgb,var(--cb-line) 70%,transparent)}
.cb .cb-trace .border-border{border-color:var(--cb-line-2)}
.cb .cb-trace .border-border\\/60{border-color:color-mix(in srgb,var(--cb-line-2) 60%,transparent)}
.cb .cb-trace .border-border\\/70{border-color:color-mix(in srgb,var(--cb-line-2) 70%,transparent)}
.cb .cb-trace .bg-card{background-color:var(--cb-surface)}
.cb .cb-trace .bg-background{background-color:var(--cb-float)}
.cb .cb-trace .bg-foreground\\/80{background-color:color-mix(in srgb,var(--cb-text) 80%,transparent)}
.cb .cb-trace .hover\\:text-foreground:hover{color:var(--cb-text)}
.cb .cb-trace .group\\/chip:hover .group-hover\\/chip\\:text-foreground{color:var(--cb-text)}
.cb .cb-trace .group\\/chip:hover .group-hover\\/chip\\:bg-muted{background-color:var(--cb-line-2)}
.cb .cb-trace .animate-spin{border-color:var(--cb-line-2);border-top-color:var(--cb-text)}
.cb .cb-trace{--color-foreground:var(--cb-text);--color-muted-foreground:var(--cb-muted)}
.cb .cb-trace .whitespace-pre{white-space:pre-wrap;overflow-wrap:anywhere}
.rk-akun{display:flex;align-items:center;gap:9px;height:46px;padding:4px 16px 4px 4px;border-radius:99px;background:var(--cb-float);box-shadow:inset 0 0 0 1px var(--cb-line);font-size:14px;font-weight:600}
.rk-foto{display:grid;place-items:center;flex:none;width:38px;height:38px;border-radius:50%;background:#dbe7ff;color:#173a8a;font-size:13px;font-weight:700}
.rk-foto[data-peran=STAFF]{background:#ffe3cc;color:#8a3d00}
@media(max-width:639.98px),(min-width:1024px) and (max-width:1199.98px){.rk-akun{padding-right:4px}}
.cb{--rk-seri-1:#257de0;--rk-seri-2:#f47230;--rk-seri-3:#00b894;--rk-seri-4:#f2a600;--rk-lain:#8b949b}
.cb[data-theme=dark]{--rk-seri-1:#338ced;--rk-seri-2:#e76624;--rk-seri-3:#00a888;--rk-seri-4:#d28e05;--rk-lain:#7d858b}
.rk-cakap{display:flex;align-items:center;gap:2px;padding-right:4px;border-radius:14px;transition:background-color .15s}
.rk-cakap:hover{background:var(--cb-well)}
.rk-cakap[data-aktif=true]{background:var(--cb-well);font-weight:600}
.rk-cakap>button:first-child{display:flex;flex:1;min-width:0;align-items:center;gap:9px;min-height:46px;padding:0 6px 0 12px;border-radius:14px;text-align:left;font-size:14.5px}
.rk-konfirmasi{width:min(420px,calc(100vw - 32px));max-width:none;margin:auto;padding:0;border:0;border-radius:26px;background:var(--cb-float);color:var(--cb-text);box-shadow:var(--cb-shadow-pop);opacity:0;transform:scale(.97);transition:opacity .2s,transform .2s,display .2s allow-discrete,overlay .2s allow-discrete}
.rk-konfirmasi[open]{opacity:1;transform:none}
@starting-style{.rk-konfirmasi[open]{opacity:0;transform:scale(.97)}}
.rk-konfirmasi::backdrop{background:rgba(12,12,12,.42)}
.rk-menu{display:flex;width:100%;height:100%;min-height:128px;flex-direction:column;align-items:flex-start;gap:14px;padding:16px;border-radius:22px;text-align:left;background:var(--cb-float);box-shadow:var(--cb-shadow-lift);transition:box-shadow .2s,transform .2s}
.rk-menu:active:not(:disabled){transform:scale(.98)}
.rk-menu.is-pilih{box-shadow:inset 0 0 0 2px var(--cb-text)}
.rk-menu:disabled{background:var(--cb-well);box-shadow:none;cursor:default}
.rk-jawab *{font-size:15px;line-height:1.6;overflow-wrap:anywhere}
@keyframes rk-muncul{from{opacity:0;transform:translateY(8px)}}
.rk-muncul{animation:rk-muncul .4s cubic-bezier(.16,1,.3,1)}
.rk-baris{display:flex;width:100%;align-items:center;gap:12px;padding:12px;border-radius:18px;text-align:left;transition:background-color .15s,box-shadow .15s}
.rk-baris:hover{background:var(--cb-well)}
.rk-baris[aria-current=true]{background:var(--cb-float);box-shadow:inset 0 0 0 1.5px var(--cb-text)}
.rk-baris:focus-visible,.rk-contoh:focus-visible{outline-offset:-2px}
.rk-pilihan{display:flex;width:100%;align-items:center;gap:14px;padding:16px;border-radius:20px;text-align:left;background:var(--cb-float);box-shadow:inset 0 0 0 1px var(--cb-line-2);transition:box-shadow .2s}
.rk-pilihan:hover{box-shadow:inset 0 0 0 1.5px var(--cb-text)}
.rk-opsi{position:relative;display:inline-flex;align-items:center;min-height:44px;padding:0 16px;border-radius:99px;background:var(--cb-glass-2);box-shadow:inset 0 0 0 1px var(--cb-line-2);font-weight:600;cursor:pointer;transition:background-color .2s,color .2s}
.rk-opsi input{position:absolute;opacity:0;pointer-events:none}
.rk-opsi:has(:checked){background:var(--cb-pill);color:var(--cb-on-pill);box-shadow:none}
.rk-opsi:has(:focus-visible){outline:2px solid var(--cb-text);outline-offset:2px}
.rk-saklar{position:relative;flex:none;width:52px;height:44px}
.rk-saklar::before{content:'';position:absolute;inset:7px 0;border-radius:99px;background:var(--cb-line-2);transition:background-color .2s}
.rk-saklar i{position:absolute;left:3px;top:10px;width:24px;height:24px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.25);transition:transform .25s cubic-bezier(.16,1,.3,1)}
.rk-saklar[aria-checked=true]::before{background:#1d7a41}
.rk-saklar[aria-checked=true] i{transform:translateX(22px)}
.rk-poster button{height:44px;border-radius:99px;font-weight:600}
.rk-sukses{display:grid;place-items:center;width:76px;height:76px;border-radius:50%;background:#167a45;color:#fff;box-shadow:0 0 0 10px var(--cb-up-soft)}
.rk-panel{position:fixed;inset:12px 12px 12px auto;width:min(480px,calc(100vw - 24px));height:calc(100dvh - 24px);max-width:none;max-height:none;margin:0;padding:0;overflow:hidden;border:0;border-radius:28px;background:var(--cb-float);color:var(--cb-text);box-shadow:var(--cb-shadow-pop);opacity:0;transform:translateX(40px);transition:opacity .25s,transform .35s cubic-bezier(.16,1,.3,1),display .35s allow-discrete,overlay .35s allow-discrete}
.rk-panel[open]{opacity:1;transform:none}
.rk-panel::backdrop{background:rgba(12,14,16,.34);opacity:0;transition:opacity .25s,display .35s allow-discrete,overlay .35s allow-discrete}
.rk-panel[open]::backdrop{opacity:1}
@starting-style{.rk-panel[open]{opacity:0;transform:translateX(40px)}.rk-panel[open]::backdrop{opacity:0}}
@media(prefers-reduced-motion:reduce){.rk-panel,.rk-panel::backdrop,.rk-kolom{transition:none}.rk-karakter i,.rk-karakter.is-kerja>span,.rk-muncul{animation:none}.rk-konfirmasi{transition:none}}
`;
