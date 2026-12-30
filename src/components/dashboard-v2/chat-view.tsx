"use client";
// Chat HQ: percakapan dengan karakter agen. Jawaban dan kartunya dari server; uraian hitungannya disusun di alur.ts.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useReducedMotion } from "motion/react";
import { ArrowUp, Check, BadgeCheck, Calculator, ChevronsRight, CircleAlert, ClipboardCheck, CornerDownRight, Database, History, Image as ImageIcon, ListChecks, Package, PackagePlus, Scale, Search, ShieldCheck, Tags, SquarePen, Store, TrendingUp, Truck, type LucideIcon } from "lucide-react";
import { formatQty, formatRupiah } from "@/lib/umkm-engine";
import type { AgentKey, Card, ChatMessage, Workspace } from "./kedai";
import type { LiveRun } from "@/lib/ai-chat-view";
import { pintu, useKirim, type HasilChat, type IsiChat } from "./pintu";
import { PosterSvg } from "@/components/dashboard/poster";
import { Markdown, StreamingText, ThinkingState, type TraceNode } from "@/components/ui/ai-agent-response";
import { draftsForCard, threadMessages, threadNeedsAction } from "./hq-chat-model";
import { Karakter, Kotak, PanelKanan, persen, type Panel, type Tujuan } from "./bagian";
import { STATUS_BELANJA, bahan, terbuka } from "./belanja";
import type { PoDraft } from "@/lib/workspace-model";
import { priceChoiceText } from "@/lib/workspace-model";
import { TEMPO, buatAlur, judulAlur, namaLangkah, type Langkah } from "./alur";
import { daftarPercakapan, idPercakapan } from "./percakapan";
import { RiwayatChat } from "./riwayat-chat";
import { AGEN, kapital, ramah, untungTeks, waktuTeks } from "./bahasa";

/** Di halaman ini HQ ditulis lengkap; di navbar dan pencarian tetap singkat. */
const namaAgen = (x: AgentKey) => (x === "HQ" ? "Headquarters" : AGEN[x].nama);

/** Pesan yang sedang menunggu jawaban server. */
type Tunggu = { route: AgentKey; teks: string; langkah: LiveRun };
/** Jawaban yang baru datang. Sudah tersimpan di server; di sini hanya diputar pelan-pelan. */
type Baru = { route: AgentKey; pesan: ChatMessage[]; putar: string | null };
type Gagal = { route: AgentKey; teks: string; pesan: string; tanpaAi?: { percakapan: string | null; isi: IsiChat } };
type HargaCard = Extract<Card, { type: "pricing" }>;
type GantiCard = Extract<Card, { type: "replace" }>;
const AGEN_CHAT: AgentKey[] = ["HQ", "FINANCE", "OPS", "CREATIVE"];
/** Ikon per langkah; warna dan ukurannya mengikuti rel bawaan komponen. */
const IKON: [RegExp, LucideIcon][] = [[/^get_outlet/, Database], [/^get_offer_cost/, Calculator], [/^evaluate_margin/, Scale], [/^propose/, Tags], [/^check_stock/, Package], [/^compare/, Truck], [/^prepare/, ClipboardCheck], [/poster|copy/, ImageIcon], [/evaluation/, TrendingUp], [/guardrail/, ShieldCheck], [/^parse|^resolve/, Search]];
function keNode(l: Langkah): TraceNode {
  if (l.type === "reasoning") return l;
  const Ikon = IKON.find(([re]) => re.test(l.id ?? ""))?.[1] ?? BadgeCheck;
  return { ...l, icon: <Ikon className={`size-4 shrink-0 ${l.status === "failed" ? "" : "text-muted-foreground"}`} aria-hidden="true" /> };
}

function contoh(ws: Workspace, agen: AgentKey): { teks: string; kirim: string }[] {
  const menu = ws.offers[0]?.name;
  if (!menu) return [];
  const harga = formatRupiah(ws.plans.findLast((p) => p.offerId === ws.offers[0].id)?.priceIdr ?? 22000);
  const m = {
    HQ: [`Siapkan 50 ${menu} harga ${harga}`, `Siapkan 50 ${menu} harga Rp18.000`, ws.plans.some((p) => p.offerId === ws.offers[0].id) ? `Bagaimana hasil ${menu} kalau terjual 40 paket?` : `Siapkan 10 ${menu} harga ${harga}`],
    FINANCE: [`Berapa untung ${menu} di harga ${harga}?`, `Berapa modal ${menu}?`],
    OPS: [`Cukup nggak bahan untuk 50 ${menu}?`, `Cek stok untuk 10 ${menu}`],
    CREATIVE: [`Buat teks promo 50 ${menu} harga ${harga}`],
  }[agen];
  return m.map((t) => ({ teks: t, kirim: t }));
}

/** Menggulir wadah percakapan saja; scrollIntoView ikut menggeser seluruh halaman di HP. */
function keBawah(dari: HTMLElement | null, halus: boolean) {
  let el = dari?.parentElement;
  while (el && !(/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight)) el = el.parentElement;
  el ??= document.documentElement; // di HP yang menggulir adalah halamannya
  el.scrollTo({ top: el.scrollHeight, behavior: halus ? "smooth" : "auto" });
}

function contohStaf(ws: Workspace): { teks: string; kirim: string }[] {
  const menu = ws.offers.find((o) => o.active !== false)?.name;
  return [menu ? `Cukup nggak bahan untuk 10 ${menu}?` : "", "Bahan apa yang menipis?", "Promo apa yang jalan sekarang?", "Tugasku apa saja?"].filter(Boolean).map((t) => ({ teks: t, kirim: t }));
}

const KOSONG: LiveRun = { ended: [], now: [] };

export function ChatView({ ws, isOwner, onPanel, onGo }: { ws: Workspace; isOwner: boolean; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void }) {
  const reduce = useReducedMotion() ?? false;
  const [agen, setAgen] = useState<AgentKey>("HQ");
  const [tulis, setTulis] = useState<Partial<Record<AgentKey, string>>>({});
  const [tunggu, setTunggu] = useState<Tunggu | null>(null);
  const [baru, setBaru] = useState<Baru | null>(null);
  const [gagal, setGagal] = useState<Gagal | null>(null);
  // Percakapan yang dibuka per agen. Tanpa pilihan, yang terakhir dipakai; "baru" berarti halaman kosong.
  const [dibuka, setDibuka] = useState<Partial<Record<AgentKey, string>>>({});
  const [riwayat, setRiwayat] = useState(false);
  const [info, setInfo] = useState("");
  const [now, setNow] = useState(Date.now);
  const ujung = useRef<HTMLDivElement>(null), isi = useRef<HTMLDivElement>(null), ikut = useRef(false), input = useRef<HTMLTextAreaElement>(null);

  const daftar = useMemo(() => daftarPercakapan(ws, agen), [ws, agen]);
  const menungguSini = tunggu?.route === agen ? tunggu : null;
  const putar = baru?.route === agen ? baru.putar : null;
  const aktif = dibuka[agen] ?? daftar[0]?.id ?? "baru";
  const tersimpan = daftar.find((p) => p.id === aktif)?.pesan ?? [];
  // Jawaban baru memakai id yang sama dengan yang tersimpan, jadi tidak berkedip saat percakapan dibaca ulang.
  const pesan = baru?.route === agen ? [...tersimpan, ...baru.pesan.filter((m) => idPercakapan(m) === aktif && !tersimpan.some((x) => x.id === m.id))] : tersimpan;
  const kosong = !pesan.length && !menungguSini;
  const teks = tulis[agen] ?? "", sibuk = !!tunggu || !!baru?.putar;
  /** Staf hanya punya asisten AI; tanpa model tidak ada yang menjawab. */
  const mati = !isOwner && !ws.aiAktif;

  // Pertanyaan dari layar lain atau yang terputus: jawabannya menyusul di server.
  const akhir = pesan.at(-1), menyusul = !sibuk && akhir?.role === "user" && !!akhir.ai && now - akhir.at < 180_000;
  useEffect(() => {
    if (!menyusul) return;
    const t = window.setInterval(() => { setNow(Date.now()); void pintu.segarkanChat(); }, 5000);
    return () => window.clearInterval(t);
  }, [menyusul]);

  // Selama agen bekerja, layar mengikuti baris terbaru. Begitu pengguna menggulir ke atas, layar berhenti mengikuti.
  useEffect(() => {
    if (kosong || !isi.current) return;
    const ro = new ResizeObserver(() => { if (ikut.current) keBawah(ujung.current, false); });
    const lepas = (e: Event) => { if (!(e instanceof WheelEvent) || e.deltaY < 0) ikut.current = false; };
    ro.observe(isi.current);
    window.addEventListener("wheel", lepas, { passive: true }); window.addEventListener("touchmove", lepas, { passive: true });
    return () => { ro.disconnect(); window.removeEventListener("wheel", lepas); window.removeEventListener("touchmove", lepas); };
  }, [kosong]);

  const utasLalu = useRef(agen + aktif);
  useLayoutEffect(() => {
    if (kosong) return;
    keBawah(ujung.current, utasLalu.current === agen + aktif && !reduce);
    utasLalu.current = agen + aktif;
  }, [pesan.length, menungguSini, agen, aktif, kosong, reduce]);

  async function kirimIsi(route: AgentKey, userText: string, isi: IsiChat, percakapan: string | null, pakaiAi = true) {
    if (sibuk) return;
    setGagal(null); setBaru(null); setTunggu({ route, teks: userText, langkah: KOSONG }); setInfo("Menunggu jawaban."); ikut.current = true;
    let r: HasilChat;
    try { r = await pintu.chat(route, percakapan, isi, { pakaiAi, onLangkah: (langkah) => setTunggu((t) => t && { ...t, langkah }) }); }
    catch { r = { ok: false, status: 0, message: "Terjadi kesalahan. Muat ulang halaman, lalu coba lagi.", tanpaAi: false }; }
    setTunggu(null); setNow(Date.now());
    if (!r.ok) {
      setInfo("");
      if ("teks" in isi) setTulis((m) => ({ ...m, [route]: m[route] || userText }));
      return setGagal({ route, teks: userText, pesan: r.message, ...(r.tanpaAi && isOwner ? { tanpaAi: { percakapan, isi } } : {}) });
    }
    const balasan = r.pesan.at(-1);
    if (!balasan) return void pintu.segarkanChat();
    const ke = balasan.route as AgentKey;
    setAgen(ke); setDibuka((x) => ({ ...x, [ke]: idPercakapan(balasan) }));
    setInfo(r.ulang ? "Pesan ini sudah dijawab di atas." : "Jawaban sudah datang.");
    setBaru({ route: ke, pesan: r.pesan, putar: r.ulang || reduce || balasan.role !== "agent" ? null : balasan.id });
    if (!balasan.ai) void pintu.segarkanChat();
  }
  function selesaiPutar() { setBaru((b) => b && { ...b, putar: null }); window.setTimeout(() => { ikut.current = false; }, 700); }
  /** Percakapan AI yang sedang dibuka diteruskan; jawaban aturan tidak punya percakapan di server. */
  const lanjutan = () => (aktif === "baru" || aktif.startsWith("hari-") ? null : aktif);
  function kirim(isi: string) {
    const p = isi.trim();
    if (!p || p.length > 500 || sibuk || mati) return;
    setTulis((m) => ({ ...m, [agen]: "" }));
    void kirimIsi(agen, p, { teks: p }, lanjutan());
  }
  function pilihHarga(c: HargaCard | GantiCard, priceIdr: number) {
    if (c.budgetIdr === undefined) return;
    const { offerId, offerName, targetQty, budgetIdr, replaces, question } = c;
    void kirimIsi(agen, priceChoiceText(priceIdr, targetQty, offerName, replaces), { harga: { offerId, offerName, targetQty, priceIdr, budgetIdr: budgetIdr ?? null, replaces, question } }, lanjutan());
  }
  function tombol(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); kirim(teks); }
  }

  const nama = isOwner ? namaAgen(agen) : "Asisten", wajah: AgentKey = isOwner ? agen : "OPS";
  const composer = (
    <>
      {gagal?.route === agen ? <div role="alert" className="mb-2.5 flex flex-wrap items-center justify-between gap-2.5 rounded-[16px] bg-[var(--cb-warn-soft)] px-4 py-3"><p className="flex min-w-0 flex-1 basis-[220px] items-center gap-2 font-semibold"><CircleAlert size={18} className="flex-none text-[var(--cb-warn)]" aria-hidden="true" />{gagal.pesan}</p>{gagal.tanpaAi ? <button type="button" className="cb-btn cb-btn-sm" onClick={() => { const { percakapan, isi } = gagal.tanpaAi!; setTulis((m) => ({ ...m, [gagal.route]: "" })); void kirimIsi(gagal.route, gagal.teks, isi, percakapan, false); }}>Jawab tanpa AI</button> : null}</div> : null}
      {mati ? <p className="rk-poin mb-2"><CircleAlert size={16} aria-hidden="true" />Asisten sedang tidak aktif. Stok dan tugas tetap bisa dibuka dari menunya.</p> : null}
      <form className="rk-tulis" onSubmit={(e: FormEvent) => { e.preventDefault(); kirim(teks); }}>
        <textarea ref={input} rows={1} maxLength={500} disabled={mati} value={teks} aria-label={`Pesan untuk ${nama}`} placeholder={!isOwner ? "Tanya stok, promo, atau tugas" : agen === "HQ" ? "Mau bikin promo apa?" : `Tanya soal ${AGEN[agen].bidang.toLowerCase()}`} onChange={(e) => setTulis((m) => ({ ...m, [agen]: e.target.value }))} onKeyDown={tombol} />
        {putar ? <button key="lewati" type="button" className="rk-kirim" aria-label="Lewati animasi, tampilkan jawabannya" title="Tampilkan langsung" onClick={selesaiPutar}><ChevronsRight size={18} aria-hidden="true" /></button>
          : <button key="kirim" type="submit" className="rk-kirim" aria-label="Kirim" disabled={!teks.trim() || sibuk || mati}><ArrowUp size={19} aria-hidden="true" /></button>}
      </form>
    </>
  );
  const barisContoh = (
    <ul className="grid gap-0.5">{(isOwner ? contoh(ws, agen) : contohStaf(ws)).map((c) => <li key={c.teks}><button type="button" className="rk-contoh" disabled={sibuk || mati} onClick={() => kirim(c.kirim)}><CornerDownRight size={17} className="flex-none" aria-hidden="true" />{c.teks}</button></li>)}</ul>
  );
  const buka = (id: string) => { setDibuka((x) => ({ ...x, [agen]: id })); setNow(Date.now()); setRiwayat(false); };
  const tombolan = (
    <>
      <button type="button" className="cb-btn cb-btn-sm" disabled={sibuk || !daftar.length} onClick={() => { setNow(Date.now()); setRiwayat(true); }}><History size={15} aria-hidden="true" />Riwayat</button>
      {/* Jawaban aturan tersimpan dalam satu utas per hari, jadi hanya percakapan AI yang bisa dimulai baru. */}
      {ws.aiAktif ? <button type="button" className="cb-btn cb-btn-sm" disabled={sibuk || kosong} onClick={() => { buka("baru"); input.current?.focus(); }}><SquarePen size={15} aria-hidden="true" />Percakapan baru</button> : null}
    </>
  );

  return (
    <div className="rk flex min-h-0 flex-col gap-3 lg:flex-1 lg:flex-row lg:gap-4">
      {isOwner ? (
        <Kotak label="Pilih agen" className="p-2 max-lg:bg-transparent! max-lg:p-0! max-lg:shadow-none! lg:w-[270px] lg:flex-none lg:p-3">
          <ul className="cb-noscroll flex gap-1 max-lg:overflow-x-auto lg:grid lg:grid-cols-1">
            {AGEN_CHAT.map((a) => { const terakhir = threadMessages(ws, a).at(-1), perlu = threadNeedsAction(ws, a), kerja = tunggu?.route === a; return (
              <li key={a} className="min-w-0 max-lg:flex-none"><button type="button" className="rk-baris max-lg:rounded-full! max-lg:py-1.5! max-lg:pl-1.5! max-lg:pr-4! max-lg:gap-2!" aria-current={a === agen ? "true" : undefined} onClick={() => { setAgen(a); setNow(Date.now()); }}>
                <Karakter agen={a} ukuran={34} kerja={kerja} />
                <span className="min-w-0 flex-1"><b className="block font-semibold">{namaAgen(a)}</b><span className="cb-muted block truncate text-[12.5px] max-lg:hidden">{kerja ? "Sedang bekerja" : terakhir ? ramah(terakhir.text) : AGEN[a].bidang}</span></span>
                {perlu ? <span className="h-2.5 w-2.5 flex-none rounded-full bg-[#d9540e]" role="img" aria-label="Menunggu keputusanmu" /> : null}
              </button></li>
            ); })}
          </ul>
        </Kotak>
      ) : null}

      <Kotak i={1} label={`Percakapan ${nama}`} className="flex min-h-0 flex-1 flex-col max-lg:bg-transparent! max-lg:shadow-none!">
        <header className="flex items-center gap-2 max-lg:justify-end lg:border-b lg:border-[var(--cb-line)] lg:px-5 lg:py-3">
          <span className="mr-auto flex items-center gap-3 max-lg:hidden"><Karakter agen={wajah} ukuran={32} kerja={!!menungguSini || !!putar} /><b className="font-semibold">{nama}</b></span>
          {tombolan}
        </header>
        {kosong ? (
          <div className="mx-auto flex w-full max-w-[720px] flex-1 flex-col justify-center gap-5 px-6 py-10 max-lg:min-h-[calc(100dvh-330px)] max-lg:px-0 max-lg:py-4">
            <div className="grid justify-items-center gap-3 text-center"><Karakter agen={wajah} ukuran={72} /><h2 className="text-[30px] font-semibold leading-none tracking-[-0.03em]">Tanya {nama}</h2></div>
            {composer}
            {ws.offers.length || !isOwner ? barisContoh : <button type="button" className="cb-btn mx-auto" onClick={() => onGo("data")}><Store size={16} aria-hidden="true" />Tambah menu dulu</button>}
          </div>
        ) : (
          <>
            <div className="cb-scroll min-h-0 flex-1 lg:overflow-y-auto">
              <div ref={isi} className="mx-auto grid w-full max-w-[760px] gap-5 px-6 py-6 max-lg:px-0 max-lg:py-3">
                {pesan.map((m, i) => { const cap = kapital(waktuTeks(m.at, now)); const lalu = pesan[i - 1]; return (
                  <Fragment key={m.id}>
                    {!lalu || m.at - lalu.at > 1_800_000 ? <p className="cb-faint text-center text-[12.5px]">{cap}</p> : null}
                    {m.role === "user" ? <Punyaku teks={m.text} /> : <Balasan key={putar === m.id ? "putar" : "diam"} m={m} hidup={putar === m.id} onTulis={selesaiPutar} wajah={wajah} ws={ws} isOwner={isOwner} sibuk={sibuk} terakhir={i === pesan.length - 1} onHarga={pilihHarga} onPanel={onPanel} onGo={onGo} />}
                  </Fragment>
                ); })}
                {menungguSini ? <><Punyaku teks={menungguSini.teks} /><Menunggu wajah={wajah} langkah={menungguSini.langkah} /></> : menyusul ? <Menunggu wajah={wajah} langkah={KOSONG} /> : null}
                <div ref={ujung} />
              </div>
            </div>
            <div className="mx-auto w-full max-w-[760px] px-6 pb-5 pt-2 max-lg:sticky max-lg:bottom-[calc(max(12px,env(safe-area-inset-bottom))+66px)] max-lg:z-20 max-lg:px-0 max-lg:pb-0">
              {composer}
            </div>
          </>
        )}
      </Kotak>
      <p className="sr-only" role="status">{info}</p>
      <PanelKanan buka={riwayat} onClose={() => setRiwayat(false)} judulId="riwayat-chat"><RiwayatChat key={agen} nama={nama} daftar={daftar} aktif={aktif} now={now} onPilih={buka} onClose={() => setRiwayat(false)} /></PanelKanan>
    </div>
  );
}

const Punyaku = ({ teks }: { teks: string }) => <p className="ml-auto max-w-[82%] rounded-[20px] rounded-br-[6px] bg-[var(--cb-pill)] px-4 py-2.5 text-[15px] leading-relaxed text-[var(--cb-on-pill)] [overflow-wrap:anywhere]">{teks}</p>;

/** Selama menunggu: langkah yang benar-benar sedang dikerjakan server, atau titik tunggu bila belum ada kabar. */
function Menunggu({ wajah, langkah }: { wajah: AgentKey; langkah: LiveRun }) {
  const node = [...langkah.ended.map((l, i) => keNode({ id: `${l.tool}-${i}`, type: "step", primary: namaLangkah(l.tool), secondary: l.status === "ok" ? undefined : l.summary, status: l.status === "fail" ? "failed" : "completed" })), ...langkah.now.map((l, i) => keNode({ id: `${l.tool}-kini-${i}`, type: "step", primary: namaLangkah(l.tool), status: "running" }))];
  return (
    <div className="flex items-start gap-3 max-sm:gap-2.5">
      <Karakter agen={wajah} ukuran={34} kerja />
      <div className="min-w-0 flex-1 pt-1.5">{node.length ? <ThinkingState className="cb-trace is-live" nodes={node} autoPlay={false} isWorkingOverride titleOf={judulAlur} /> : <p className="cb-muted">Sedang mengerjakan</p>}</div>
    </div>
  );
}

function Balasan({ m, hidup, onTulis, wajah, ws, isOwner, sibuk, terakhir, onHarga, onPanel, onGo }: { m: ChatMessage; hidup: boolean; onTulis: () => void; wajah: AgentKey; ws: Workspace; isOwner: boolean; sibuk: boolean; terakhir: boolean; onHarga: (c: HargaCard | GantiCard, h: number) => void; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void }) {
  const [node] = useState(() => buatAlur(ws, m).map(keNode));
  // Hitungannya dulu, lalu jawabannya ditulis, baru kartunya muncul. Pesan lama dan langkah AI, yang tadi sudah tampil, langsung selesai.
  const [tahap, setTahap] = useState<"hitung" | "tulis" | "selesai">(!hidup ? "selesai" : node.length && !m.ai ? "hitung" : "tulis");
  const teks = ramah(m.text), kartu = m.cards ?? [];
  return (
    <div className="flex items-start gap-3 max-sm:gap-2.5">
      <Karakter agen={wajah} ukuran={34} kerja={tahap !== "selesai"} />
      <div className="grid min-w-0 flex-1 gap-2.5">
        {node.length ? <ThinkingState className={`cb-trace pt-1 ${tahap === "hitung" ? "is-live" : ""}`} nodes={node} autoPlay={tahap === "hitung"} titleOf={judulAlur} thoughtLabel="Cara hitungnya" pace={TEMPO} onSettled={() => { if (tahap === "hitung") setTahap("tulis"); }} /> : null}
        {tahap === "hitung" ? null : <div className={`rk-jawab cb-trace ${node.length ? "" : "pt-1.5"}`}>{tahap === "tulis" ? <StreamingText text={teks} speed={18} chunkSize={2} onComplete={() => { setTahap("selesai"); onTulis(); }} /> : <Markdown text={teks} />}</div>}
        {tahap === "selesai" && kartu.length ? <div className="rk-dalam divide-y divide-[var(--cb-line)] overflow-hidden">{kartu.map((c, i) => <Hasil key={i} c={c} ws={ws} isOwner={isOwner} aktif={terakhir && !sibuk} onHarga={onHarga} onPanel={onPanel} onGo={onGo} />)}</div> : null}
      </div>
    </div>
  );
}

/** Satu hasil jadi satu baris: apa, kesimpulannya, dan tindakan berikutnya. */
function Baris({ icon: Icon, ok = true, judul, isi, children }: { icon: typeof Package; ok?: boolean; judul: string; isi?: string; children?: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 px-4 py-3.5"><Icon size={18} className={`flex-none ${ok ? "text-[var(--cb-up)]" : "text-[var(--cb-warn)]"}`} aria-hidden="true" /><div className="min-w-[180px] flex-1"><p className="font-semibold">{judul}</p>{isi ? <p className="cb-muted text-[13px]">{isi}</p> : null}</div>{children}</div>;
}

/** Holds the request, so a refusal stays readable when it turns the draft STALE and the button goes away. */
function BarisBelanja({ d, onPanel }: { d: PoDraft; onPanel: (p: Panel) => void }) {
  const { sibuk, galat, kirim } = useKirim("Belum disetujui. Coba lagi.");
  const s = STATUS_BELANJA[d.status], buka = terbuka(d);
  return (
    <Baris icon={ClipboardCheck} ok={d.status === "PENDING" || d.status === "EXECUTED"} judul={d.items.length ? `Belanja ${bahan(d)} ${formatRupiah(d.totalIdr)}` : `${bahan(d)} belum punya supplier`} isi={buka ? (d.items.length ? `${d.supplierName}, dikirim ${Math.max(...d.items.map((x) => x.leadTimeDays))} hari` : undefined) : s.teks}>
      {buka ? <div className="flex flex-wrap gap-2 max-sm:w-full max-sm:*:flex-1">
        <button type="button" className="cb-btn" onClick={() => onPanel({ type: "po", id: d.id })}>Tinjau draf PO</button>
        {d.status === "PENDING" ? <button type="button" className="cb-btn cb-btn-ink" disabled={sibuk} onClick={() => void kirim(() => pintu.setujui(d.id))}><Check size={16} aria-hidden="true" />Setujui</button> : null}
        {d.unsourced.length ? <button type="button" className="cb-btn cb-btn-ink" onClick={() => onPanel({ type: "supplier", itemId: d.unsourced[0].itemId, draftId: d.id })}><PackagePlus size={16} aria-hidden="true" />Isi supplier</button> : null}
      </div> : null}
      {galat ? <p role="alert" className="basis-full font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}
    </Baris>
  );
}

function Hasil({ c, ws, isOwner, aktif, onHarga, onPanel, onGo }: { c: Card; ws: Workspace; isOwner: boolean; aktif: boolean; onHarga: (c: HargaCard | GantiCard, h: number) => void; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void }) {
  switch (c.type) {
    case "margin":
      return <Baris icon={TrendingUp} ok={c.margin.passes} judul={`Untung ${untungTeks(c.margin.marginPct)} di harga ${formatRupiah(c.margin.priceIdr)}`} isi={`Modal ${formatRupiah(c.margin.hppIdr)} per porsi, batasmu ${persen(c.margin.thresholdPct / 100)}`} />;
    case "stock": {
      const kurang = c.stock.lines.filter((l) => !l.sufficient);
      return <Baris icon={Package} ok={!kurang.length} judul={c.stock.missingStock.length ? "Stok belum dihitung" : kurang.length ? `Kurang ${kurang.map((l) => `${l.name} ${formatQty(l.shortage, l.baseUnit)}`).join(", ")}` : c.offerName ? `Bahan cukup untuk ${c.targetQty} ${c.offerName}` : "Bahan cukup"} isi={kurang.length ? kurang.map((l) => `Ada ${formatQty(l.stock ?? 0, l.baseUnit)}, perlu ${formatQty(l.need, l.baseUnit)}`).join(". ") : undefined} />;
    }
    case "approval":
      return <>{draftsForCard(ws, c.draftIds).map((id) => { const d = ws.drafts.find((x) => x.id === id); return d ? <BarisBelanja key={id} d={d} onPanel={onPanel} /> : null; })}</>;
    case "poster": {
      const p = ws.posters.find((x) => x.id === c.posterId);
      return p ? <div className="flex items-center gap-4 px-4 py-3.5"><div className="w-[74px] flex-none overflow-hidden rounded-[10px]"><PosterSvg poster={p} /></div><div className="min-w-0 flex-1"><p className="font-semibold">{p.status === "CURRENT" ? "Poster siap dipakai" : "Poster versi lama"}</p><button type="button" className="cb-btn mt-2" onClick={() => onGo("promo")}><ImageIcon size={16} aria-hidden="true" />Buka promo</button></div></div> : null;
    }
    case "pricing":
      return <div className="px-4 py-4"><p className="font-semibold">{c.closed ? "Pertanyaan harga ini sudah dijawab" : `Harga ${formatRupiah(c.priceIdr)} cuma untung ${untungTeks(c.marginPct)}`}</p><p className="cb-muted text-[13px]">Modalnya {formatRupiah(c.hppIdr)}. Pilih harga yang untungnya di atas {persen(c.thresholdPct / 100)}{c.replaces ? `. Ini akan menggantikan rencana ${c.replaces.targetQty} porsi di harga ${formatRupiah(c.replaces.priceIdr)}` : ""}:</p>
        <div className="mt-3 grid grid-cols-3 gap-2 max-sm:grid-cols-1">{c.options.map((o) => <button key={o.priceIdr} type="button" className="rk-pilihan justify-between! p-3.5! disabled:opacity-55" disabled={!aktif || !c.actionable || c.budgetIdr === undefined} onClick={() => onHarga(c, o.priceIdr)}><b className="text-[16px] font-semibold">{formatRupiah(o.priceIdr)}</b><span className="cb-muted text-[12.5px]">Untung {untungTeks(o.marginPct)}</span></button>)}</div></div>;
    case "replace":
      return <div className="px-4 py-4"><p className="font-semibold">Ganti rencana {c.offerName}?</p>
        <dl className="mt-3 grid grid-cols-2 gap-2">{[["Rencana sekarang", c.replaces.targetQty, c.replaces.priceIdr], ["Yang baru", c.targetQty, c.priceIdr]].map(([k, n, h]) => <div key={k} className="cb-well rounded-[14px] px-4 py-3"><dt className="cb-muted text-[12.5px]">{k}</dt><dd className="font-semibold">{n} porsi, {formatRupiah(Number(h))}</dd></div>)}</dl>
        <div className="mt-3 flex flex-wrap gap-2 max-sm:*:flex-1"><button type="button" className="cb-btn cb-btn-ink" disabled={!aktif} onClick={() => onHarga(c, c.priceIdr)}><Check size={16} aria-hidden="true" />Ganti dengan yang baru</button><button type="button" className="cb-btn" onClick={() => onGo("approvals")}>Lihat yang sekarang</button></div></div>;
    case "facts":
      return <div className="flex gap-3 px-4 py-3.5"><ListChecks size={18} className="cb-muted mt-0.5 flex-none" aria-hidden="true" /><div className="min-w-0 flex-1"><p className="font-semibold">{ramah(c.title)}</p>{c.rows.length ? <dl className="mt-1 divide-y divide-[var(--cb-line)]">{c.rows.map((r, i) => <div key={i} className="flex justify-between gap-4 py-1.5"><dt className="cb-muted">{ramah(r.label)}</dt><dd className="text-right font-semibold">{r.value}</dd></div>)}</dl> : null}{c.note ? <p className="cb-muted mt-1 text-[13px] [overflow-wrap:anywhere]">{ramah(c.note)}</p> : null}</div></div>;
    case "clarify":
      return <Baris icon={CircleAlert} ok={false} judul="Data yang masih kurang" isi={c.missing.map(ramah).join(". ")}>{c.href && isOwner ? <button type="button" className="cb-btn cb-btn-ink" onClick={() => onGo("data")}><Store size={16} aria-hidden="true" />Lengkapi</button> : null}</Baris>;
    case "guardrail":
      return <Baris icon={CircleAlert} ok={false} judul="Tidak bisa melewati batas usahamu" isi={ramah(c.reason)} />;
    case "evaluation": {
      const e = c.evaluation;
      return <Baris icon={TrendingUp} ok={e.achievementPct >= 80} judul={`${e.actualUnitsSold} dari ${e.targetQty} terjual, laba kotor ${formatRupiah(e.actualGrossProfitIdr)}`} isi={ramah(c.recommendations[0] ?? "")}><button type="button" className="cb-btn" onClick={() => onGo("promo")}>Catat hasil</button></Baris>;
    }
  }
}
