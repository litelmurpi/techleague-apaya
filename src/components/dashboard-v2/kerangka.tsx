"use client";
// Rangka dashboard v2. Dasar tampilannya template Corbel (Code and Chill); isinya milik AI Headquarters.
/* eslint-disable react-hooks/set-state-in-effect, react-hooks/refs */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, MotionConfig, animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { Bell, ChartColumn, Check, ClipboardList, Clock, Mail, LayoutGrid, MessageSquare, Moon, MoreHorizontal, Package, Plus, Settings, ShoppingBasket, ShoppingCart, Store, Sun, Users, X, Zap, type LucideIcon } from "lucide-react";

import { GantiAkun } from "./akun";
import { KasirView } from "./kasir-view";
import { KabarView, LaporanView } from "./laporan-view";
import { kabarBaru } from "./operasional";
import { StokView } from "./stok-view";
import { TugasStafView } from "./tugas-staf-view";
import { PanelRingkasan, RingkasanView, TanyaHQ } from "./ringkasan-view";
import { useCeritaDemo } from "./demo";
import { Gaya, type Panel } from "./bagian";
import { TugasHalaman } from "./tugas-view";
import { ChatView } from "./chat-view";
import { PersetujuanView } from "./persetujuan-view";
import { PromoView } from "./promo-view";
import { DataView } from "./data-view";
import { RiwayatView } from "./riwayat-view";
import { useAutomationScheduler } from "./mesin/workspace-store";
import { pintu, useKedai } from "./pintu";

type Palet = "mono" | "pastel" | "ocean" | "sage";
type Tema = "light" | "dark";

/* ── motion vocabulary: things arrive fast and settle long ─────────────── */
const EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];
const IN_OUT: [number, number, number, number] = [0.65, 0, 0.35, 1];
/* calm: no overshoot anywhere */
const BACK: [number, number, number, number] = [0.22, 1, 0.36, 1];
const initialsOf = (name: string) =>
  name.replace(/&/g, "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join("");

const OWNER = "Rina Pratama";

interface Member { initials: string; name: string; hue: number }

/* =========================================================================
   Styles: tokens per palette and theme, the tiles, a few keyframes.
   ========================================================================= */
const STYLE = `
.cb{
  --cb-glass:rgba(255,255,255,.5);--cb-glass-2:rgba(255,255,255,.66);--cb-glass-3:rgba(255,255,255,.86);--cb-rim:rgba(255,255,255,.82);
  --cb-float:#fbfcfd;--cb-surface:#fbfcfd;
  --cb-well:rgba(20,32,42,.06);--cb-line:rgba(20,32,42,.09);--cb-line-2:rgba(20,32,42,.16);
  --cb-shadow:0 1px 0 rgba(255,255,255,.7) inset,0 24px 48px -30px rgba(28,60,82,.3);
  --cb-shadow-lift:0 1px 2px rgba(20,32,42,.05),0 14px 30px -16px rgba(28,60,82,.3);
  --cb-shadow-pop:0 24px 60px -18px rgba(20,40,56,.34),0 2px 6px rgba(20,40,56,.08);
  --cb-text:#14202a;--cb-muted:#4c5a65;--cb-faint:#5f6d78;
  --cb-primary:#2a6f9a;
  --cb-pill:#14202a;--cb-on-pill:#f3f7f8;--cb-dock:#14202a;--cb-on-dock:#f3f7f8;
  --cb-sky:#a9d2f1;--cb-mint:#a7e1ca;--cb-coral:#f6b4a3;--cb-sat:1;
  --cb-hatch:rgba(42,111,154,.22);--cb-hatch-bg:rgba(42,111,154,.05);
  --cb-up:#22735c;--cb-up-soft:#d5eee4;--cb-down:#b1412a;--cb-down-soft:#f8e1da;
  --cb-warn:#85580a;--cb-warn-soft:#f5ead2;
  --background:var(--cb-bg);--foreground:var(--cb-text);--muted-foreground:var(--cb-muted);--border:var(--cb-line);--card:var(--cb-float);
  color-scheme:light;color:var(--cb-text);background:var(--cb-bg);
  font-family:var(--font-urbanist,'Urbanist'),'Urbanist','Avenir Next','Avenir','Segoe UI Variable Display','Segoe UI','Helvetica Neue',ui-sans-serif,system-ui,-apple-system,sans-serif;
  font-size:14px;font-weight:500;line-height:1.45;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;
}
.cb[data-theme="dark"]{
  --cb-bg:#0c1216;--cb-mesh-a:rgba(70,140,200,.32);--cb-mesh-b:rgba(46,160,128,.24);--cb-mesh-c:rgba(230,120,95,.15);
  --cb-glass:rgba(255,255,255,.05);--cb-glass-2:rgba(255,255,255,.085);--cb-glass-3:#1d272e;--cb-rim:rgba(255,255,255,.075);
  --cb-float:#1a242b;--cb-surface:#172129;
  --cb-well:rgba(255,255,255,.065);--cb-line:rgba(255,255,255,.085);--cb-line-2:rgba(255,255,255,.16);
  --cb-shadow:0 1px 0 rgba(255,255,255,.05) inset,0 24px 48px -30px rgba(0,0,0,.7);
  --cb-shadow-lift:0 1px 2px rgba(0,0,0,.3),0 14px 32px -16px rgba(0,0,0,.75);
  --cb-shadow-pop:0 24px 60px -18px rgba(0,0,0,.7),0 0 0 1px rgba(255,255,255,.08);
  --cb-text:#e8eef1;--cb-muted:#a7b3bb;--cb-faint:#8d9aa3;
  --cb-primary:#79b6e3;
  --cb-pill:#e8eef1;--cb-on-pill:#0f171c;--cb-dock:rgba(255,255,255,.08);--cb-on-dock:#e8eef1;
  --cb-hatch:rgba(140,195,235,.26);--cb-hatch-bg:rgba(140,195,235,.06);
  --cb-up:#6fd3b0;--cb-up-soft:rgba(111,211,176,.13);--cb-down:#f2937c;--cb-down-soft:rgba(242,147,124,.13);
  --cb-warn:#e8bd62;--cb-warn-soft:rgba(232,189,98,.13);
  color-scheme:dark;
}
.cb[data-palette="mono"]{
  --cb-bg:#efefed;--cb-mesh-a:#e1e1de;--cb-mesh-b:#f9f9f7;--cb-mesh-c:#e6e6e3;
  --cb-glass:rgba(255,255,255,.64);--cb-glass-2:rgba(255,255,255,.78);--cb-glass-3:rgba(255,255,255,.94);--cb-rim:rgba(255,255,255,.92);
  --cb-float:#fcfcfb;--cb-surface:#fcfcfb;
  --cb-well:rgba(17,17,17,.06);--cb-line:rgba(17,17,17,.09);--cb-line-2:rgba(17,17,17,.17);
  --cb-shadow:0 1px 0 rgba(255,255,255,.8) inset,0 22px 44px -30px rgba(0,0,0,.22);
  --cb-text:#121212;--cb-muted:#4f4f4c;--cb-faint:#636360;
  --cb-primary:#121212;
  --cb-pill:#121212;--cb-on-pill:#f6f6f4;--cb-dock:#121212;--cb-on-dock:#f6f6f4;
  --cb-sky:#121212;--cb-mint:#ffffff;--cb-coral:#d2d2cd;
  --cb-hatch:rgba(0,0,0,.16);--cb-hatch-bg:rgba(0,0,0,.035);--cb-sat:0;
}
.cb[data-palette="mono"][data-theme="dark"]{
  --cb-bg:#0b0b0b;--cb-mesh-a:rgba(255,255,255,.05);--cb-mesh-b:rgba(255,255,255,.025);--cb-mesh-c:rgba(255,255,255,.035);
  --cb-glass:rgba(255,255,255,.045);--cb-glass-2:rgba(255,255,255,.08);--cb-glass-3:#202020;--cb-rim:rgba(255,255,255,.075);
  --cb-float:#1a1a1a;--cb-surface:#161616;
  --cb-well:rgba(255,255,255,.065);--cb-line:rgba(255,255,255,.085);--cb-line-2:rgba(255,255,255,.16);
  --cb-shadow:0 1px 0 rgba(255,255,255,.05) inset,0 24px 48px -30px rgba(0,0,0,.8);
  --cb-text:#ededeb;--cb-muted:#a9a9a5;--cb-faint:#8e8e8a;
  --cb-primary:#ededeb;
  --cb-pill:#ededeb;--cb-on-pill:#111111;--cb-dock:rgba(255,255,255,.08);--cb-on-dock:#ededeb;
  --cb-sky:#f0f0ee;--cb-mint:#d6d6d2;--cb-coral:#ababa6;
  --cb-hatch:rgba(255,255,255,.2);--cb-hatch-bg:rgba(255,255,255,.04);
}
.cb[data-palette="ocean"]{
  --cb-bg:#e4ebf0;--cb-mesh-a:#b4d3ef;--cb-mesh-b:#b6e2e6;--cb-mesh-c:#cfe0f3;
  --cb-sky:#9fcbef;--cb-mint:#9fdce0;--cb-coral:#8fc6d6;
}
.cb[data-palette="ocean"][data-theme="dark"]{
  --cb-bg:#0a1118;--cb-mesh-a:rgba(60,130,200,.34);--cb-mesh-b:rgba(40,160,170,.24);--cb-mesh-c:rgba(90,140,210,.16);
}
.cb[data-palette="sage"]{
  --cb-bg:#e9ebe4;--cb-mesh-a:#cfe3c8;--cb-mesh-b:#e6e2c6;--cb-mesh-c:#c9e2d6;
  --cb-primary:#2f6b4f;
  --cb-sky:#bfe0c4;--cb-mint:#a9dcc6;--cb-coral:#e9c9a7;
  --cb-hatch:rgba(47,107,79,.22);--cb-hatch-bg:rgba(47,107,79,.05);
}
.cb[data-palette="sage"][data-theme="dark"]{
  --cb-bg:#0c120f;--cb-mesh-a:rgba(80,160,110,.28);--cb-mesh-b:rgba(200,180,90,.14);--cb-mesh-c:rgba(60,150,130,.2);
  --cb-primary:#8fd1ad;
  --cb-hatch:rgba(150,215,175,.26);--cb-hatch-bg:rgba(150,215,175,.06);
}
@layer components{
.cb *,.cb *::before,.cb *::after{box-sizing:border-box}
.cb button{cursor:pointer}
.cb :focus-visible{outline:2px solid var(--cb-text);outline-offset:2px}
.cb ::selection{background:var(--cb-sky);color:#14202a}
.cb-muted{color:var(--cb-muted)}.cb-faint{color:var(--cb-faint)}
.cb-pane{position:relative;min-width:0;border-radius:22px;background:var(--cb-glass);box-shadow:inset 0 0 0 1px var(--cb-rim),var(--cb-shadow)}
.cb-float{background:var(--cb-float);box-shadow:var(--cb-shadow-pop),inset 0 0 0 1px var(--cb-line)}
.cb-well{background:var(--cb-well)}
.cb-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:40px;padding:0 16px;border-radius:999px;background:var(--cb-glass-2);box-shadow:inset 0 0 0 1px var(--cb-line-2);font-weight:600;font-size:13.5px;white-space:nowrap;transition:background-color .2s,color .2s}
.cb-btn:hover{background:var(--cb-glass-3)}
.cb-btn-ink{background:var(--cb-pill);color:var(--cb-on-pill);box-shadow:none}
.cb-btn-ink:hover{background:color-mix(in srgb,var(--cb-pill) 84%,var(--cb-primary))}
.cb-btn-ghost{background:transparent;box-shadow:none;color:var(--cb-muted)}
.cb-btn-ghost:hover{background:var(--cb-well);color:var(--cb-text)}
.cb-btn-sm{height:34px;padding:0 13px;font-size:12.5px}
.cb-input{width:100%;height:40px;padding:0 14px;border:0;border-radius:14px;background:var(--cb-glass-2);box-shadow:inset 0 0 0 1px var(--cb-line-2);color:var(--cb-text);font:inherit;transition:box-shadow .2s}
.cb-input::placeholder{color:var(--cb-faint)}
.cb-input:focus{outline:none;box-shadow:inset 0 0 0 1.5px var(--cb-text)}
.cb-av{display:inline-grid;place-items:center;flex:none;border-radius:50%;font-weight:700;letter-spacing:.02em;
  background:hsl(var(--h) calc(62% * var(--cb-sat)) 88%);color:hsl(var(--h) calc(45% * var(--cb-sat)) 24%)}
.cb[data-theme="dark"] .cb-av{background:hsl(var(--h) calc(32% * var(--cb-sat)) 28%);color:hsl(var(--h) calc(80% * var(--cb-sat)) 88%)}
.cb-hatch{background:repeating-linear-gradient(-45deg,var(--cb-hatch) 0 2px,transparent 2px 7px),var(--cb-hatch-bg)}
.cb-mesh i{position:absolute;border-radius:50%;filter:blur(60px);opacity:.95}
.cb-mesh i:nth-child(1){width:62vmax;height:62vmax;left:-18vmax;top:-24vmax;background:radial-gradient(closest-side,var(--cb-mesh-a),transparent);animation:cb-drift-a 26s ease-in-out infinite alternate}
.cb-mesh i:nth-child(2){width:70vmax;height:70vmax;right:-24vmax;bottom:-30vmax;background:radial-gradient(closest-side,var(--cb-mesh-b),transparent);animation:cb-drift-b 32s ease-in-out infinite alternate}
.cb-mesh i:nth-child(3){width:46vmax;height:46vmax;right:8vmax;top:-16vmax;background:radial-gradient(closest-side,var(--cb-mesh-c),transparent);animation:cb-drift-c 22s ease-in-out infinite alternate}
@keyframes cb-drift-a{to{transform:translate3d(8vmax,6vmax,0) scale(1.08)}}
@keyframes cb-drift-b{to{transform:translate3d(-7vmax,-5vmax,0) scale(1.1)}}
@keyframes cb-drift-c{to{transform:translate3d(-6vmax,7vmax,0) scale(.92)}}
.cb-dock-btn{position:relative;display:grid;place-items:center;width:44px;height:44px;border-radius:50%;opacity:.74;transition:opacity .2s,background-color .2s}
.cb-dock-btn:hover,.cb-dock-btn:focus-visible,.cb-dock-btn[aria-current="page"],.cb-dock-btn[aria-expanded="true"]{opacity:1;background:rgba(255,255,255,.13)}
.cb-dock-btn:focus-visible{outline-color:var(--cb-on-dock)}
.cb-dock-btn[aria-current="page"]::after{content:'';position:absolute;right:3px;top:50%;width:5px;height:5px;margin-top:-2.5px;border-radius:50%;background:var(--cb-mint)}
.cb[data-palette="mono"]:not([data-theme="dark"]) .cb-dock-btn[aria-current="page"]::after{background:#fff}
.cb-tipr{position:absolute;left:calc(100% + 14px);top:50%;translate:0 -50%;padding:6px 10px;border-radius:10px;background:var(--cb-float);color:var(--cb-text);box-shadow:var(--cb-shadow-pop);font-size:12.5px;font-weight:600;white-space:nowrap;pointer-events:none;opacity:0;transition:opacity .18s}
.cb-dock-btn:hover .cb-tipr,.cb-dock-btn:focus-visible .cb-tipr{opacity:1}
@media (max-width:1023.98px){
  .cb-dock-btn[aria-current="page"]::after{right:auto;left:50%;top:auto;bottom:3px;margin:0 0 0 -2.5px}
  .cb-tipr{display:none}
}
.cb-trace{--background:var(--cb-surface);--foreground:var(--cb-text);--card:var(--cb-surface);--muted:var(--cb-well);--muted-foreground:var(--cb-muted);--border:var(--cb-line-2);--ring:var(--cb-primary);
  --color-background:var(--background);--color-foreground:var(--foreground);--color-card:var(--card);--color-muted:var(--muted);--color-muted-foreground:var(--muted-foreground);--color-border:var(--border);min-width:0;color:var(--cb-text)}
.cb-trace .stroke-neutral-300{stroke:var(--cb-line-2)}
.cb-trace .stroke-rose-300{stroke:var(--cb-down)}
.cb-trace .text-rose-600{color:var(--cb-down)}
.cb-trace .grid{transition-property:grid-template-rows,opacity,visibility}
.cb-trace .grid-rows-\[0fr\]{visibility:hidden}
.cb-trace.is-live [style*="agent-row-in"]{animation-delay:0ms !important}
.cb-trace:not(.is-live) [style*="agent-row-in"]{animation:none !important}
.cb-scroll{scrollbar-width:thin;scrollbar-color:var(--cb-line-2) transparent}
.cb-noscroll{scrollbar-width:none}.cb-noscroll::-webkit-scrollbar{display:none}

 .cb select option{background:var(--cb-float);color:var(--cb-text)}

.cb-dock-btn[data-on="true"]{opacity:1;background:rgba(255,255,255,.13)}
.cb-dock-btn[data-on="true"]::after{content:'';position:absolute;left:50%;bottom:3px;width:5px;height:5px;margin-left:-2.5px;border-radius:50%;background:var(--cb-mint)}
.cb[data-palette="mono"]:not([data-theme="dark"]) .cb-dock-btn[data-on="true"]::after{background:#fff}
@media (prefers-reduced-motion:reduce){.cb-mesh i{animation:none}}
::view-transition-old(root),::view-transition-new(root){animation:none;mix-blend-mode:normal}
}
`;

/* =========================================================================
   Small pieces
   ========================================================================= */
function Logo({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d="M4.5 3.5h15v4.2h-4.6v4.4h-4.4v4.4H6.6v4h-2.1z" fill="currentColor" />
    </svg>
  );
}

function Avatar({ m, size }: { m: Member; size: number }) {
  return (
    <span
      className="cb-av"
      style={{ ["--h" as string]: String(m.hue), width: size, height: size, fontSize: size <= 28 ? 11 : 12 } as CSSProperties}
      aria-hidden="true"
    >
      {m.initials}
    </span>
  );
}

/** Equal-column segmented control: the pill only ever moves on x. */
function Segmented<T extends string>({ items, value, onChange, label, tabs = false }: {
  items: { id: T; label: string }[]; value: T; onChange: (v: T) => void; label: string; tabs?: boolean;
}) {
  const i = Math.max(0, items.findIndex((x) => x.id === value));
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const n = (i + (e.key === "ArrowRight" ? 1 : items.length - 1)) % items.length;
    const next = items[n];
    if (!next) return;
    onChange(next.id);
    const btn = e.currentTarget.querySelectorAll("button")[n];
    btn?.focus();
  };
  return (
    <div
      role={tabs ? "tablist" : "group"}
      aria-label={label}
      onKeyDown={onKey}
      className="cb-well relative inline-grid auto-cols-fr grid-flow-col rounded-full p-[3px]"
    >
      <span className="pointer-events-none absolute inset-y-[3px] left-[3px]" style={{ width: `calc((100% - 6px) / ${items.length})` }} aria-hidden="true">
        <motion.span
          className="block h-full rounded-full bg-[var(--cb-glass-3)] shadow-[0_2px_8px_rgba(20,40,56,.1)] [.cb[data-theme=dark]_&]:bg-white/15"
          initial={false}
          animate={{ x: `${i * 100}%` }}
          transition={{ duration: 0.5, ease: EXPO }}
        />
      </span>
      {items.map((it) => {
        const on = it.id === value;
        return (
          <button
            key={it.id}
            type="button"
            role={tabs ? "tab" : undefined}
            aria-selected={tabs ? on : undefined}
            aria-pressed={tabs ? undefined : on}
            tabIndex={tabs && !on ? -1 : 0}
            onClick={() => onChange(it.id)}
            className={`relative z-[1] inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-semibold transition-colors h-8 px-3.5 text-[12.5px] ${on ? "" : "cb-muted hover:text-[var(--cb-text)]"}`}
          >
            {it.label}
          </button>
        );
      })}
    </div>
  );
}

/** Tabs with a pill whose two edges travel on their own: it stretches toward
    the new tab, never scales, and the label turns light exactly at its edge. */
interface PillItem<T extends string> {
  id: T;
  label: string;
  count?: number;
}

function PillTabs<T extends string>({ items, value, onSelect, label, variant }: {
  items: PillItem<T>[]; value: T | null; onSelect: (v: T) => void; label: string; variant: "ink" | "glass";
}) {
  const track = useRef<HTMLDivElement>(null);
  const l = useMotionValue(0);
  const r = useMotionValue(0);
  const t = useMotionValue(0);
  const b = useMotionValue(0);
  const op = useMotionValue(0);
  const clip = useTransform([l, r, t, b], ([a, c, d, e]) => `inset(${d}px ${c}px ${e}px ${a}px round 999px)`);
  const prev = useRef<[number, number] | null>(null);
  const reduce = useReducedMotion();
  const place = useCallback((animated: boolean) => {
    const box = track.current;
    if (!box) return;
    const el = value ? box.querySelector<HTMLElement>(`[data-tab="${value}"]`) : null;
    if (!el || !el.offsetWidth) { animate(op, 0, { duration: 0.2 }); prev.current = null; return; }
    const W = box.scrollWidth, H = box.offsetHeight;
    const L0 = el.offsetLeft, R0 = W - (el.offsetLeft + el.offsetWidth);
    t.set(el.offsetTop); b.set(H - (el.offsetTop + el.offsetHeight));
    const p = prev.current;
    prev.current = [L0, R0];
    if (!animated || reduce || !p) { l.set(L0); r.set(R0); animate(op, 1, { duration: p || !animated ? 0 : 0.25 }); return; }
    animate(op, 1, { duration: 0.2 });
    const right = L0 > p[0];
    animate(l, L0, { duration: right ? 0.55 : 0.36, ease: right ? IN_OUT : [0.22, 1, 0.36, 1] });
    animate(r, R0, { duration: right ? 0.36 : 0.55, ease: right ? [0.22, 1, 0.36, 1] : IN_OUT });
  }, [value, reduce, l, r, t, b, op]);
  useLayoutEffect(() => { place(true); }, [place]);
  useEffect(() => {
    const box = track.current;
    if (!box) return;
    const ro = new ResizeObserver(() => place(false));
    ro.observe(box);
    return () => ro.disconnect();
  }, [place]);
  const ink = variant === "ink";
  const labelRow = (copy: boolean) =>
    items.map((it) => {
      const on = it.id === value;
      const inner = (
        <>
          {it.label}
          {it.count ? (
            <span className={`min-w-5 rounded-full px-1.5 text-center text-[11px] font-bold leading-4 ${copy ? (ink ? "bg-white/20 [.cb[data-theme=dark]_&]:bg-black/15" : "cb-well") : "cb-well"}`}>{it.count}</span>
          ) : null}
        </>
      );
      const cls = `inline-flex items-center gap-1.5 whitespace-nowrap rounded-full font-semibold ${ink ? "px-4 py-2.5 text-[13.5px]" : "px-[15px] py-2 text-[13.5px]"}`;
      return copy ? (
        <span key={it.id} className={cls}>{inner}</span>
      ) : (
        <button
          key={it.id}
          type="button"
          data-tab={it.id}
          aria-current={on ? "page" : undefined}
          onClick={() => onSelect(it.id)}
          className={`${cls} relative z-[1] transition-colors ${ink ? (on ? "" : "hover:bg-[var(--cb-well)]") : on ? "" : "cb-muted hover:text-[var(--cb-text)]"}`}
        >
          {inner}
        </button>
      );
    });
  return (
    <nav aria-label={label} className={`cb-noscroll min-w-0 max-w-full overflow-x-auto rounded-full ${ink ? "bg-[var(--cb-glass)] shadow-[inset_0_0_0_1px_var(--cb-rim)]" : "bg-[var(--cb-glass)] shadow-[inset_0_0_0_1px_var(--cb-rim),var(--cb-shadow)] backdrop-blur-md"}`}>
      <div ref={track} className="relative flex w-max gap-0.5 p-1">
        {labelRow(false)}
        <motion.span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 z-[2] flex gap-0.5 p-1 ${ink ? "bg-[var(--cb-pill)] text-[var(--cb-on-pill)]" : "bg-[var(--cb-glass-3)] [.cb[data-theme=dark]_&]:bg-white/15"}`}
          style={{ clipPath: clip, opacity: op }}
        >
          {labelRow(true)}
        </motion.span>
      </div>
    </nav>
  );
}

/** Letters ride up out of a per-word mask. */
function RiseTitle({ text }: { text: string }) {
  const words = text.split(" ");
  let n = 0;
  return (
    <h1 aria-label={text} className="whitespace-nowrap text-[28px] font-semibold leading-[1.04] tracking-[-0.025em] lg:text-[clamp(28px,2.4vw,38px)]">
      {words.map((w, wi) => (
        <span key={`${text}-${wi}`} aria-hidden="true">
          <span className="inline-block overflow-hidden pb-[.08em] align-top -mb-[.08em]">
            {[...w].map((c, ci) => {
              const d = n++ * 0.02;
              return (
                <motion.span key={ci} className="inline-block" initial={{ y: "110%" }} animate={{ y: 0 }} transition={{ duration: 0.8, ease: EXPO, delay: d }}>
                  {c}
                </motion.span>
              );
            })}
          </span>
          {wi < words.length - 1 ? " " : null}
        </span>
      ))}
    </h1>
  );
}

/* =========================================================================
   Settings: the template's own page. Profile with Appearance (theme and the
   four palettes, applied at once), Store, Notifications and Team. Profile,
   Store and Notifications edit a draft; a save bar rises with Save and
   Discard. Appearance and Team act straight away.
   ========================================================================= */
type SetTab = "profile" | "store" | "notifications" | "team";
const SET_TABS: { id: SetTab; label: string }[] = [
  { id: "profile", label: "Profil" },
  { id: "store", label: "Outlet" },
  { id: "notifications", label: "Notifikasi" },
  { id: "team", label: "Tim" },
];
type NotifyKey = "orders" | "stock" | "messages" | "weekly" | "marketing";
const NOTIFY: { id: NotifyKey; label: string; desc: string }[] = [
  { id: "stock", label: "Stok Kritis", desc: "Saat bahan baku turun di bawah batas minimum restok." },
  { id: "orders", label: "Draf PO", desc: "Setiap draf PO dari Agen Ops yang menunggu persetujuan owner." },
  { id: "weekly", label: "Laporan Harian", desc: "Omzet, margin dan stok, setiap hari pukul 22.30 WIB." },
  { id: "messages", label: "Evaluasi Promo", desc: "Ringkasan hasil promo setelah periode promo selesai." },
  { id: "marketing", label: "Kabar AI Headquarters", desc: "Fitur dan tips baru, sekitar sebulan sekali." },
];
const ZONES: [string, string][] = [
  ["Asia/Jakarta", "WIB, Jakarta"], ["Asia/Makassar", "WITA, Makassar"], ["Asia/Jayapura", "WIT, Jayapura"],
];
const ROLES = ["Manajer Outlet", "Barista", "Kasir", "Ops", "Finance", "Viewer"];
/** The palettes on offer; each swatch shows its four tile colours. */
const PALETTE_OPTS: { id: Palet; label: string; sw: string[] }[] = [
  { id: "mono", label: "Mono", sw: ["#121212", "#ffffff", "#e2e2de", "#a6a6a1"] },
  { id: "pastel", label: "Pastel", sw: ["#a9d2f1", "#a7e1ca", "#f1e08f", "#f6b4a3"] },
  { id: "ocean", label: "Ocean", sw: ["#173f5f", "#9fcbef", "#9fdce0", "#8fc6d6"] },
  { id: "sage", label: "Sage", sw: ["#234a3a", "#bfe0c4", "#ece2a8", "#e9c9a7"] },
];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CALM: [number, number, number, number] = [0.22, 1, 0.36, 1];

interface Shop { street: string; city: string; hours: string }
interface SetDraft {
  name: string; email: string; store: string; currency: string; timezone: string;
  notify: Record<NotifyKey, boolean>;
  shops: { main: Shop; harbor: Shop };
}
interface Mate { name: string; email: string; role: string; hue: number; pending?: boolean }

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative inline-flex h-7 w-12 flex-none items-center rounded-full p-[3px] transition-colors duration-300 ${on ? "bg-[var(--cb-pill)]" : "bg-[var(--cb-line-2)]"}`}
    >
      <motion.span
        aria-hidden="true"
        className={`block h-[22px] w-[22px] rounded-full shadow-[0_1px_3px_rgba(0,0,0,.2)] ${on ? "bg-[var(--cb-on-pill)]" : "bg-white"}`}
        initial={false}
        animate={{ x: on ? 20 : 0 }}
        transition={{ duration: 0.4, ease: CALM }}
      />
    </button>
  );
}

function Field({ label, children, hint, err, wide = false }: { label: string; children: ReactNode; hint?: string; err?: string | null; wide?: boolean }) {
  return (
    <label className={`grid min-w-0 gap-1.5 ${wide ? "sm:col-span-2" : ""}`}>
      <span className="cb-muted text-[12.5px] font-semibold">{label}</span>
      {children}
      {err ? <span className="text-[12px] font-semibold text-[var(--cb-down)]">{err}</span> : hint ? <span className="cb-faint text-[12px]">{hint}</span> : null}
    </label>
  );
}

function SetCard({ i, title, sub, children }: { i: number; title: string; sub: string; children: ReactNode }) {
  return (
    <motion.section
      aria-label={title}
      className="cb-pane grid gap-[18px] p-4 sm:px-[22px] sm:py-5"
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.7, ease: CALM, delay: 0.05 + i * 0.07 }}
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{title}</h2>
          <p className="cb-faint mt-0.5 text-[13px]">{sub}</p>
        </div>
      </header>
      {children}
    </motion.section>
  );
}

function Row({ title, desc, children, id }: { title: string; desc: string; children: ReactNode; id?: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <span className="grid min-w-0 flex-1 basis-[220px] gap-px">
        <b id={id} className="font-semibold">{title}</b>
        <small className="cb-faint text-[12.5px]">{desc}</small>
      </span>
      {children}
    </div>
  );
}

function PalettePicker({ value, onChange }: { value: Palet; onChange: (p: Palet) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (i: number) => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = (i + d + PALETTE_OPTS.length) % PALETTE_OPTS.length;
    const opt = PALETTE_OPTS[n];
    if (!opt) return;
    onChange(opt.id);
    refs.current[n]?.focus();
  };
  return (
    <div role="radiogroup" aria-labelledby="cb-set-pal" className="grid w-full grid-cols-2 gap-2 sm:w-auto sm:grid-cols-4">
      {PALETTE_OPTS.map((p, i) => {
        const on = p.id === value;
        return (
          <button
            key={p.id}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(p.id)}
            onKeyDown={onKey(i)}
            className={`relative flex items-center gap-2.5 rounded-[14px] p-2 pr-3.5 text-[13px] font-semibold transition-[background-color,box-shadow] duration-300 ${on ? "bg-[var(--cb-glass-3)] shadow-[inset_0_0_0_1.5px_var(--cb-text)]" : "bg-[var(--cb-glass-2)] shadow-[inset_0_0_0_1px_var(--cb-line-2)] hover:bg-[var(--cb-glass-3)]"}`}
          >
            <span aria-hidden="true" className="grid h-8 w-8 flex-none grid-cols-2 overflow-hidden rounded-[10px] shadow-[inset_0_0_0_1px_rgba(0,0,0,.08)]">
              {p.sw.map((c) => <i key={c} style={{ background: c }} />)}
            </span>
            {p.label}
            <AnimatePresence initial={false}>
              {on && (
                <motion.span
                  aria-hidden="true"
                  className="ml-auto grid h-[18px] w-[18px] place-items-center rounded-full bg-[var(--cb-pill)] text-[var(--cb-on-pill)]"
                  initial={{ opacity: 0, scale: 0.7 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.7 }}
                  transition={{ duration: 0.35, ease: CALM }}
                >
                  <Check size={11} strokeWidth={3} />
                </motion.span>
              )}
            </AnimatePresence>
          </button>
        );
      })}
    </div>
  );
}

const INPUT = "cb-input";

function SettingsView({ theme, palette, onTheme, onPalette, owner, store, onSave, toast, team }: {
  theme: Tema; palette: Palet;
  onTheme: (t: Tema, el?: HTMLElement | null) => void; onPalette: (p: Palet) => void;
  owner: string; store: string; onSave: (v: { name: string; store: string }) => void;
  toast: (t: string) => void; team: Member[];
}) {
  const { ws, usaha, role } = useKedai()!;
  const [tab, setTab] = useState<SetTab>("profile");
  const seed = useCallback((): SetDraft => ({
    name: owner, email: "rina@kedaikopisenja.id", store, currency: "IDR", timezone: "Asia/Jakarta",
    notify: { orders: true, stock: true, messages: true, weekly: true, marketing: false },
    shops: {
      main: { street: "Jl. Jend. Sudirman No. 45", city: "Jakarta Pusat 10220", hours: "Setiap hari, 07.00 – 22.00" },
      harbor: { street: "Jl. Kemang Raya No. 12", city: "Jakarta Selatan 12730", hours: "Setiap hari, 08.00 – 23.00" },
    },
  }), [owner, store]);
  const [saved, setSaved] = useState<SetDraft>(seed);
  const [draft, setDraft] = useState<SetDraft>(seed);
  const [errs, setErrs] = useState<{ email?: string; store?: string }>({});
  /* a new name or store from outside (the props) resets both copies */
  useEffect(() => {
    setSaved((s) => ({ ...s, name: owner, store }));
    setDraft((d) => ({ ...d, name: owner, store }));
  }, [owner, store]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const set = <K extends keyof SetDraft>(k: K, v: SetDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const setShop = (k: "main" | "harbor", f: keyof Shop, v: string) => setDraft((d) => ({ ...d, shops: { ...d.shops, [k]: { ...d.shops[k], [f]: v } } }));

  const save = () => {
    const e: { email?: string; store?: string } = {};
    if (!EMAIL_RE.test(draft.email.trim())) e.email = "Masukkan email seperti nama@kedai.id";
    if (!draft.store.trim()) e.store = "Nama usaha wajib diisi";
    setErrs(e);
    if (e.email || e.store) {
      const go = e.email ? "profile" : "store";
      setTab(go);
      toast("Periksa kolom yang ditandai");
      window.setTimeout(() => document.getElementById(e.email ? "cb-set-email" : "cb-set-store")?.focus(), 80);
      return;
    }
    const next = { ...draft, name: draft.name.trim() || saved.name, email: draft.email.trim(), store: draft.store.trim() };
    setSaved(next);
    setDraft(next);
    onSave({ name: next.name, store: next.store });
    toast("Pengaturan disimpan");
  };
  const discard = () => { setDraft(saved); setErrs({}); toast("Perubahan dibatalkan"); };

  /* team: acts at once */
  const [mates, setMates] = useState<Mate[]>(() => [
    { name: owner, email: "rina@kedaikopisenja.id", role: "Owner", hue: 206 },
    ...team.slice(1).map((m, i) => ({ name: m.name, email: `${m.name.split(" ")[0]?.toLowerCase() ?? "tim"}@kedaikopisenja.id`, role: ROLES[[1, 2, 3, 4][i] ?? 5] ?? "Viewer", hue: m.hue })),
  ]);
  useEffect(() => { setMates((ms) => ms.map((m, i) => (i === 0 ? { ...m, name: owner } : m))); }, [owner]);
  const [invite, setInvite] = useState({ email: "", role: "Barista" });
  const [invErr, setInvErr] = useState<string | null>(null);
  const SEATS = 10;
  const sendInvite = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const v = invite.email.trim().toLowerCase();
    const msg = !EMAIL_RE.test(v) ? "Masukkan email seperti nama@kedai.id" : mates.some((m) => m.email.toLowerCase() === v) ? "Orang ini sudah ada di tim" : mates.length >= SEATS ? `Paket Anda punya ${SEATS} kursi` : null;
    setInvErr(msg);
    if (msg) return;
    setMates((ms) => [...ms, { name: v, email: v, role: invite.role, hue: 40 + ms.length * 47, pending: true }]);
    setInvite({ email: "", role: "Barista" });
    toast(`Undangan dikirim ke ${v}`);
  };
  const pending = mates.filter((m) => m.pending).length;

  return (
    <div className="grid gap-4 pb-2">
      <div className="cb-noscroll -mx-1 overflow-x-auto px-1 py-0.5">
        <Segmented<SetTab> items={role === "STAFF" ? SET_TABS.slice(0, 1) : SET_TABS} value={role === "STAFF" ? "profile" : tab} onChange={setTab} label="Bagian pengaturan" tabs />
      </div>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={tab}
          role="tabpanel"
          aria-label={SET_TABS.find((t) => t.id === tab)?.label}
          className="grid gap-4"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6, transition: { duration: 0.18 } }}
          transition={{ duration: 0.45, ease: CALM }}
        >
          {tab === "profile" && (
            <>
              <div className="cb-pane flex flex-wrap items-center gap-2 p-4">
                <b className="mr-auto">Simulasi peran</b>
                {(["OWNER", "STAFF"] as const).map(option => (
                  <button key={option} aria-pressed={role === option} className={role === option ? "cb-btn cb-btn-ink" : "cb-btn"}
                    onClick={() => void pintu.gantiAkun(option)}>{option === "OWNER" ? "Pemilik" : "Staf"}</button>
                ))}
              </div>
              <SetCard i={0} title="Profil Anda" sub="Tampilan Anda bagi tim dan di catatan persetujuan PO.">
                <div className="flex items-center gap-3.5">
                  <Avatar m={{ initials: initialsOf(draft.name) || "MR", name: draft.name, hue: 206 }} size={56} />
                  <span className="grid min-w-0"><b className="truncate text-[16px] font-semibold">{draft.name || " "}</b><small className="cb-faint text-[12.5px]">Owner · {saved.store}</small></span>
                </div>
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <Field label="Nama lengkap"><input className={INPUT} value={draft.name} maxLength={60} autoComplete="name" onChange={(e) => set("name", e.target.value)} /></Field>
                  <Field label="Email" err={errs.email}>
                    <input id="cb-set-email" className={INPUT} type="email" value={draft.email} autoComplete="email" aria-invalid={!!errs.email}
                      onChange={(e) => { set("email", e.target.value); if (errs.email && EMAIL_RE.test(e.target.value.trim())) setErrs((x) => ({ ...x, email: undefined })); }} />
                  </Field>
                  <Field label="Peran" hint="Hanya owner lain yang dapat mengubah ini."><input className={`${INPUT} cb-muted`} value="Owner" readOnly aria-readonly="true" /></Field>
                </div>
              </SetCard>
              <SetCard i={1} title="Tampilan" sub="Langsung berlaku di perangkat ini.">
                <Row title="Tema" desc="Tema gelap lebih nyaman untuk shift malam.">
                  <Segmented<Tema>
                    items={[{ id: "light", label: "Terang" }, { id: "dark", label: "Gelap" }]}
                    value={theme}
                    label="Tema"
                    onChange={(t) => onTheme(t, document.activeElement instanceof HTMLElement ? document.activeElement : null)}
                  />
                </Row>
                <div className="border-t border-[var(--cb-line)] pt-4">
                  <Row id="cb-set-pal" title="Warna" desc="Hitam-putih secara bawaan. Warna status tetap bermakna sama di setiap palet.">
                    <PalettePicker value={palette} onChange={onPalette} />
                  </Row>
                </div>
              </SetCard>
            </>
          )}

          {tab === "store" && (
            <>
              <div className="cb-pane flex flex-wrap items-center gap-3 p-4">
                <label className="flex-1">Workspace
                  <select className="cb-input" value={ws.id} onChange={event => void pintu.pindahUsaha(event.target.value)}>
                    {usaha.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                  </select>
                </label>
                <button className="cb-btn" onClick={() => {
                  if (window.confirm("Pulihkan semua workspace demo ke data awal?")) void pintu.pulihkanDemo();
                }}>Reset demo</button>
              </div>
              <SetCard i={0} title="Detail usaha" sub="Tampil di struk, PO dan bilah atas.">
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <Field label="Nama usaha" err={errs.store} wide>
                    <input id="cb-set-store" className={INPUT} value={draft.store} maxLength={40} aria-invalid={!!errs.store}
                      onChange={(e) => { set("store", e.target.value); if (errs.store && e.target.value.trim()) setErrs((x) => ({ ...x, store: undefined })); }} />
                  </Field>
                  <Field label="Mata uang">
                    <select className={INPUT} value={draft.currency} onChange={(e) => set("currency", e.target.value)}>
                      <option value="IDR">Rupiah (IDR)</option>
                    </select>
                  </Field>
                  <Field label="Zona waktu">
                    <select className={INPUT} value={draft.timezone} onChange={(e) => set("timezone", e.target.value)}>
                      {ZONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </Field>
                </div>
              </SetCard>
              <SetCard i={1} title="Outlet" sub="Lokasi kedai dan tujuan pengiriman PO.">
                <div className="grid gap-4 md:grid-cols-2">
                  {([["main", "Outlet Sudirman"], ["harbor", "Outlet Kemang"]] as const).map(([k, name]) => (
                    <fieldset key={k} className="grid min-w-0 gap-3 rounded-[16px] bg-[var(--cb-glass-2)] p-3.5 shadow-[inset_0_0_0_1px_var(--cb-line)]">
                      <legend className="sr-only">{name}</legend>
                      <b className="flex items-center gap-2 text-[14px] font-semibold"><Store size={16} aria-hidden="true" className="cb-muted" />{name}</b>
                      <Field label="Alamat"><input className={INPUT} value={draft.shops[k].street} onChange={(e) => setShop(k, "street", e.target.value)} /></Field>
                      <Field label="Kota dan kode pos"><input className={INPUT} value={draft.shops[k].city} onChange={(e) => setShop(k, "city", e.target.value)} /></Field>
                      <Field label="Jam buka"><input className={INPUT} value={draft.shops[k].hours} onChange={(e) => setShop(k, "hours", e.target.value)} /></Field>
                    </fieldset>
                  ))}
                </div>
              </SetCard>
            </>
          )}

          {tab === "notifications" && (
            <SetCard i={0} title="Kirimi saya notifikasi" sub="Dikirim ke email di profil Anda.">
              <ul className="m-0 grid list-none p-0">
                {NOTIFY.map((n) => (
                  <li key={n.id} className="border-b border-[var(--cb-line)] py-3.5 first:pt-0 last:border-b-0 last:pb-0">
                    <Row title={n.label} desc={n.desc}>
                      <Switch on={draft.notify[n.id]} label={n.label} onChange={(v) => set("notify", { ...draft.notify, [n.id]: v })} />
                    </Row>
                  </li>
                ))}
              </ul>
            </SetCard>
          )}

          {tab === "team" && (
            <SetCard i={0} title="Tim" sub={`${mates.length} dari ${SEATS} kursi terpakai · ${pending} menunggu`}>
              <div className="cb-well h-2 overflow-hidden rounded-full" role="img" aria-label={`${mates.length} dari ${SEATS} kursi terpakai`}>
                <motion.span className="block h-full origin-left rounded-full bg-[var(--cb-primary)]" initial={{ scaleX: 0 }} animate={{ scaleX: mates.length / SEATS }} transition={{ duration: 0.8, ease: CALM }} />
              </div>
              <form onSubmit={sendInvite} noValidate className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,180px)_auto] sm:items-start">
                <Field label="Undang lewat email" err={invErr}>
                  <input className={INPUT} type="email" placeholder="nama@kedaikopisenja.id" value={invite.email} aria-invalid={!!invErr} autoComplete="off" onChange={(e) => { setInvite((x) => ({ ...x, email: e.target.value })); if (invErr) setInvErr(null); }} />
                </Field>
                <Field label="Peran">
                  <select className={INPUT} value={invite.role} onChange={(e) => setInvite((x) => ({ ...x, role: e.target.value }))}>
                    {ROLES.map((r) => <option key={r}>{r}</option>)}
                  </select>
                </Field>
                <button type="submit" className="cb-btn cb-btn-ink sm:mt-[25px]"><Plus size={16} aria-hidden="true" />Undang</button>
              </form>
              <ul className="m-0 grid list-none gap-0 p-0">
                <AnimatePresence initial={false}>
                  {mates.map((m, i) => {
                    const you = i === 0;
                    return (
                      <motion.li
                        key={m.email}
                        layout
                        className="flex flex-wrap items-center gap-3 border-b border-[var(--cb-line)] py-3 last:border-b-0"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, transition: { duration: 0.2 } }}
                        transition={{ duration: 0.45, ease: CALM }}
                      >
                        {m.pending
                          ? <span className="cb-well grid h-9 w-9 flex-none place-items-center rounded-full" aria-hidden="true"><Mail size={16} /></span>
                          : <Avatar m={{ initials: initialsOf(m.name) || "MR", name: m.name, hue: m.hue }} size={36} />}
                        <span className="grid min-w-0 flex-1 basis-[160px]">
                          <b className="truncate font-semibold">{m.pending ? m.email : m.name}{you ? <span className="cb-well ml-2 rounded-full px-2 py-0.5 text-[11px]">Anda</span> : null}</b>
                          <small className="cb-faint truncate text-[12.5px]">{m.pending ? "Undangan menunggu" : m.email}</small>
                        </span>
                        {you ? (
                          <span className="cb-muted text-[13px] font-semibold">Owner</span>
                        ) : (
                          <span className="flex items-center gap-1.5">
                            <label>
                              <span className="sr-only">Peran untuk {m.name}</span>
                              <select className={`${INPUT} h-9 w-[150px] text-[13px]`} value={m.role} onChange={(e) => { const r = e.target.value; setMates((ms) => ms.map((x) => (x.email === m.email ? { ...x, role: r } : x))); toast(`${m.pending ? m.email : m.name} kini ${r}`); }}>
                                {ROLES.map((r) => <option key={r}>{r}</option>)}
                              </select>
                            </label>
                            <button type="button" aria-label={m.pending ? `Batalkan undangan ${m.email}` : `Hapus ${m.name}`} onClick={() => { setMates((ms) => ms.filter((x) => x.email !== m.email)); toast(m.pending ? "Undangan dibatalkan" : `${m.name} dihapus`); }} className="cb-muted grid h-9 w-9 place-items-center rounded-full hover:bg-[var(--cb-well)] hover:text-[var(--cb-text)]">
                              <X size={16} aria-hidden="true" />
                            </button>
                          </span>
                        )}
                      </motion.li>
                    );
                  })}
                </AnimatePresence>
              </ul>
            </SetCard>
          )}
        </motion.div>
      </AnimatePresence>

      {/* the save bar: rises while the draft differs */}
      <AnimatePresence>
        {dirty && (
          <motion.div
            role="region"
            aria-label="Perubahan belum disimpan"
            className="cb-float sticky bottom-[96px] z-20 flex items-center gap-2 rounded-full p-1.5 pl-4 lg:bottom-3"
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 30, transition: { duration: 0.25 } }}
            transition={{ duration: 0.5, ease: CALM }}
          >
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">Ada perubahan yang belum disimpan</span>
            <button type="button" className="cb-btn cb-btn-ghost cb-btn-sm" onClick={discard}>Batal</button>
            <button type="button" className="cb-btn cb-btn-ink cb-btn-sm" onClick={save}>Simpan</button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

type View = "dashboard" | "chat" | "approvals" | "promo" | "laporan" | "automations" | "data" | "audit" | "kabar" | "kasir" | "stok" | "tugas-staf" | "settings";
/** Alamat dasar dashboard. Saat menggantikan yang lama, ubah ini dan pindahkan folder rutenya. */
const DASAR = "/mockup-v2";
const PAGES: Record<View, { id: View; label: string; icon: LucideIcon; alamat: string }> = {
  dashboard: { id: "dashboard", label: "Ringkasan", icon: LayoutGrid, alamat: "ringkasan" },
  chat: { id: "chat", label: "Chat HQ", icon: MessageSquare, alamat: "chat" },
  kasir: { id: "kasir", label: "Kasir", icon: ShoppingBasket, alamat: "kasir" },
  stok: { id: "stok", label: "Stok", icon: Package, alamat: "stok" },
  "tugas-staf": { id: "tugas-staf", label: "Tugas", icon: ClipboardList, alamat: "tugas-staf" },
  laporan: { id: "laporan", label: "Laporan", icon: ChartColumn, alamat: "laporan" },
  kabar: { id: "kabar", label: "Kabar", icon: Bell, alamat: "kabar" },
  approvals: { id: "approvals", label: "Persetujuan", icon: ShoppingCart, alamat: "persetujuan" },
  promo: { id: "promo", label: "Promo", icon: Users, alamat: "promo" },
  data: { id: "data", label: "Menu & Supplier", icon: Package, alamat: "menu" },
  audit: { id: "audit", label: "Riwayat", icon: Clock, alamat: "riwayat" },
  automations: { id: "automations", label: "Tugas", icon: Zap, alamat: "tugas" },
  settings: { id: "settings", label: "Pengaturan", icon: Settings, alamat: "pengaturan" },
};
/* Pekerjaan harian ada di Staf, keputusan dan uang ada di Pemilik. Satu fungsi tidak muncul di dua akun. */
const MENU_PERAN: Record<"OWNER" | "STAFF", View[]> = {
  OWNER: ["dashboard", "chat", "approvals", "promo", "laporan", "automations", "data"],
  STAFF: ["kasir", "stok", "tugas-staf", "chat"],
};
const TAMBAHAN: Record<"OWNER" | "STAFF", View[]> = { OWNER: ["tugas-staf", "audit", "kabar", "settings"], STAFF: ["settings"] };
function MoreSheet({ view, onGo, onClose, triggerRef, nama, isi }: { nama: (v: View) => string; isi: View[]; view: View; onGo: (v: View) => void; onClose: () => void; triggerRef: RefObject<HTMLButtonElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => { onClose(); triggerRef.current?.focus(); }, [onClose, triggerRef]);
  useEffect(() => {
    (ref.current?.querySelector<HTMLElement>("[aria-current=page]") ?? ref.current?.querySelector<HTMLElement>("[data-sheet-item]"))?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); close(); return; }
      if (e.key !== "Tab" || !ref.current) return;
      const els = [...ref.current.querySelectorAll<HTMLElement>("button")];
      const first = els[0], last = els[els.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    const mq = window.matchMedia("(min-width: 1024px)");
    const wide = () => { if (mq.matches) onClose(); };
    document.addEventListener("keydown", onKey);
    mq.addEventListener("change", wide);
    return () => { document.removeEventListener("keydown", onKey); mq.removeEventListener("change", wide); };
  }, [close, onClose]);
  return (
    <>
      <motion.button
        type="button"
        tabIndex={-1}
        aria-label="Tutup halaman lain"
        onClick={close}
        className="fixed inset-0 z-[44] cursor-default bg-[rgba(10,16,20,.32)] backdrop-blur-[2px] lg:hidden"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
      />
      <motion.div
        ref={ref}
        id="cb-more-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Halaman lain"
        className="cb-float cb-scroll fixed inset-x-3 bottom-[calc(max(12px,env(safe-area-inset-bottom))+68px)] z-[45] mx-auto max-h-[calc(100dvh-110px)] max-w-[380px] overflow-y-auto rounded-[24px] p-2 text-[var(--cb-text)] lg:hidden"
        initial={{ opacity: 0, y: 16, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.98, transition: { duration: 0.16 } }}
        transition={{ duration: 0.35, ease: BACK }}
        style={{ transformOrigin: "bottom center" }}
      >
        <div className="flex items-center justify-between px-2.5 pb-0.5 pt-1">
          <p className="text-[15px] font-bold">Lainnya</p>
          <button type="button" onClick={close} aria-label="Tutup" className="cb-muted grid h-9 w-9 place-items-center rounded-full hover:bg-[var(--cb-well)] hover:text-[var(--cb-text)]">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <nav aria-label="Halaman lain">
            <ul className="m-0 grid list-none gap-0.5 p-0">
              {isi.map((id) => {
                const p = PAGES[id];
                const on = id === view;
                return (
                  <li key={id}>
                    <button
                      type="button"
                      data-sheet-item=""
                      aria-current={on ? "page" : undefined}
                      onClick={() => { onGo(id); close(); }}
                      className={`flex h-11 w-full items-center gap-3 rounded-[14px] pl-3 pr-3 text-left text-[14.5px] font-semibold transition-colors ${on ? "bg-[var(--cb-pill)] text-[var(--cb-on-pill)]" : "hover:bg-[var(--cb-well)]"}`}
                    >
                      <p.icon size={18} aria-hidden="true" className={on ? "" : "cb-muted"} />
                      {nama(id)}
                    </button>
                  </li>
                );
              })}
            </ul>
        </nav>
      </motion.div>
    </>
  );
}

/* =========================================================================
   The shell
   ========================================================================= */

/** Rangka dashboard: navigasi, akun, panel, dan halaman menurut alamat. Dipasang di layout, jadi tidak terpasang ulang saat pindah halaman. */
export function Kerangka() {
  const router = useRouter(), alamat = usePathname().split("/").at(-1);
  const reduce = useReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const [theme, setTheme] = useState<Tema>("light");
  const [palette, setPalette] = useState<Palet>("mono");
  const [ownerName, setOwnerName] = useState(OWNER);
  const kedai = useKedai();
  useAutomationScheduler();
  const mengisiDemo = useCeritaDemo(kedai?.ws);
  const [panel, setPanel] = useState<Panel>(null);
  const tutupPanel = useCallback(() => setPanel(null), []);
  const view = (Object.values(PAGES).find((p) => p.alamat === alamat)?.id ?? "dashboard") as View;
  const [jam] = useState(() => (typeof window === "undefined" ? 0 : Date.now())); // not rendered on the server: the workspace is null there

  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const [moreSheet, setMoreSheet] = useState(false);
  const sheetBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeSheet = useCallback(() => setMoreSheet(false), []);

  const team: Member[] = useMemo(() => [
    { initials: initialsOf(ownerName) || "MR", name: ownerName, hue: 206 },
    { initials: "SW", name: "Sari Wulandari", hue: 162 },
    { initials: "DS", name: "Dimas Saputra", hue: 12 },
    { initials: "BN", name: "Bayu Nugroho", hue: 181 },
    { initials: "AL", name: "Ayu Lestari", hue: 330 },
  ], [ownerName]);

  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 2800);
  }, []);

  const go = useCallback((v: View) => {
    router.push(`${DASAR}/${PAGES[v].alamat}`, { scroll: false });

    mainRef.current?.scrollTo({ top: 0 });
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 1023.98px)").matches) {
      const top = rootRef.current?.getBoundingClientRect().top ?? 0;
      if (top < 0) window.scrollBy({ top, behavior: reduce ? "auto" : "smooth" });
    }
  }, [reduce, router]);

  const toggleTheme = (btn: HTMLElement | null) => setThemeTo(theme === "dark" ? "light" : "dark", btn);
  const setThemeTo = (next: Tema, btn?: HTMLElement | null) => {
    if (next === theme) return;
    const flip = () => { if (rootRef.current) rootRef.current.dataset.theme = next; setTheme(next); };
    const doc = document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void> } };
    if (!doc.startViewTransition || reduce || !btn) { flip(); return; }
    const r = btn.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const end = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    doc.startViewTransition(flip).ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${end}px at ${x}px ${y}px)`] },
        { duration: 620, easing: "cubic-bezier(.65,0,.35,1)", pseudoElement: "::view-transition-new(root)" },
      );
    }).catch(() => { /* the wipe is decoration */ });
  };

  const role = kedai?.role ?? "OWNER", pertama = MENU_PERAN[role][0];
  const boleh = MENU_PERAN[role].includes(view) || TAMBAHAN[role].includes(view);
  // Alamat milik akun lain dialihkan ke halaman pertama akun ini.
  useEffect(() => { if (kedai && !boleh) router.replace(`${DASAR}/${PAGES[pertama].alamat}`, { scroll: false }); }, [kedai, boleh, pertama, router]);

  if (!kedai || mengisiDemo) return null;
  const { ws, usaha } = kedai;
  const storeName = ws.name;
  const openOrders = ws.drafts.filter(d => ["PENDING", "STALE", "BLOCKED"].includes(d.status)).length;
  const lihat: View = boleh ? view : pertama;
  const tabValue: View = lihat === "audit" ? "data" : role === "OWNER" && lihat === "tugas-staf" ? "automations" : lihat;
  const subs = tabValue === "data" ? [PAGES.data, PAGES.audit] : null;
  const nama = (v: View) => (v === "chat" && role === "STAFF" ? "Asisten" : PAGES[v].label);
  const tugasBuka = (ws.staffTasks ?? []).filter((t) => !t.selesaiAt).length;
  const belumDibaca = role === "OWNER" ? kabarBaru(ws, jam) : 0;
  const tabItems = MENU_PERAN[role].map(id => ({
    ...PAGES[id],
    label: nama(id),
    count: id === "approvals" ? openOrders : id === "tugas-staf" ? tugasBuka || undefined : undefined,
  }));
  const isiLembar: View[] = [...MENU_PERAN[role], ...TAMBAHAN[role]].filter((v) => !(role === "OWNER" ? ["dashboard", "approvals", "chat", "kabar", "tugas-staf"] : ["kasir", "stok", "tugas-staf", "chat"]).includes(v));
  const inSheet = isiLembar.includes(lihat);
  const dockBtns: { id: string; label: string; icon: LucideIcon; onClick: (el: HTMLButtonElement) => void; current?: boolean; expanded?: boolean; count?: number; className?: string }[] = [
    { id: "chat", label: nama("chat"), icon: MessageSquare, onClick: () => go("chat"), current: lihat === "chat" },
    { id: "settings", label: "Pengaturan", icon: Settings, onClick: () => go("settings"), current: view === "settings", className: "max-lg:hidden" },

    { id: "more", label: "Halaman lain", icon: MoreHorizontal, onClick: () => setMoreSheet((o) => !o), expanded: moreSheet, className: "lg:hidden" },
    ...(role === "OWNER" ? [{ id: "kabar", label: "Kabar", icon: Bell, onClick: () => go("kabar"), current: lihat === "kabar", count: belumDibaca }] : [{ id: "tugas", label: "Tugas", icon: ClipboardList, onClick: () => go("tugas-staf"), current: lihat === "tugas-staf", count: tugasBuka, className: "lg:hidden" }]),
    { id: "theme", label: theme === "dark" ? "Ganti ke tema terang" : "Ganti ke tema gelap", icon: theme === "dark" ? Sun : Moon, onClick: (el) => toggleTheme(el) },
  ];

  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={rootRef}
        data-theme={theme}
        data-dashboard-theme={theme}
        data-palette={palette}
        className={`cb relative isolate w-full min-w-0 overflow-x-clip lg:h-[100dvh] lg:overflow-hidden min-h-[100dvh]`}
      >
        <style>{STYLE}</style>
        <Gaya />
        <div className="cb-mesh pointer-events-none fixed inset-0 -z-10 overflow-hidden lg:absolute" aria-hidden="true"><i /><i /><i /></div>

        <div className="relative mx-auto flex w-full max-w-[100rem] flex-col lg:h-full">
          {/* the dock: a dark pill at the left edge (lg+), a bar at the bottom below */}
          <div className="fixed inset-x-0 bottom-[max(12px,env(safe-area-inset-bottom))] z-40 flex justify-center lg:absolute lg:inset-x-auto lg:bottom-0 lg:left-5 lg:top-0 lg:items-center">
            <motion.nav
              aria-label="Alat dan pengaturan"
              className="relative flex gap-1 rounded-full bg-[var(--cb-dock)] p-1.5 text-[var(--cb-on-dock)] shadow-[0_20px_40px_-18px_rgba(10,20,30,.5)] lg:flex-col lg:p-2 [.cb[data-theme=dark]_&]:shadow-[inset_0_0_0_1px_var(--cb-line),0_20px_40px_-18px_rgba(0,0,0,.6)] [.cb[data-theme=dark]_&]:backdrop-blur-[18px]"
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.7, ease: EXPO, delay: 0.1 }}
            >
              {role === "STAFF" ? (["kasir", "stok"] as const).map((v) => { const Ikon = PAGES[v].icon; return <button key={v} type="button" onClick={() => go(v)} aria-current={lihat === v ? "page" : undefined} aria-label={nama(v)} className="cb-dock-btn lg:hidden"><Ikon size={18} aria-hidden="true" /></button>; }) : <>
              <button type="button" onClick={() => go("dashboard")} aria-current={view === "dashboard" ? "page" : undefined} aria-label="Ringkasan" className="cb-dock-btn lg:hidden"><Logo className="h-[18px] w-[18px]" /></button>
              <button type="button" onClick={() => go("approvals")} aria-current={view === "approvals" ? "page" : undefined} aria-label={`Persetujuan, ${openOrders} terbuka`} className="cb-dock-btn lg:hidden">
                <ShoppingCart size={18} aria-hidden="true" />
                <span className="absolute right-px top-0.5 h-[18px] min-w-[18px] rounded-full bg-[var(--cb-coral)] px-[5px] text-center text-[11px] font-bold leading-[18px] text-[#14202a]">{openOrders}</span>
              </button>
              </>}
              <span className="mx-1 my-2.5 w-px bg-white/15 lg:hidden" aria-hidden="true" />
              {dockBtns.map((b) => (
                <div key={b.id} className="contents">
                  <button
                    type="button"
                    ref={b.id === "more" ? sheetBtnRef : undefined}
                    onClick={(e) => b.onClick(e.currentTarget)}
                    aria-label={b.count ? `${b.label}, ${b.count} terbuka` : b.id === "more" && inSheet ? `${b.label}, menampilkan ${nama(view)}` : b.label}
                    aria-current={b.current ? "page" : undefined}
                    aria-expanded={b.id === "more" ? b.expanded : undefined}
                    aria-haspopup={b.id === "more" ? "dialog" : undefined}
                    aria-controls={b.id === "more" && b.expanded ? "cb-more-sheet" : undefined}
                    data-on={b.id === "more" && inSheet ? "true" : undefined}
                    className={`cb-dock-btn ${b.className ?? ""}`}
                  >
                    <motion.span key={b.id === "theme" ? theme : b.id} className="inline-flex" initial={b.id === "theme" ? { opacity: 0, scale: 0.8 } : false} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.45, ease: BACK }}>
                      <b.icon size={18} aria-hidden="true" />
                    </motion.span>
                    {b.count ? <span className="absolute right-px top-0.5 h-[18px] min-w-[18px] rounded-full bg-[var(--cb-coral)] px-[5px] text-center text-[11px] font-bold leading-[18px] text-[#14202a]">{b.count}</span> : null}
                    <span className="cb-tipr">{b.id === "theme" ? "Tema" : b.label}</span>
                  </button>
                </div>
              ))}

            </motion.nav>
          </div>

          {/* top bar */}
          <motion.header
            className="relative z-30 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3.5 px-4 pb-3 pt-4 sm:px-6 lg:grid-cols-[auto_1fr_auto] lg:gap-5 lg:pb-5 lg:pl-[104px] lg:pr-7 lg:pt-[22px]"
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, ease: EXPO }}
          >
            <button type="button" onClick={() => go("dashboard")} className="inline-flex min-w-0 items-center gap-2.5 rounded-[14px] text-left" aria-label={`${storeName}: dashboard`}>
              <span className="grid h-10 w-10 flex-none place-items-center rounded-[13px] bg-[var(--cb-pill)] text-[var(--cb-on-pill)]"><Logo className="h-5 w-5" /></span>
              <span className={`grid min-w-0 leading-[1.2] lg:max-[1400px]:hidden`}>
                <b className="truncate text-[17px] font-bold tracking-[-0.02em] max-md:text-[15px]">{storeName}</b>
                <small className="cb-muted truncate text-xs">{ws.outletName} · {role === "OWNER" ? "Pemilik" : "Staf"}</small>
              </span>
            </button>
            <div className="relative hidden min-w-0 justify-self-center lg:block">
              <PillTabs<View> variant="ink" label="Navigasi utama" value={tabValue} onSelect={go} items={tabItems} />
            </div>
            <div className="flex items-center gap-2.5 justify-self-end">
              {role === "OWNER" && <TanyaHQ ws={ws} onPanel={setPanel} onGo={go} />}
              <GantiAkun role={role} ws={ws} usaha={usaha} pemilik={ownerName} staf={team[1].name} toast={toast} />
            </div>
          </motion.header>

          <main ref={mainRef} className={`cb-scroll min-w-0 flex-1 px-4 pb-[120px] sm:px-6 lg:overflow-y-auto lg:pb-10 lg:pl-[104px] lg:pr-7 ${lihat === "chat" ? "lg:flex lg:flex-col lg:pb-4" : ""}`}>
            {/* page head: the title, the glass row of sub-pages, live shoppers */}
            <div className="mb-5 flex min-h-12 flex-wrap items-center gap-x-[clamp(20px,2.4vw,36px)] gap-y-3 max-md:mb-4">
              <RiseTitle key={lihat + role} text={nama(lihat)} />
              {subs && (
                <motion.div key={`sub-${tabValue}`} className="min-w-0 max-w-full max-md:order-3" initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.5, ease: EXPO }}>
                  <PillTabs<View>
                    variant="glass"
                    label="Di bagian ini"
                    value={lihat}
                    onSelect={go}
                    items={subs}
                  />
                </motion.div>
              )}
            </div>

            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={lihat} className={lihat === "chat" ? "flex min-h-0 flex-col lg:flex-1" : undefined} exit={{ opacity: 0, y: -8, transition: { duration: 0.2 } }}>
                {(lihat === "dashboard" ? <RingkasanView key={ws.id} ws={ws} onPanel={setPanel} onGo={go} toast={toast} />
                  : lihat === "kasir" ? <KasirView key={ws.id} ws={ws} toast={toast} />
                  : lihat === "stok" ? <StokView key={ws.id} ws={ws} toast={toast} />
                  : lihat === "tugas-staf" && role === "STAFF" ? <TugasStafView key={ws.id} ws={ws} isOwner={false} toast={toast} />
                  : lihat === "chat" ? <ChatView key={ws.id + role} ws={ws} isOwner={role === "OWNER"} onPanel={setPanel} onGo={go} />
                  : lihat === "approvals" ? <PersetujuanView key={ws.id} ws={ws} onPanel={setPanel} onGo={go} toast={toast} />
                  : lihat === "promo" ? <PromoView key={ws.id} ws={ws} onPanel={setPanel} onGo={go} />
                  : lihat === "laporan" ? <LaporanView key={ws.id} ws={ws} toast={toast} />
                  : lihat === "kabar" ? <KabarView key={ws.id} ws={ws} onPanel={setPanel} onGo={go} />
                  : lihat === "data" ? <DataView key={ws.id} ws={ws} toast={toast} />
                  : lihat === "audit" ? <RiwayatView key={ws.id} ws={ws} />
                  : lihat === "automations" || lihat === "tugas-staf" ? <TugasHalaman key={ws.id + ws.createdAt + lihat} awal={lihat === "automations" ? "otomatis" : "staf"} ws={ws} onPanel={setPanel} onGo={go} toast={toast} /> : null)}
                {lihat === "settings" && (
                  <SettingsView
                    theme={theme}
                    palette={palette}
                    onTheme={setThemeTo}
                    onPalette={setPalette}
                    owner={ownerName}
                    store={storeName}
                    onSave={({ name, store }) => {
                      setOwnerName(name);
                      if (store !== ws.name) void pintu.namaUsaha(store);
                    }}
                    toast={toast}
                    team={team}
                  />
                )}

              </motion.div>
            </AnimatePresence>
          </main>
        </div>

        {role === "OWNER" && <PanelRingkasan panel={panel} ws={ws} onClose={tutupPanel} onPanel={setPanel} />}
        <AnimatePresence>
          {moreSheet && <MoreSheet nama={nama} isi={isiLembar} view={lihat} onGo={go} onClose={closeSheet} triggerRef={sheetBtnRef} />}
        </AnimatePresence>

        {/* toasts */}
        <div className="pointer-events-none fixed inset-x-3 bottom-[92px] z-[90] grid justify-items-center gap-2 lg:bottom-[18px]" role="status" aria-live="polite">
          <AnimatePresence>
            {toasts.map((t) => (
              <motion.div
                key={t.id}
                layout
                className="pointer-events-auto flex max-w-[min(400px,calc(100vw-36px))] items-center gap-2.5 rounded-full bg-[var(--cb-pill)] py-2.5 pl-2.5 pr-4 text-[13.5px] font-semibold text-[var(--cb-on-pill)] shadow-[var(--cb-shadow-pop)]"
                initial={{ opacity: 0, y: 16, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.98, transition: { duration: 0.2 } }}
                transition={{ duration: 0.45, ease: BACK }}
              >
                <span className="grid h-[26px] w-[26px] flex-none place-items-center rounded-full bg-[var(--cb-mint)] text-[#14202a] shadow-[inset_0_0_0_1px_rgba(0,0,0,.08)]"><Check size={14} strokeWidth={2.4} aria-hidden="true" /></span>
                {t.text}
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      </div>
    </MotionConfig>
  );
}
