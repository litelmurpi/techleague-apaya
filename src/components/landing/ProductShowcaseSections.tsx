"use client";

/*
 * Three dark landing bands, interleaved with Cairn's light sections:
 *   #perbandingan  sticky aside + three stacked sheets that replay their live windows
 *   #divisi        four division tabs (keyboard tablist, autoplay) with a thread that plays message by message
 *   #galeri        pinned horizontal rail of seven live product scenes (native swipe below 1024px)
 * Styles: ./nalarx-sections.css (scoped under .ob-root). Choreography: ./showcase/scenes.ts.
 */
import * as React from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import {
  ArrowLeft,
  ArrowRight,
  AtSign,
  BookOpen,
  Calculator,
  CalendarClock,
  Check,
  CheckCheck,
  FileText,
  Hash,
  ImageIcon,
  Inbox,
  Lock,
  MessageCircle,
  Mic,
  Package,
  Paintbrush,
  Percent,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Store,
  Truck,
  UserCheck,
  Users,
  Wallet,
  Workflow,
} from "lucide-react";
import "./nalarx-sections.css";
import { GALLERY_SCENES, pillarReplay, playThread } from "./showcase/scenes";
import { loopWhileVisible, Stage, Stop } from "./showcase/stage-player";

/* agent avatars: one role glyph per agent, tinted with that agent's colour on the dark tile */
type AgentId = "hq" | "fin" | "ops" | "cre";
const AGENT: Record<AgentId, { name: string; Icon: typeof Workflow; tint: string }> = {
  hq: { name: "HQ Orchestrator", Icon: Workflow, tint: "#c4a5ff" },
  fin: { name: "Finance Agent", Icon: Calculator, tint: "#a5b4fc" },
  ops: { name: "Ops Agent", Icon: Package, tint: "#5eead4" },
  cre: { name: "Creative Agent", Icon: Paintbrush, tint: "#f9a8d4" },
};

function Av({ a, size = 36 }: { a: AgentId; size?: number }) {
  const { Icon, tint } = AGENT[a];
  return (
    <span className="ob-av" style={{ width: size, height: size, color: tint }} aria-hidden="true">
      <Icon size={Math.round(size * 0.56)} strokeWidth={size < 26 ? 2.25 : 2} />
    </span>
  );
}

const GAL_N = 7;

if (typeof window !== "undefined") gsap.registerPlugin(ScrollTrigger);

function usePrefersReducedMotion() {
  const [reduced, setReduced] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

/* while a dark band sits under the sticky site header, mark <html> so the header switches to its dark colours */
const darkUnderNav = new Set<Element>();
function useNavOverDark(rootRef: React.RefObject<HTMLElement | null>) {
  React.useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let io: IntersectionObserver | null = null;
    const sync = () => document.documentElement.toggleAttribute("data-ob-dark", darkUnderNav.size > 0);
    const watch = () => {
      io?.disconnect();
      // only the top 68px strip (the header) counts as the observed area
      io = new IntersectionObserver(
        ([e]) => {
          if (e.isIntersecting) darkUnderNav.add(el);
          else darkUnderNav.delete(el);
          sync();
        },
        { rootMargin: `0px 0px -${Math.max(0, window.innerHeight - 68)}px 0px` },
      );
      io.observe(el);
    };
    watch();
    window.addEventListener("resize", watch);
    return () => {
      window.removeEventListener("resize", watch);
      io?.disconnect();
      darkUnderNav.delete(el);
      sync();
    };
  }, [rootRef]);
}

/* reveal ([data-on]) blocks once they enter the viewport */
function useReveal(rootRef: React.RefObject<HTMLElement | null>) {
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          (e.target as HTMLElement).dataset.on = "true";
          io.unobserve(e.target);
        }
      },
      { threshold: 0.2 },
    );
    root.querySelectorAll<HTMLElement>('[data-on="false"]').forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [rootRef]);
}

/* ======================================================================================
   section 1 (#perbandingan): sticky aside, three stacked sheets with live windows
   ====================================================================================== */

const SHEETS = [
  {
    tone: "blue",
    Icon: BookOpen,
    nav: "Memori usaha",
    title: "Hafal angka Anda",
    body: "Katalog, resep, stok, dan HPP tersimpan di satu tempat. Setiap jawaban berangkat dari angka yang sama.",
  },
  {
    tone: "green",
    Icon: Users,
    nav: "Tim agen divisi",
    title: "Tim yang lapor sendiri",
    body: "Finance, Ops, dan Creative membagi kerja: cek margin, cek stok, siapkan draf PO dan poster.",
  },
  {
    tone: "coral",
    Icon: ShieldCheck,
    nav: "Persetujuan pemilik",
    title: "Anda yang memutuskan",
    body: "Agen hanya menyusun draf. PO terbit setelah OWNER setuju, dan setiap persetujuan tercatat.",
  },
] as const;

function MemoryWindow() {
  const rows = [
    { Icon: BookOpen, k: "Katalog paket", v: "Paket Wisuda" },
    { Icon: Package, k: "Stok Susu Oat", v: "5 L" },
    { Icon: Calculator, k: "HPP master", v: "Rp12.500" },
    { Icon: Percent, k: "Batas margin", v: "35%" },
    { Icon: Wallet, k: "Batas belanja", v: "Rp300.000" },
  ];
  return (
    <div className="ob-lite" data-on="false">
      <div className="ob-lite-head">
        <Store size={15} aria-hidden="true" />
        <span>Kedai Kopi Senja</span>
        <em>Data contoh</em>
      </div>
      <ul className="ob-lite-rows">
        {rows.map(({ Icon, k, v }, i) => (
          <li key={k} style={{ "--k": i } as React.CSSProperties}>
            <Icon size={16} aria-hidden="true" />
            <span>{k}</span>
            <b>{v}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TeamWindow() {
  const posts: Array<{ a: AgentId; time: string; t: string }> = [
    { a: "fin", time: "07:00", t: "Rp18.000 ditahan, margin 30,56% di bawah 35%." },
    { a: "ops", time: "07:02", t: "Susu Oat kurang 10 L. Draf PO FreshDairy siap." },
    { a: "cre", time: "07:05", t: "Poster Rp22.000 siap ditinjau." },
  ];
  return (
    <div className="ob-lite" data-on="false">
      <div className="ob-lite-head">
        <Hash size={15} aria-hidden="true" />
        <span>promo-wisuda</span>
      </div>
      <ul className="ob-lite-posts">
        {posts.map((p, i) => (
          <li key={p.a} style={{ "--k": i } as React.CSSProperties}>
            <Av a={p.a} size={30} />
            <div>
              <p>
                <b>{AGENT[p.a].name}</b> <time>{p.time}</time>
              </p>
              <p>{p.t}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ApprovalWindow() {
  const roles = [
    { Icon: UserCheck, k: "OWNER", v: "Setujui, tolak, atau revisi", ok: true },
    { Icon: Lock, k: "STAFF", v: "Lihat stok, tanpa hak setuju", ok: false },
    { Icon: FileText, k: "Agen AI", v: "Hanya menyusun draf", ok: false },
  ];
  return (
    <div className="ob-lite" data-on="false">
      <div className="ob-lite-head">
        <Truck size={15} aria-hidden="true" />
        <span>Draf PO FreshDairy</span>
        <b className="ob-lite-amt">Rp240.000</b>
      </div>
      <ul className="ob-lite-rows">
        {roles.map(({ Icon, k, v, ok }, i) => (
          <li key={k} style={{ "--k": i } as React.CSSProperties}>
            <Icon size={16} aria-hidden="true" />
            <span>
              <b>{k}</b> {v}
            </span>
            {ok ? <Check size={16} aria-label="Boleh" /> : <Lock size={14} aria-label="Tidak boleh" />}
          </li>
        ))}
      </ul>
      <div className="ob-lite-foot" style={{ "--k": 3 } as React.CSSProperties}>
        <span className="ob-approve" aria-hidden="true">
          <span>Setujui</span>
          <span>
            <Check size={14} /> Disetujui pemilik
          </span>
        </span>
        <span className="ob-lite-note">Tercatat di audit</span>
      </div>
    </div>
  );
}

const SHEET_WINDOWS = [MemoryWindow, TeamWindow, ApprovalWindow];

export function ShowcaseComparisonSection() {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const reduced = usePrefersReducedMotion();
  useReveal(rootRef);
  useNavOverDark(rootRef);
  const [active, setActive] = React.useState(0);
  const marks = React.useRef<Array<HTMLSpanElement | null>>([]);

  /* the nav follows whichever sheet has slid at least halfway over the previous one */
  React.useEffect(() => {
    // each trigger stays active from its sheet's arrival to the page end, so the count of active ones is the index
    const triggers: Array<ScrollTrigger | null> = [];
    const sync = () => setActive(triggers.filter((t) => t?.isActive).length);
    marks.current.forEach((el, i) => {
      const sheet = el?.nextElementSibling as HTMLElement | null;
      if (!el || !sheet || i === 0) return;
      triggers.push(
        ScrollTrigger.create({
          trigger: el,
          start: () => `top ${(parseFloat(getComputedStyle(sheet).top) || 0) + sheet.offsetHeight * 0.5}px`,
          end: "max",
          invalidateOnRefresh: true,
          onToggle: sync,
        }),
      );
    });
    return () => triggers.forEach((t) => t?.kill());
  }, []);

  /* each sheet replays its cascade while it is on screen */
  React.useEffect(() => {
    if (reduced) return;
    const cards = Array.from(rootRef.current?.querySelectorAll<HTMLElement>(".ob-sheet") ?? []);
    const stops = cards.map((c) => loopWhileVisible(c, pillarReplay, { threshold: 0.5, gap: 0 }));
    return () => stops.forEach((s) => s());
  }, [reduced]);

  const goSheet = (i: number) => {
    const el = marks.current[i];
    if (!el) return;
    const sheet = el.nextElementSibling as HTMLElement | null;
    const top = sheet ? parseFloat(getComputedStyle(sheet).top) || 0 : 0;
    window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - top, behavior: reduced ? "auto" : "smooth" });
    setActive(i);
  };

  return (
    <div className="ob-root" ref={rootRef}>
      <section id="perbandingan" className="ob-sec ob-pb" aria-labelledby="ob-pb-h">
        <div className="ob-col ob-pb-grid">
          <div className="ob-pb-aside">
            <h2 id="ob-pb-h" className="ob-h2">
              Asisten yang sudah hafal usaha Anda.
            </h2>
            <p className="ob-kicker">
              <MessageCircle size={20} aria-hidden="true" /> ChatGPT, Claude, dan Gemini mulai dari nol setiap kali ditanya.
            </p>
            <p className="ob-lead">AI Headquarters membaca katalog, stok, dan batas belanja Anda, lalu menahan PO sampai Anda setuju.</p>
            <ol className="ob-pb-nav">
              {SHEETS.map((s, i) => (
                <li key={s.nav}>
                  <button
                    type="button"
                    className="ob-pb-link"
                    data-tone={s.tone}
                    aria-current={active === i ? "step" : undefined}
                    onClick={() => goSheet(i)}
                  >
                    <s.Icon size={18} aria-hidden="true" />
                    {s.nav}
                  </button>
                </li>
              ))}
            </ol>
          </div>
          <div className="ob-pb-stack">
            {SHEETS.map((s, i) => {
              const Win = SHEET_WINDOWS[i];
              return (
                <React.Fragment key={s.nav}>
                  <span className="ob-pb-mark" ref={(el) => void (marks.current[i] = el)} aria-hidden="true" />
                  <article className="ob-sheet" data-tone={s.tone} style={{ "--i": i } as React.CSSProperties} aria-label={s.nav}>
                    <Win />
                    <div className="ob-sheet-copy">
                      <h3>{s.title}</h3>
                      <p>{s.body}</p>
                    </div>
                  </article>
                </React.Fragment>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}

/* ======================================================================================
   section 2 (#divisi): four division tabs, a thread that plays message by message
   ====================================================================================== */

type Row =
  | { k: "me"; t: string; time: string }
  | { k: "sys"; t: string }
  | { k: "ag"; a: AgentId; time: string; t: string; x?: React.ReactNode };

function MarginBars() {
  const opts = [
    { p: "Rp22.000", m: "43,18%", w: 100, ok: true },
    { p: "Rp20.000", m: "37,50%", w: 87, ok: true },
    { p: "Rp19.500", m: "35,90%", w: 83, ok: true },
    { p: "Rp18.000", m: "30,56%", w: 71, ok: false },
  ];
  return (
    <div className="ob-att ob-bars-att" role="table" aria-label="Margin per opsi harga">
      {opts.map((o) => (
        <div key={o.p} role="row" data-ok={o.ok}>
          <span role="cell">{o.p}</span>
          <i style={{ width: `${o.w}%` }} aria-hidden="true" />
          <span role="cell">{o.m}</span>
        </div>
      ))}
    </div>
  );
}

function PoCard({ note }: { note: string }) {
  return (
    <div className="ob-att ob-po">
      <div>
        <Truck size={16} aria-hidden="true" />
        <b>Draf PO · FreshDairy</b>
        <span className="ob-pill" data-tone="warn">
          Menunggu Anda
        </span>
      </div>
      <p>Susu Oat 10 L · Rp240.000</p>
      <p className="ob-muted">{note}</p>
    </div>
  );
}

function FileChip() {
  return (
    <div className="ob-att ob-file">
      <span className="ob-file-thumb" aria-hidden="true">
        <b>Rp22.000</b>
      </span>
      <span>
        <b>poster-paket-wisuda.png</b>
        <span className="ob-muted">Poster PNG · harga dari data</span>
      </span>
    </div>
  );
}

const DIVS: Array<{ id: string; Icon: typeof MessageCircle; label: string; title: string; body: string; tag: string; thread: Row[] }> = [
  {
    id: "hq",
    Icon: MessageCircle,
    label: "HQ",
    title: "Satu tujuan, tiga divisi bergerak",
    body: "Tulis tujuan promo sekali. HQ membagi tugas ke Finance, Ops, dan Creative, lalu menahan apa pun yang butuh persetujuan Anda.",
    tag: "Chat HQ",
    thread: [
      { k: "me", time: "09:40", t: "Siapkan 50 Paket Wisuda Rp18.000 Sabtu ini." },
      { k: "sys", t: "HQ membagi tugas ke Finance, Ops, dan Creative" },
      { k: "ag", a: "fin", time: "09:41", t: "Ditahan dulu. HPP Rp12.500, jadi margin di Rp18.000 hanya 30,56% (batas 35%).", x: <MarginBars /> },
      { k: "me", time: "09:43", t: "Pakai Rp22.000, lanjutkan." },
      { k: "ag", a: "ops", time: "09:44", t: "Susu Oat kurang 10 L. FreshDairy lebih hemat dari KopiSupply Rp260.000.", x: <PoCard note="Di bawah batas belanja Rp300.000" /> },
      { k: "ag", a: "cre", time: "09:45", t: "Poster Rp22.000 sudah jadi.", x: <FileChip /> },
    ],
  },
  {
    id: "fin",
    Icon: Calculator,
    label: "Finance",
    title: "Margin dicek sebelum harga dipasang",
    body: "Panggil @Finance untuk HPP, margin, dan pilihan harga. Angkanya dihitung sistem, agen menjelaskan.",
    tag: "@Finance · P1",
    thread: [
      { k: "me", time: "10:02", t: "@Finance Rp18.000 untuk Paket Wisuda aman?" },
      { k: "ag", a: "fin", time: "10:02", t: "Belum aman. HPP Rp12.500, margin di Rp18.000 hanya 30,56%." },
      { k: "ag", a: "fin", time: "10:03", t: "Batas bawahnya Rp19.231. Pilihan praktis:", x: <MarginBars /> },
      { k: "me", time: "10:04", t: "Kalau Rp22.000?" },
      { k: "ag", a: "fin", time: "10:04", t: "Margin 43,18%, laba Rp9.500 per paket. Lolos batas 35%." },
    ],
  },
  {
    id: "ops",
    Icon: Package,
    label: "Ops",
    title: "Stok kurang langsung jadi draf PO",
    body: "@Ops membandingkan supplier dan menyiapkan draf PO di bawah batas belanja. PO baru terbit setelah Anda setuju.",
    tag: "@Ops · P1",
    thread: [
      { k: "me", time: "11:15", t: "@Ops stok cukup untuk 50 paket?" },
      { k: "ag", a: "ops", time: "11:15", t: "Susu Oat ada 5 L, butuh 15 L. Kurang 10 L." },
      { k: "ag", a: "ops", time: "11:16", t: "FreshDairy Rp240.000, KopiSupply Rp260.000. Saya pilih yang lebih hemat.", x: <PoCard note="KopiSupply Rp260.000 sebagai cadangan" /> },
      { k: "sys", t: "Draf PO menunggu persetujuan pemilik" },
    ],
  },
  {
    id: "cre",
    Icon: ImageIcon,
    label: "Creative",
    title: "Poster jadi, hasil promo tercatat",
    body: "@Creative merender poster dari harga yang Anda pilih. Setelah promo, penjualan riil dibandingkan dengan target.",
    tag: "@Creative · P1",
    thread: [
      { k: "me", time: "13:20", t: "@Creative buatkan poster Paket Wisuda Rp22.000." },
      { k: "ag", a: "cre", time: "13:21", t: "Poster selesai. Nominal diambil dari data, bukan diketik ulang.", x: <FileChip /> },
      { k: "me", time: "17:10", t: "Hasil promo Sabtu?" },
      { k: "sys", t: "Creative meneruskan evaluasi ke Finance" },
      { k: "ag", a: "fin", time: "17:10", t: "Terjual 40 dari 50 paket. Omzet Rp880.000, laba kotor Rp380.000." },
    ],
  },
];

function Thread({ rows }: { rows: Row[] }) {
  return (
    <div className="ob-thread">
      {rows.map((r, i) =>
        r.k === "sys" ? (
          <div key={i} className="ob-row is-sys">
            <span>{r.t}</span>
          </div>
        ) : r.k === "me" ? (
          <div key={i} className="ob-row is-me">
            <p className="ob-bubble">{r.t}</p>
            <time>{r.time}</time>
          </div>
        ) : (
          <div key={i} className="ob-row">
            <Av a={r.a} />
            <div className="ob-row-body">
              <p className="ob-row-meta">
                <b>{AGENT[r.a].name}</b> <time>{r.time}</time>
              </p>
              <p>{r.t}</p>
              {r.x}
            </div>
          </div>
        ),
      )}
    </div>
  );
}

const TAB_MS = 12000;

export function ShowcaseDivisionsSection() {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const reduced = usePrefersReducedMotion();
  useNavOverDark(rootRef);
  const secRef = React.useRef<HTMLElement | null>(null);
  const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const [tab, setTab] = React.useState(0);
  const [runKey, setRunKey] = React.useState(0);
  const [inView, setInView] = React.useState(false);
  const [held, setHeld] = React.useState(false);
  const [hovered, setHovered] = React.useState(false);
  React.useEffect(() => {
    const el = secRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.35 });
    io.observe(el);
    // the progress fill pauses while the pointer rests on the section
    const enter = () => setHovered(true);
    const leave = () => setHovered(false);
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);
    return () => {
      io.disconnect();
      el.removeEventListener("pointerenter", enter);
      el.removeEventListener("pointerleave", leave);
    };
  }, []);
  const playing = inView && !reduced && !held && !hovered;

  /* the open thread plays message by message once on screen (reduced motion: shown whole) */
  React.useEffect(() => {
    const panel = rootRef.current?.querySelector<HTMLElement>("#ob-div-panel");
    if (!panel) return;
    const sc = panel.querySelector<HTMLElement>(".ob-thread");
    if (reduced) {
      if (sc) sc.scrollTop = sc.scrollHeight;
      return;
    }
    const stage = new Stage(panel);
    const run = () => playThread(stage).catch((e) => e instanceof Stop || console.error(e));
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        io.disconnect();
        void run();
      },
      { threshold: 0.3 },
    );
    io.observe(sc ?? panel);
    return () => {
      io.disconnect();
      stage.stop();
    };
  }, [runKey, reduced]);

  const pickTab = (i: number, auto = false) => {
    setTab(i);
    setRunKey((k) => k + 1);
    if (!auto) setHeld(true);
  };
  const onTabKey = (e: React.KeyboardEvent<HTMLButtonElement>, i: number) => {
    let next = i;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (i + 1) % 4;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (i + 3) % 4;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = 3;
    else return;
    e.preventDefault();
    pickTab(next);
    tabRefs.current[next]?.focus();
  };
  const d = DIVS[tab];

  return (
    <div className="ob-root" ref={rootRef}>
      <section id="divisi" className="ob-sec ob-div" ref={secRef} aria-labelledby="ob-div-h">
        <div className="ob-col">
          <div className="ob-div-head">
            <h2 id="ob-div-h" className="ob-h2">
              Pilih divisi, lihat agennya bekerja.
            </h2>
            <p className="ob-lead">Di Chat HQ, panggil @Finance, @Ops, atau @Creative. Izin aksesnya mengikuti peran Anda.</p>
          </div>
          <div className="ob-tabs" role="tablist" aria-label="Divisi agen">
            {DIVS.map((t, i) => (
              <button
                key={t.id}
                ref={(el) => void (tabRefs.current[i] = el)}
                type="button"
                role="tab"
                id={`ob-div-tab-${t.id}`}
                aria-selected={tab === i}
                aria-controls="ob-div-panel"
                tabIndex={tab === i ? 0 : -1}
                className="ob-tab"
                onClick={() => pickTab(i)}
                onKeyDown={(e) => onTabKey(e, i)}
              >
                <t.Icon size={17} aria-hidden="true" />
                {t.label}
                {tab === i && !held && !reduced ? (
                  <span
                    key={runKey}
                    className="ob-tab-fill"
                    aria-hidden="true"
                    style={{ animationDuration: `${TAB_MS}ms`, animationPlayState: playing ? "running" : "paused" }}
                    onAnimationEnd={() => pickTab((i + 1) % 4, true)}
                  />
                ) : null}
              </button>
            ))}
          </div>
          <div className="ob-card ob-div-card" id="ob-div-panel" role="tabpanel" aria-labelledby={`ob-div-tab-${d.id}`}>
            <div className="ob-div-copy">
              <span className="ob-tag">
                {d.id === "hq" ? <MessageCircle size={14} aria-hidden="true" /> : <AtSign size={14} aria-hidden="true" />}
                {d.tag}
              </span>
              <h3 className="ob-h3">{d.title}</h3>
              <p className="ob-body">{d.body}</p>
            </div>
            <div className="ob-win ob-div-win">
              <div className="ob-win-head">
                <Hash size={16} aria-hidden="true" />
                <b>promo-wisuda</b>
                <span className="ob-av-stack" aria-hidden="true">
                  <Av a="hq" size={24} />
                  <Av a="fin" size={24} />
                  <Av a="ops" size={24} />
                  <Av a="cre" size={24} />
                </span>
                <em className="ob-chip">Data contoh</em>
              </div>
              <Thread key={tab} rows={d.thread} />
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

/* ======================================================================================
   section 3 (#galeri): 01 / 07 rail, desktop scroll pin + scrub, live scene loops
   ====================================================================================== */

function Ptr() {
  return (
    <div className="fe-ptr-layer" aria-hidden="true">
      <svg className="fe-ptr" width="22" height="22" viewBox="0 0 24 24">
        <path d="M5 3l14 8-6.2 1.6L9.6 19z" fill="#fff" stroke="#111" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

type FeedItem = { who: AgentId | "owner" | "staff" | "sys"; name: string; time: string; t: string; tag: string; pill: string; tone: "ok" | "warn" | "bad" | "info" };

function Feed({ Icon, head, sub, items }: { Icon: typeof Users; head: string; sub: string; items: FeedItem[] }) {
  return (
    <div className="ob-win ob-gwin">
      <div className="ob-win-head">
        <Icon size={16} aria-hidden="true" />
        <b>{head}</b>
        <span className="ob-muted">{sub}</span>
      </div>
      <ul className="ob-feed">
        {items.map((f) => (
          <li key={f.time + f.t}>
            {f.who === "owner" || f.who === "staff" ? (
              <span className="ob-av ob-av-me" style={{ width: 32, height: 32 }} aria-hidden="true">
                {f.who === "owner" ? "O" : "S"}
              </span>
            ) : f.who === "sys" ? (
              <span className="ob-av ob-av-sys" style={{ width: 32, height: 32 }} aria-hidden="true">
                <ShieldCheck size={16} />
              </span>
            ) : (
              <Av a={f.who} size={32} />
            )}
            <div>
              <p className="ob-row-meta">
                <b>{f.name}</b> <time>{f.time}</time>
              </p>
              <p>{f.t}</p>
            </div>
            <span className="ob-feed-tag">{f.tag}</span>
            <span className="ob-pill" data-tone={f.tone}>
              {f.pill}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChatScene() {
  const rows = [
    ["Rp18.000", "30,56%", "Rp5.500", "Gagal", "bad"],
    ["Rp19.500", "35,90%", "Rp7.000", "Tipis", "warn"],
    ["Rp20.000", "37,50%", "Rp7.500", "Lolos", "ok"],
    ["Rp22.000", "43,18%", "Rp9.500", "Lolos", "ok"],
  ];
  return (
    <div className="ob-win ob-gwin ob-chat">
      <div className="ob-chat-scroll">
        <div className="ob-msg ob-msg-me">
          <p className="ob-bubble">Kalau Paket Wisuda Rp18.000, marginnya aman?</p>
        </div>
        <div className="ob-msg">
          <p className="ob-row-meta">
            <Av a="fin" size={22} />
            <b>Finance Agent</b>
            <span className="ob-trace">
              <Check size={13} aria-hidden="true" />
              <span className="ob-trace-state">Selesai 1 langkah</span>
              <span className="ob-trace-time">4 dtk</span>
            </span>
          </p>
          <div className="ob-answer-body">
            <p>HPP Paket Wisuda Rp12.500, jadi margin di Rp18.000 hanya 30,56%, di bawah batas 35%. Rp22.000 memberi margin 43,18%.</p>
            <table className="ob-table">
              <thead>
                <tr>
                  <th>Harga</th>
                  <th>Margin</th>
                  <th>Laba/paket</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([p, m, l, s, tone]) => (
                  <tr key={p}>
                    <td>{p}</td>
                    <td>{m}</td>
                    <td>{l}</td>
                    <td>
                      <span className="ob-pill" data-tone={tone}>
                        {s}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <div className="ob-composer">
        <textarea readOnly tabIndex={-1} rows={1} aria-label="Contoh pertanyaan" placeholder="Tanya HQ soal harga, stok, atau promo" />
        <span className="ob-send" aria-hidden="true">
          <Send size={15} />
        </span>
      </div>
    </div>
  );
}

const CHART_REAL = "M0 118 C26 112 40 106 60 102 S96 98 120 92 S156 80 180 78 S216 70 240 64 S276 60 300 52 S336 44 360 38";
const CHART_EST = "M0 128 C30 124 44 121 60 119 S96 116 120 113 S156 106 180 103 S216 98 240 94 S276 90 300 86 S336 80 360 76";

function DashScene() {
  const kpis = [
    { k: "Omzet riil", v: "Rp880.000", d: "80% dari Rp1.100.000", tone: "warn" },
    { k: "Margin kotor", v: "43,18%", d: "▲ 8,18 pp dari batas 35%", tone: "ok" },
    { k: "Paket terjual", v: "40", d: "dari target 50", tone: "warn" },
    { k: "Laba kotor", v: "Rp380.000", d: "▼ Rp95.000 dari target", tone: "bad" },
  ];
  const chans = [
    ["Walk-in outlet", 38],
    ["Pre-order", 30],
    ["Titip kampus", 18],
    ["Lainnya", 14],
  ] as const;
  return (
    <div className="ob-win ob-gwin ob-dash">
      <div className="ob-win-head">
        <Calculator size={16} aria-hidden="true" />
        <b>Evaluasi Paket Wisuda</b>
        <span className="ob-pill">Data sintetis</span>
        <span className="ob-refresh" aria-hidden="true">
          <RefreshCw size={13} />
          <span>Muat ulang</span>
        </span>
      </div>
      <div className="ob-kpis">
        {kpis.map((k) => (
          <div key={k.k} className="ob-kpi">
            <span>{k.k}</span>
            <b>{k.v}</b>
            <em data-tone={k.tone}>{k.d}</em>
          </div>
        ))}
      </div>
      <div className="ob-dash-row">
        <div className="ob-panel">
          <p className="ob-panel-h">
            Omzet kumulatif Sabtu <span className="ob-muted">(ilustrasi)</span>
          </p>
          <svg className="ob-chart" viewBox="0 0 360 140" preserveAspectRatio="none" aria-hidden="true">
            {[20, 50, 80, 110].map((y) => (
              <line key={y} x1="0" x2="360" y1={y} y2={y} />
            ))}
            <path className="ob-line ob-line-est" d={CHART_EST} />
            <path className="ob-line" d={CHART_REAL} />
          </svg>
          <p className="ob-legend">
            <i data-k="real" /> Realisasi <i data-k="est" /> Estimasi
          </p>
        </div>
        <div className="ob-panel">
          <p className="ob-panel-h">
            Penjualan per kanal <span className="ob-muted">(ilustrasi)</span>
          </p>
          <ul className="ob-bars">
            {chans.map(([k, v]) => (
              <li key={k}>
                <span>{k}</span>
                <span className="ob-bar">
                  <i style={{ width: `${v * 2.4}%` }} />
                </span>
                <b>{v}%</b>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

function DocScene() {
  const parts = [
    ["Susu Oat", "Rp7.200"],
    ["Espresso & Gula Aren", "Rp3.800"],
    ["Cup & Kemasan", "Rp1.500"],
    ["Laba kotor/paket", "Rp9.500"],
  ];
  return (
    <div className="ob-win ob-gwin ob-docwin">
      <div className="ob-win-head">
        <FileText size={16} aria-hidden="true" />
        <b>Ringkasan Promo Paket Wisuda</b>
        <span className="ob-doc-status ob-muted">Tersimpan</span>
      </div>
      <div className="ob-doc-split">
        <div className="ob-poster" aria-label="Pratinjau poster">
          <span>Kedai Kopi Senja</span>
          <b>Paket Wisuda</b>
          <strong>Rp22.000</strong>
          <span>Espresso Gula Aren + Susu Oat</span>
        </div>
        <div className="ob-doc">
          <span className="ob-cursor" aria-hidden="true" />
          <h4>Ringkasan Promo Paket Wisuda</h4>
          <div className="ob-doc-stats" data-block>
            <span>
              <b>Rp22.000</b> harga jual
            </span>
            <span>
              <b>50</b> target paket
            </span>
            <span>
              <b>43,18%</b> margin kotor
            </span>
          </div>
          <p data-block>
            Harga awal Rp18.000 ditahan karena margin 30,56% di bawah batas 35%. Draf PO 10 L Susu Oat ke FreshDairy Rp240.000 menunggu persetujuan pemilik.
          </p>
          <table className="ob-table" data-block>
            <tbody>
              {parts.map(([k, v]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="ob-doc-added ob-muted">
            <Check size={13} aria-hidden="true" /> 3 blok ditambahkan oleh Creative Agent
          </p>
        </div>
      </div>
    </div>
  );
}

function FlowScene() {
  return (
    <div className="ob-win ob-gwin ob-flow">
      <div className="ob-win-head">
        <CalendarClock size={16} aria-hidden="true" />
        <b>Cek stok harian</b>
        <span className="ob-pill" data-tone="ok">
          Aktif
        </span>
        <span className="ob-trigger-now" aria-hidden="true">
          <Play size={12} /> Trigger Now
        </span>
      </div>
      <div className="ob-flow-body">
      <div className="ob-flow-grid">
        <svg className="ob-wires" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path className="ob-wire" data-to="2" d="M50 23 L25 40" />
          <path className="ob-wire" data-to="2" d="M50 23 L75 40" />
          <path className="ob-wire" data-to="3" d="M25 59 L50 72" />
          <path className="ob-wire" data-to="3" d="M75 59 L50 72" />
        </svg>
        <div className="ob-node" data-step="1" data-state="done" data-pos="t">
          <p>
            <CalendarClock size={14} aria-hidden="true" /> <b>Jadwal</b>
            <i aria-hidden="true" />
          </p>
          <span>Sen sampai Jum, 07:00 WIB</span>
        </div>
        <div className="ob-node" data-step="2" data-state="done" data-pos="a">
          <p>
            <Av a="ops" size={18} /> <b>Ops Agent</b>
            <i aria-hidden="true" />
          </p>
          <span>Susu Oat 5 L, butuh 15 L</span>
        </div>
        <div className="ob-node" data-step="2" data-state="done" data-pos="b">
          <p>
            <Av a="fin" size={18} /> <b>Finance Agent</b>
            <i aria-hidden="true" />
          </p>
          <span>Margin Rp22.000 lolos 43,18%</span>
        </div>
        <div className="ob-node" data-step="3" data-state="wait" data-end="wait" data-pos="c">
          <p>
            <UserCheck size={14} aria-hidden="true" /> <b>Persetujuan</b>
            <i aria-hidden="true" />
          </p>
          <span>Draf PO FreshDairy Rp240.000?</span>
          <span className="ob-node-btn">Setujui</span>
        </div>
      </div>
      <div className="ob-toasts">
        <div className="ob-toast">
          <Inbox size={15} aria-hidden="true" />
          <span>
            <b>Inbox</b> Pagi! Susu Oat kurang 10 L. Draf PO FreshDairy Rp240.000 menunggu Anda.
          </span>
        </div>
        <div className="ob-toast">
          <UserCheck size={15} aria-hidden="true" />
          <span>
            <b>Approval Queue</b> Draf PO FreshDairy masuk antrean persetujuan.
          </span>
        </div>
      </div>
      </div>
    </div>
  );
}

function ImChat({ app, a, title, msgs }: { app: string; a: AgentId; title: string; msgs: Array<{ me?: boolean; t: string; time: string; voice?: boolean }> }) {
  return (
    <div className="ob-im">
      <div className="ob-win-head">
        <Av a={a} size={24} />
        <b>{title}</b>
        <span className="ob-muted">{app}</span>
      </div>
      <div className="ob-im-body">
        {msgs.map((m, i) => (
          <div key={i} data-wa="msg" className={m.me ? "ob-im-msg is-me" : "ob-im-msg"}>
            {m.voice ? (
              <span className="ob-voice">
                <Mic size={13} aria-hidden="true" /> Pesan suara
              </span>
            ) : null}
            <span>{m.t}</span>
            <time>
              {m.time}
              {m.me ? <CheckCheck size={13} aria-label="Terbaca" /> : null}
            </time>
          </div>
        ))}
      </div>
    </div>
  );
}

function ImScene() {
  return (
    <div className="ob-gwin ob-ims">
      <ImChat
        app="WhatsApp · P2"
        a="fin"
        title="Finance Agent"
        msgs={[
          { me: true, t: "Margin Paket Wisuda aman?", time: "07:02" },
          { t: "Aman. Rp22.000 memberi margin 43,18%, di atas batas 35%.", time: "07:02" },
          { me: true, t: "Siapkan PO-nya.", time: "07:04" },
          { t: "Draf PO PENDING. Setujui di aplikasi, agen tidak bisa menerbitkan PO.", time: "07:04" },
        ]}
      />
      <ImChat
        app="Telegram · P2"
        a="ops"
        title="Ops Agent"
        msgs={[
          { me: true, voice: true, t: "“Kaos Polos cukup untuk 20 paket?”", time: "09:41" },
          { t: "Belum. Stok 12 pcs, butuh 20. Draf PO Rp440.000 siap.", time: "09:41" },
          { me: true, voice: true, t: "“Masih di bawah batas belanja?”", time: "09:42" },
          { t: "Ya, di bawah batas Rp500.000. Menunggu persetujuan pemilik.", time: "09:42" },
        ]}
      />
    </div>
  );
}

const FEED_TEAM: FeedItem[] = [
  { who: "hq", name: "HQ Orchestrator", time: "07:40", t: "Paket Wisuda menunggu OK Anda", tag: "HQ", pill: "Perlu OK Anda", tone: "warn" },
  { who: "cre", name: "Creative Agent", time: "07:31", t: "Poster PNG Rp22.000 dirender", tag: "Poster", pill: "Selesai", tone: "ok" },
  { who: "ops", name: "Ops Agent", time: "07:24", t: "Susu Oat kurang 10 L, draf PO dibuat", tag: "Stok", pill: "Selesai", tone: "ok" },
  { who: "fin", name: "Finance Agent", time: "07:18", t: "Rp22.000 lolos, margin 43,18%", tag: "HPP", pill: "Selesai", tone: "ok" },
  { who: "fin", name: "Finance Agent", time: "07:11", t: "Rp18.000 ditahan, margin 30,56%", tag: "HPP", pill: "Selesai", tone: "ok" },
  { who: "ops", name: "Ops Agent", time: "07:05", t: "Draf PO Kaos Polos Rp440.000", tag: "PO", pill: "Perlu OK Anda", tone: "info" },
];

const FEED_HITL: FeedItem[] = [
  { who: "ops", name: "Toko Ritel Karya Lokal", time: "07:40", t: "PO Kaos Polos 2 pack Rp440.000", tag: "SKU", pill: "PENDING", tone: "warn" },
  { who: "owner", name: "OWNER · Kopi Senja", time: "07:31", t: "PO-20261214-0001 · Rp240.000", tag: "PO", pill: "EXECUTED", tone: "ok" },
  { who: "sys", name: "Sistem", time: "07:24", t: "Cek STALE & idempotency_key lolos", tag: "Hash", pill: "Valid", tone: "ok" },
  { who: "staff", name: "STAFF · Rina", time: "07:18", t: "Coba setujui PO, ditolak 403", tag: "Peran", pill: "Ditolak", tone: "bad" },
  { who: "ops", name: "Ops Agent", time: "07:11", t: "Draf PO FreshDairy Rp240.000", tag: "PO", pill: "PENDING", tone: "info" },
  { who: "fin", name: "Finance Agent", time: "07:02", t: "Margin Rp22.000 lolos 43,18%", tag: "HPP", pill: "Selesai", tone: "ok" },
];

function TeamFeed() {
  return <Feed Icon={Users} head="Aktivitas agen" sub="4 agen bekerja" items={FEED_TEAM} />;
}

function HitlFeed() {
  return <Feed Icon={ShieldCheck} head="Antrean persetujuan PO" sub="F&B dan ritel" items={FEED_HITL} />;
}

const GALLERY: Array<{ title: string; body: string; scene: () => React.JSX.Element }> = [
  {
    title: "Satu tim agen untuk tiap divisi",
    body: "Finance, Ops, dan Creative bekerja dari data usaha Anda dan bertanya dulu sebelum bertindak.",
    scene: TeamFeed,
  },
  {
    title: "Tanya bebas, dapat angka nyata",
    body: "Tanya dengan bahasa sehari-hari. HQ menjawab dengan angka dari data Anda dan menunjukkan langkah tiap agen.",
    scene: ChatScene,
  },
  {
    title: "Evaluasi pasca-promo, otomatis",
    body: "Catat penjualan riil. HQ menghitung omzet, HPP riil, laba kotor, dan pencapaian target.",
    scene: DashScene,
  },
  {
    title: "Poster dan ringkasan, tanpa salah ketik",
    body: "Nominal diambil dari data. Saat harga berubah, poster lama ditandai OUTDATED dan dibuat ulang.",
    scene: DocScene,
  },
  {
    title: "Cek rutin yang berjalan sendiri (P1)",
    body: "Cek stok dan margin berjalan sesuai jadwal WIB. Temuan masuk Inbox, pembelian tetap menunggu Anda.",
    scene: FlowScene,
  },
  {
    title: "Roadmap P2: jawaban di aplikasi chat Anda",
    body: "Pemilik bertanya lewat WhatsApp atau Telegram, dengan izin akses yang sama seperti di aplikasi.",
    scene: ImScene,
  },
  {
    title: "Satu gerbang persetujuan, dua jenis usaha",
    body: "Agen hanya menyiapkan draf. OWNER menyetujui, STAFF ditolak di server, data STALE diblokir.",
    scene: HitlFeed,
  },
];

export function ShowcaseGallerySection() {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const reduced = usePrefersReducedMotion();
  useNavOverDark(rootRef);

  /* app windows scale down to fit their stage (width and height) */
  React.useEffect(() => {
    const els = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-fit]") ?? []);
    const fit = () => {
      for (const el of els) {
        const box = el.parentElement?.getBoundingClientRect();
        if (!box?.width || !box.height) continue;
        // narrow stages lay the scene out at a phone-sized design box instead of shrinking the desktop one
        const [dw, dh] = ((box.width < 560 ? el.dataset.fitM : el.dataset.fit) ?? "").split(",").map(Number);
        if (!dw || !dh) continue;
        const s = Math.min(1, box.width / dw, box.height / dh);
        el.style.width = el.style.height = `${(100 / s).toFixed(3)}%`;
        el.style.transform = s < 1 ? `scale(${s.toFixed(6)})` : "";
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    els.forEach((el) => el.parentElement && ro.observe(el.parentElement));
    return () => ro.disconnect();
  }, []);

  /* gallery rail with prev/next and a live counter */
  const trackRef = React.useRef<HTMLDivElement | null>(null);
  const cardRefs = React.useRef<Array<HTMLElement | null>>([]);
  const [gal, setGal] = React.useState(0);
  const targetLeft = React.useRef<number | null>(null);
  const galRef = React.useRef<HTMLElement | null>(null);
  const galSt = React.useRef<ScrollTrigger | null>(null);
  const goCard = (i: number) => {
    const next = Math.max(0, Math.min(GAL_N - 1, i));
    const track = trackRef.current;
    const card = cardRefs.current[next];
    setGal(next);
    if (!track || !card) return;
    const pad = parseFloat(getComputedStyle(track).scrollPaddingInlineStart) || 0;
    const max = track.scrollWidth - track.clientWidth;
    const left = Math.min(max, Math.max(0, card.offsetLeft - track.offsetLeft - pad));
    targetLeft.current = left;
    window.setTimeout(() => {
      if (targetLeft.current === left) targetLeft.current = null;
    }, 1600);
    // pinned (desktop): the page scroll drives the rail, so move the page to that card's offset
    const st = galSt.current;
    if (st) {
      // pinned: the counter is the scrub progress, so card i sits at progress i / (N - 1)
      targetLeft.current = null;
      window.scrollTo({ top: st.start + (next / (GAL_N - 1)) * (st.end - st.start), behavior: "smooth" });
      return;
    }
    track.scrollTo({ left, behavior: reduced ? "auto" : "smooth" });
  };
  /*
   * desktop: vertical scroll pins the gallery and scrubs the rail 01 → 07.
   * ponytail: the pin is CSS sticky (.ob-gal-pin) inside a section grown by the rail's overflow;
   * ScrollTrigger only owns progress and the scrub, so no fixed-position pin has to escape any ancestor.
   */
  React.useEffect(() => {
    const sec = galRef.current;
    const track = trackRef.current;
    if (!sec || !track) return;
    const mm = gsap.matchMedia();
    mm.add("(min-width: 1024px) and (prefers-reduced-motion: no-preference)", () => {
      const maxX = () => Math.max(0, track.scrollWidth - track.clientWidth);
      const size = () => sec.style.setProperty("--gl-x", `${maxX()}px`);
      sec.classList.add("is-pinned");
      track.scrollLeft = 0;
      size();
      ScrollTrigger.addEventListener("refreshInit", size);
      const tween = gsap.to(track, {
        scrollLeft: maxX,
        ease: "none",
        scrollTrigger: { trigger: sec, start: "top top", end: () => `+=${maxX()}`, scrub: 0.6, invalidateOnRefresh: true },
      });
      galSt.current = tween.scrollTrigger ?? null;
      // layout just changed (and fonts may still swap): re-measure every trigger, others included
      const raf = requestAnimationFrame(() => ScrollTrigger.refresh());
      let live = true;
      void document.fonts?.ready.then(() => live && ScrollTrigger.refresh());
      return () => {
        live = false;
        cancelAnimationFrame(raf);
        ScrollTrigger.removeEventListener("refreshInit", size);
        galSt.current = null;
        sec.classList.remove("is-pinned");
        sec.style.removeProperty("--gl-x");
      };
    });
    return () => mm.revert();
  }, []);
  /* every stage runs its own live loop while it is in view on the rail */
  React.useEffect(() => {
    if (reduced) return;
    const stops = cardRefs.current.map((card, i) => {
      const stage = card?.querySelector<HTMLElement>(".ob-stage");
      return stage && GALLERY_SCENES[i] ? loopWhileVisible(stage, GALLERY_SCENES[i], { threshold: 0.6 }) : null;
    });
    return () => stops.forEach((s) => s?.());
  }, [reduced]);

  const onTrackScroll = () => {
    const track = trackRef.current;
    if (!track) return;
    // pinned: wide screens cannot bring the last cards to the left edge, so count by scrub progress
    const st = galSt.current;
    if (st) {
      const max = track.scrollWidth - track.clientWidth;
      setGal(Math.round((max > 0 ? track.scrollLeft / max : 0) * (GAL_N - 1)));
      return;
    }
    // a button-driven scroll owns the counter until it lands
    if (targetLeft.current !== null) {
      if (Math.abs(track.scrollLeft - targetLeft.current) > 2) return;
      targetLeft.current = null;
      return;
    }
    const pad = parseFloat(getComputedStyle(track).scrollPaddingInlineStart) || 0;
    let best = 0;
    let diff = Infinity;
    cardRefs.current.forEach((c, i) => {
      if (!c) return;
      const dd = Math.abs(c.offsetLeft - track.offsetLeft - pad - track.scrollLeft);
      if (dd < diff) {
        diff = dd;
        best = i;
      }
    });
    if (track.scrollLeft >= track.scrollWidth - track.clientWidth - 2) best = GAL_N - 1;
    setGal(best);
  };

  const pad2 = (n: number) => String(n).padStart(2, "0");

  return (
    <div className="ob-root" ref={rootRef}>
      <section id="galeri" className="ob-sec ob-gal" ref={galRef} aria-labelledby="ob-gal-h">
        <div className="ob-gal-pin">
          <div className="ob-col ob-gal-head">
            <h2 id="ob-gal-h" className="ob-h2">
              Harga aman, stok terjaga, poster siap, hasil terukur.
            </h2>
            <div className="ob-gal-ctl">
              <span className="ob-count" aria-live="polite">
                <b>{pad2(gal + 1)}</b> / {pad2(GAL_N)}
              </span>
              <button type="button" className="ob-round" aria-label="Kartu sebelumnya" disabled={gal === 0} onClick={() => goCard(gal - 1)}>
                <ArrowLeft size={18} aria-hidden="true" />
              </button>
              <button type="button" className="ob-round" aria-label="Kartu berikutnya" disabled={gal === GAL_N - 1} onClick={() => goCard(gal + 1)}>
                <ArrowRight size={18} aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="ob-gal-track" ref={trackRef} onScroll={onTrackScroll} tabIndex={0} aria-label="Galeri kemampuan, geser ke samping">
            {GALLERY.map((g, i) => (
              <article
                key={g.title}
                className="ob-card ob-gal-card"
                ref={(el) => void (cardRefs.current[i] = el)}
                aria-roledescription="kartu"
                aria-label={`${pad2(i + 1)} dari ${pad2(GAL_N)}: ${g.title}`}
              >
                <div className="ob-stage">
                  <div className="ob-fit" data-fit="720,400" data-fit-m="400,500">
                    <g.scene />
                    <Ptr />
                  </div>
                </div>
                <div className="ob-gal-copy">
                  <h3 className="ob-h3">{g.title}</h3>
                  <p className="ob-body">{g.body}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
