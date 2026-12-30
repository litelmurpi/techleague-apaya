"use client";

/*
 * #cara-kerja: five kinds of shop data flow along Bezier curves into the Kopilot hub.
 * The source cards are a vertical tablist; the hub output card holds the matching tab panels.
 * Styles are scoped under .hiw and unlayered, because the landing root resets buttons outside Tailwind's layers.
 */
import * as React from "react";
import {
  BookOpen,
  Check,
  CirclePause,
  MessageSquare,
  Package,
  ShieldCheck,
  TrendingUp,
  type LucideIcon,
} from "lucide-react";
import { Karakter } from "@/components/dashboard-v2/bagian";
import type { AgentKey } from "@/components/dashboard-v2/mesin/workspace-model";
import { IkonKopilot } from "@/components/kopilot";
import { PENTAS, Pentas } from "./gerak";
import { gulirKe } from "./halus";

type Row = { k: string; v: string; mark?: "ok" | "hold"; strong?: boolean };

type Source = {
  id: string;
  Icon: LucideIcon;
  label: string;
  value: string;
  preview: React.ReactNode;
  agen: AgentKey;
  agent: string;
  next: string;
  output: string;
  rows: Row[];
};

/* Angkanya sama dengan kedai contoh di demo. */
const SOURCES: Source[] = [
  { id: "menu", Icon: BookOpen, label: "Menu dan resep", value: "Paket Wisuda, 3 bahan", agen: "FINANCE", agent: "Keuangan", next: "Menjumlahkan harga setiap bahan jadi modal per porsi.", output: "Modal per porsi",
    preview: <span className="hiw-split"><i style={{ flexGrow: 7200 }} /><i style={{ flexGrow: 3800 }} /><i style={{ flexGrow: 1500 }} /></span>,
    rows: [{ k: "Susu Oat 300 ml", v: "Rp7.200" }, { k: "Espresso dan gula aren", v: "Rp3.800" }, { k: "Cup dan kemasan", v: "Rp1.500" }, { k: "Modal per porsi", v: "Rp12.500", strong: true }] },
  { id: "promo", Icon: MessageSquare, label: "Permintaanmu", value: "“Siapkan 50 Paket Wisuda harga Rp18.000”", agen: "HQ", agent: "HQ", next: "Membaca permintaan, lalu membagi tugas ke agen lain.", output: "Rencana promo",
    preview: <span className="hiw-lines"><i style={{ width: "86%" }} /><i style={{ width: "54%" }} /></span>,
    rows: [{ k: "Menu", v: "Paket Wisuda" }, { k: "Jumlah", v: "50 porsi" }, { k: "Harga yang diminta", v: "Rp18.000", strong: true }] },
  { id: "batas", Icon: ShieldCheck, label: "Batas usahamu", value: "Untung minimal 35%, belanja maksimal Rp300.000", agen: "FINANCE", agent: "Keuangan", next: "Menahan harga yang kurang untung dan memberi pilihan lain.", output: "Cek harga dan belanja",
    preview: <span className="hiw-gate"><i style={{ left: "35%" }} /></span>,
    rows: [{ k: "Rp18.000, untung 30%", v: "", mark: "hold" }, { k: "Rp22.000, untung 43%", v: "", mark: "ok" }, { k: "Belanja Rp240.000", v: "", mark: "ok" }] },
  { id: "stok", Icon: Package, label: "Stok dan supplier", value: "Susu Oat 5 L, 2 supplier", agen: "OPS", agent: "Stok", next: "Menghitung kekurangan bahan dan membandingkan harga supplier.", output: "Belanja Susu Oat",
    preview: <span className="hiw-meter"><i style={{ width: `${(5 / 15) * 100}%` }} /></span>,
    rows: [{ k: "Perlu untuk 50 porsi", v: "15 L" }, { k: "Kurang", v: "10 L" }, { k: "KopiSupply", v: "Rp260.000" }, { k: "FreshDairy", v: "Rp240.000", mark: "ok", strong: true }] },
  { id: "hasil", Icon: TrendingUp, label: "Penjualan di kasir", value: "40 dari 50 porsi terjual", agen: "HQ", agent: "HQ", next: "Menyimpan hasilnya sebagai acuan promo berikutnya.", output: "Hasil promo",
    preview: <span className="hiw-meter"><i style={{ width: "80%" }} /></span>,
    rows: [{ k: "Omzet", v: "Rp880.000" }, { k: "Modal", v: "Rp500.000" }, { k: "Laba kotor", v: "Rp380.000", strong: true }] },
];

const REDUCED = "(prefers-reduced-motion: reduce)";

function useReducedMotion() {
  return React.useSyncExternalStore(
    (notify) => {
      const mq = window.matchMedia(REDUCED);
      mq.addEventListener("change", notify);
      return () => mq.removeEventListener("change", notify);
    },
    () => window.matchMedia(REDUCED).matches,
    () => true,
  );
}

export function CaraKerja() {
  const uid = React.useId();
  const reduced = useReducedMotion();
  const [active, setActive] = React.useState(0);
  const [inView, setInView] = React.useState(false);
  const [paths, setPaths] = React.useState<string[]>([]);
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const hubRef = React.useRef<HTMLDivElement>(null);
  const nodeRefs = React.useRef<(HTMLButtonElement | null)[]>([]);

  /* Di layar lebar langkahnya mengikuti guliran, jadi memilih data berarti menggulir ke langkah itu. */
  const pick = (i: number) => {
    const el = document.getElementById("cara-kerja");
    if (!el || !window.matchMedia(PENTAS).matches) return setActive(i);
    const top = el.getBoundingClientRect().top + window.scrollY;
    gulirKe(top + ((i + 0.5) / SOURCES.length) * (el.offsetHeight - window.innerHeight));
  };

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.2 });
    io.observe(canvas);

    const draw = () => {
      const hub = hubRef.current;
      if (!hub) return;
      const o = canvas.getBoundingClientRect();
      const h = hub.getBoundingClientRect();
      const x2 = h.left - o.left;
      const y2 = h.top - o.top + h.height / 2;
      setPaths(
        nodeRefs.current.map((node) => {
          if (!node) return "";
          const n = node.getBoundingClientRect();
          const x1 = n.right - o.left;
          const y1 = n.top - o.top + n.height / 2;
          const dx = x2 - x1;
          return `M${x1} ${y1}C${x1 + dx * 0.42} ${y1} ${x2 - dx * 0.58} ${y2} ${x2} ${y2}`;
        }),
      );
    };
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => {
      io.disconnect();
      ro.disconnect();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    const last = SOURCES.length - 1;
    const to = {
      ArrowDown: i === last ? 0 : i + 1,
      ArrowRight: i === last ? 0 : i + 1,
      ArrowUp: i === 0 ? last : i - 1,
      ArrowLeft: i === 0 ? last : i - 1,
      Home: 0,
      End: last,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    pick(to);
    nodeRefs.current[to]?.focus({ preventScroll: true });
  };

  return (
    <Pentas id="cara-kerja" label={`${uid}-h`} layar={3.4} className="hiw" onMaju={(p) => setActive(Math.min(SOURCES.length - 1, Math.floor(p * SOURCES.length)))}>
      <style>{CSS}</style>
      <div className="hiw-in" data-run={inView && !reduced}>
        <div className="hiw-copy">
          <h2 id={`${uid}-h`}>Cara Kopilot menyiapkan satu promo</h2>
          <p className="hiw-lead">Setiap agen membaca data yang berbeda dan mengerjakan bagiannya. Pilih salah satu datanya untuk melihat hasilnya.</p>
          <div className="hiw-status">
            {SOURCES.map((s, i) => (
              <p key={s.id} data-on={i === active}>
                <Karakter agen={s.agen} ukuran={40} />
                <span><b>{s.agent}</b>{s.next}</span>
              </p>
            ))}
          </div>
        </div>

        <div className="hiw-canvas" ref={canvasRef}>
          <svg className="hiw-wires" aria-hidden="true">
            {paths.map((d, i) => (
              <g key={SOURCES[i].id} data-dim={i !== active}>
                <path className="hiw-wire" d={d} />
                <path className="hiw-bead" d={d} pathLength={100} style={{ animationDelay: `${i * -0.9}s` }} />
              </g>
            ))}
            {/* drawn last so the active line stays on top where the curves meet */}
            {paths[active] ? (
              <g key={active} className="hiw-live">
                <path className="hiw-wire" d={paths[active]} pathLength={100} />
                <path className="hiw-bead" d={paths[active]} pathLength={100} />
              </g>
            ) : null}
          </svg>

          <div className="hiw-nodes" role="tablist" aria-orientation="vertical" aria-labelledby={`${uid}-h`}>
            {SOURCES.map((s, i) => (
              <button
                key={s.id}
                ref={(el) => {
                  nodeRefs.current[i] = el;
                }}
                type="button"
                role="tab"
                id={`${uid}-tab-${s.id}`}
                aria-controls={`${uid}-panel-${s.id}`}
                aria-selected={i === active}
                tabIndex={i === active ? 0 : -1}
                className="hiw-node"
                onClick={() => pick(i)}
                onKeyDown={(e) => onKeyDown(e, i)}
              >
                <span className="hiw-node-head">
                  <s.Icon size={17} strokeWidth={1.9} aria-hidden="true" />
                  <span>{s.label}</span>
                </span>
                <span className="hiw-node-body">
                  <span className="hiw-node-value">{s.value}</span>
                  <span className="hiw-preview" aria-hidden="true">
                    {s.preview}
                  </span>
                </span>
              </button>
            ))}
          </div>

          <span className="hiw-drop" aria-hidden="true" />

          <div className="hiw-hub">
            <div className="hiw-hub-head" ref={hubRef}>
              <IkonKopilot className="size-7" />
              <b>Kopilot</b>
            </div>
            <div className="hiw-panels">
              {SOURCES.map((s, i) => (
                <div
                  key={s.id}
                  role="tabpanel"
                  id={`${uid}-panel-${s.id}`}
                  aria-labelledby={`${uid}-tab-${s.id}`}
                  className="hiw-panel"
                  data-on={i === active}
                >
                  <h3>{s.output}</h3>
                  <dl>
                    {s.rows.map((r) => (
                      <div key={r.k} data-strong={r.strong}>
                        <dt>{r.k}</dt>
                        <dd>
                          {r.v}
                          {r.mark ? (
                            <span className="hiw-mark" data-mark={r.mark}>
                              {r.mark === "ok" ? (
                                <Check size={13} strokeWidth={2.4} aria-hidden="true" />
                              ) : (
                                <CirclePause size={13} strokeWidth={2.2} aria-hidden="true" />
                              )}
                              {r.mark === "hold" ? "Ditahan" : s.id === "stok" ? "Dipilih" : "Aman"}
                            </span>
                          ) : null}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </Pentas>
  );
}

const CSS = `
.hiw{--ink:var(--cb-text);--mute:var(--cb-muted);--line:var(--cb-line-2);--soft:#f3f3f1;--aksen:#251C18;--ease:cubic-bezier(.22,1,.36,1);
  background:#f8f8f6;color:var(--ink);font-size:15px;line-height:1.5}
.hiw *{box-sizing:border-box}
.hiw :is(h2,h3,p,dl,dd){margin:0}
.hiw svg{flex:none}
.hiw .hiw-in{width:100%;max-width:1840px;margin-inline:auto;padding-inline:var(--sisi);display:grid;gap:32px}

.hiw h2{font-size:clamp(32px,3.9vw,54px);font-weight:600;line-height:1.04;letter-spacing:-.04em;text-wrap:balance}
.hiw .hiw-lead{margin-top:16px;max-width:34em;font-size:16px;line-height:1.6;color:var(--mute);text-wrap:pretty}
.hiw .hiw-status{display:grid;margin-top:28px}
.hiw .hiw-status p{grid-area:1/1;display:flex;align-items:center;gap:14px;opacity:0;visibility:hidden;transition:opacity .22s,visibility 0s .22s}
.hiw .hiw-status p[data-on=true]{opacity:1;visibility:visible;transition:opacity .22s}
.hiw .hiw-status b{display:block;font-weight:600;color:var(--ink)}
.hiw .hiw-status p>span:last-child{color:var(--mute)}

.hiw .hiw-canvas{position:relative;display:grid;min-width:0}
.hiw .hiw-wires{display:none}
.hiw .hiw-nodes{position:relative;display:grid;gap:8px;min-width:0}
.hiw .hiw-node{display:grid;gap:8px;width:100%;min-width:0;padding:8px;border:1px solid transparent;border-radius:16px;background:#f1f1ee;color:var(--ink);text-align:left;cursor:pointer;
  transition:background-color .2s,border-color .2s,box-shadow .2s}
.hiw .hiw-node:hover{background:#ebebe8}
.hiw .hiw-node[aria-selected=true]{background:#fff;border-color:var(--aksen);box-shadow:0 0 0 1px var(--aksen),0 10px 24px -14px rgba(37,28,24,.4)}
.hiw .hiw-node:focus-visible{outline:2px solid var(--aksen);outline-offset:3px}
.hiw .hiw-node-head{display:flex;align-items:center;gap:8px;padding:2px 4px 0;font-size:13.5px;font-weight:600;line-height:1.3}
.hiw .hiw-node-head svg{transition:color .2s}
.hiw .hiw-node[aria-selected=true] .hiw-node-head svg{color:var(--aksen)}
.hiw .hiw-node-body{display:grid;gap:8px;padding:8px 10px;border-radius:10px;background:#fff;transition:background-color .2s}
.hiw .hiw-node[aria-selected=true] .hiw-node-body{background:var(--soft)}
.hiw .hiw-node-value{font-size:12.5px;line-height:1.35;color:var(--mute);font-variant-numeric:tabular-nums}
.hiw .hiw-preview{display:none}
.hiw .hiw-preview>span{display:flex;height:6px}
.hiw .hiw-preview i{display:block;border-radius:3px;background:#c9cac6;transition:background-color .2s}
.hiw .hiw-node[aria-selected=true] .hiw-preview i{background:var(--aksen)}
.hiw .hiw-split{gap:3px}
.hiw .hiw-split i{flex-basis:0}
.hiw .hiw-meter{border-radius:3px;background:#ebebe8}
.hiw .hiw-preview .hiw-lines{flex-direction:column;justify-content:space-between;height:10px}
.hiw .hiw-lines i{height:3px}
.hiw .hiw-gate{position:relative;border-radius:3px;background:linear-gradient(90deg,#ebebe8 35%,#d6d7d3 35%)}
.hiw .hiw-gate i{position:absolute;top:-3px;width:3px;height:12px;margin-left:-1px;background:var(--ink)}

.hiw .hiw-drop{position:relative;justify-self:center;width:2px;height:32px;background:var(--aksen)}
.hiw .hiw-drop::after{content:"";position:absolute;left:-3px;top:0;width:8px;height:8px;border-radius:50%;background:var(--aksen)}

.hiw .hiw-hub{position:relative;min-width:0;border:1px solid var(--line);border-radius:20px;background:#fff;box-shadow:0 1px 2px rgba(17,18,17,.04),0 22px 48px -24px rgba(37,28,24,.34)}
.hiw .hiw-hub-head{display:flex;align-items:center;gap:10px;min-height:56px;padding:0 16px;border-bottom:1px solid var(--line);font-size:15px}
.hiw .hiw-hub-head b{font-weight:600}
.hiw .hiw-panels{display:grid;padding:14px 16px 12px}
.hiw .hiw-panel{grid-area:1/1;min-width:0;opacity:0;visibility:hidden;transform:translateY(4px);transition:opacity .16s,transform .16s,visibility 0s .16s}
.hiw .hiw-panel[data-on=true]{opacity:1;visibility:visible;transform:none;transition:opacity .28s var(--ease),transform .28s var(--ease)}
.hiw .hiw-panel h3{font-size:14px;font-weight:600;line-height:1.4}
.hiw .hiw-panel dl{margin-top:6px;font-size:13px}
.hiw .hiw-panel dl>div{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:7px 0}
.hiw .hiw-panel dl>div+div{border-top:1px solid var(--line)}
.hiw .hiw-panel dt{color:var(--mute)}
.hiw .hiw-panel dd{display:inline-flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:2px 8px;text-align:right;font-variant-numeric:tabular-nums}
.hiw .hiw-panel [data-strong=true] :is(dt,dd){color:var(--ink);font-weight:600}
.hiw .hiw-mark{display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;color:var(--ink)}
.hiw .hiw-mark[data-mark=ok]{color:var(--aksen)}
.hiw .hiw-poster{display:grid;grid-template-columns:1fr auto;gap:2px 12px;margin-top:8px;padding:12px 14px;border-radius:12px;background:var(--ink);color:#fff;font-size:15px;line-height:1.3}
.hiw .hiw-poster span{grid-column:1/-1;font-size:12px;color:#c9cac6}
.hiw .hiw-poster b{font-weight:600}

@media (max-width:639.98px){
  .hiw .hiw-nodes{gap:6px}
  .hiw .hiw-node{gap:2px;padding:9px 10px}
  .hiw .hiw-node .hiw-node-body,.hiw .hiw-node[aria-selected=true] .hiw-node-body{padding:0 4px 0 29px;background:none}
}
@media (min-width:640px){
  .hiw .hiw-preview{display:block}
}
@media (min-width:640px) and (max-width:1023.98px){
  .hiw .hiw-nodes{grid-template-columns:repeat(6,minmax(0,1fr))}
  .hiw .hiw-node{grid-column:span 2;align-content:start}
  .hiw .hiw-node:nth-child(n+4){grid-column:span 3}
}
@media (min-width:1024px){
  .hiw .hiw-in{grid-template-columns:minmax(0,32fr) minmax(0,68fr);gap:0;align-items:center}
  .hiw .hiw-copy{padding-right:40px}
  .hiw .hiw-canvas{grid-template-columns:minmax(0,43fr) minmax(0,17fr) minmax(0,40fr);align-items:center}
  .hiw .hiw-wires{display:block;position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
  .hiw .hiw-nodes{gap:12px}
  .hiw .hiw-node{width:80%}
  .hiw .hiw-node:nth-child(1){margin-left:9%}
  .hiw .hiw-node:nth-child(2){margin-left:20%}
  .hiw .hiw-node:nth-child(3){margin-left:12%}
  .hiw .hiw-node:nth-child(4){margin-left:0}
  .hiw .hiw-node:nth-child(5){margin-left:16%}
  .hiw .hiw-drop{visibility:hidden}
  .hiw .hiw-hub{margin-top:56px}
}
@media (min-width:1024px) and (max-width:1199.98px){
  .hiw .hiw-copy{padding-right:28px}
  .hiw .hiw-canvas{grid-template-columns:minmax(0,46fr) minmax(0,14fr) minmax(0,40fr)}
  .hiw .hiw-node{width:86%}
  .hiw .hiw-node:nth-child(2){margin-left:14%}
  .hiw .hiw-node:nth-child(5){margin-left:12%}
}
@media (min-width:1024px) and (max-height:700px){
  .hiw .hiw-nodes{gap:8px}
  .hiw .hiw-node{gap:4px;padding:6px}
  .hiw .hiw-node-body{padding-block:6px}
  .hiw .hiw-preview{display:none}
  .hiw .hiw-hub{margin-top:24px}
}

.hiw .hiw-wires path{fill:none;stroke-linecap:round}
.hiw .hiw-wire{stroke:#c4c6c1;stroke-width:1.5}
.hiw .hiw-bead{stroke:#9a9d98;stroke-width:7;stroke-dasharray:0 50;visibility:hidden}
.hiw g{transition:opacity .25s}
.hiw g[data-dim=true]{opacity:.75}
.hiw .hiw-live .hiw-wire{stroke:var(--aksen);stroke-width:2;stroke-dasharray:100 100}
.hiw .hiw-live .hiw-bead{stroke:var(--aksen);stroke-width:9;stroke-dasharray:0 34}
@keyframes hiw-flow{to{stroke-dashoffset:-100}}
@keyframes hiw-flow-live{to{stroke-dashoffset:-102}}
@keyframes hiw-draw{from{stroke-dashoffset:100}to{stroke-dashoffset:0}}
@keyframes hiw-fall{from{transform:translateY(-4px)}to{transform:translateY(28px)}}
@media (prefers-reduced-motion:no-preference){
  .hiw .hiw-bead{visibility:visible;animation:hiw-flow 7s linear infinite paused}
  .hiw .hiw-live .hiw-wire{animation:hiw-draw .45s var(--ease) both}
  .hiw .hiw-live .hiw-bead{animation:hiw-flow-live 4.5s linear infinite paused}
  .hiw .hiw-drop::after{animation:hiw-fall 1.6s linear infinite paused}
  .hiw [data-run=true] .hiw-bead,.hiw [data-run=true] .hiw-drop::after{animation-play-state:running}
}
@media (prefers-reduced-motion:reduce){
  .hiw *{transition-duration:.01ms!important;transition-delay:0s!important}
}
`;
