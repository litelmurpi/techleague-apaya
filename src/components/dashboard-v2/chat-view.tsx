"use client";
// Chat HQ: percakapan sederhana dengan karakter agen. Jawaban dan hasil berasal dari runHq / runPlanFromChat; uraian hitungannya dari alur.ts.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useReducedMotion } from "motion/react";
import { ArrowUp, Check, BadgeCheck, Calculator, CircleAlert, ClipboardCheck, CornerDownRight, Database, History, Image as ImageIcon, Package, PackagePlus, Scale, Search, ShieldCheck, Square, Tags, SquarePen, Store, TrendingUp, Truck, type LucideIcon } from "lucide-react";
import { formatQty, formatRupiah } from "./mesin/umkm-engine";
import type { AgentKey, Card, ChatMessage, PoDraft, Route, Workspace } from "./mesin/workspace-model";
import type { PilihanHarga } from "./chat-hq";
import { pintu, useKirim, type BalasanChat, type GagalChat } from "./pintu";
import { PosterSvg } from "@/components/dashboard/poster";
import { Markdown, StreamingText, ThinkingState, type TraceNode } from "@/components/ui/ai-agent-response";
import { draftsForCard, threadMessages, threadNeedsAction } from "./mesin/hq-chat-model";
import { Karakter, Kotak, PanelKanan, persen, type Panel, type Tujuan } from "./bagian";
import { STATUS_BELANJA, bahan, terbuka } from "./belanja";
import { TEMPO, judulAlur, type Langkah } from "./alur";
import { daftarPercakapan } from "./percakapan";
import { RiwayatChat } from "./riwayat-chat";
import { AGEN, kapital, ramah, untungTeks, waktuTeks } from "./bahasa";

/** Di halaman ini HQ ditulis lengkap; di navbar dan pencarian tetap singkat. */
const namaAgen = (a: AgentKey) => (a === "HQ" ? "Headquarters" : AGEN[a].nama);

type Jalan = { route: Route; teks: string; pratinjau: ChatMessage[]; simpan: () => void };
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

/** Percakapan Staf tidak bercampur dengan milik Pemilik, yang bisa berisi angka uang. */
const utas = (ws: Workspace, agen: AgentKey, isOwner: boolean) => threadMessages(ws, agen).filter((m) => !m.staf === isOwner);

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

export function ChatView({ ws, isOwner, onPanel, onGo }: { ws: Workspace; isOwner: boolean; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void }) {
  const reduce = useReducedMotion() ?? false;
  const [agen, setAgen] = useState<AgentKey>(isOwner ? "HQ" : "OPS");
  const [tulis, setTulis] = useState<Partial<Record<AgentKey, string>>>({});
  const [jalan, setJalan] = useState<Jalan | null>(null);
  // Percakapan yang dibuka per agen. Tanpa pilihan, yang terakhir dipakai; "baru" berarti halaman kosong.
  const [dibuka, setDibuka] = useState<Partial<Record<AgentKey, string>>>({});
  const [riwayat, setRiwayat] = useState(false);
  const [info, setInfo] = useState("");
  const [menunggu, setMenunggu] = useState(false);
  const [gagal, setGagal] = useState<{ route: AgentKey; pesan: string; tanpaAi?: () => void } | null>(null);
  const [now, setNow] = useState(Date.now);
  const ujung = useRef<HTMLDivElement>(null), isi = useRef<HTMLDivElement>(null), ikut = useRef(false), input = useRef<HTMLTextAreaElement>(null);
  const daftarAgen = isOwner ? AGEN_CHAT : (["OPS"] as AgentKey[]);

  const daftar = useMemo(() => daftarPercakapan(ws, agen, isOwner), [ws, agen, isOwner]);
  const disini = jalan?.route === agen;
  const aktif = dibuka[agen] ?? daftar[0]?.id ?? "baru";
  const tersimpan = daftar.find((p) => p.id === aktif)?.pesan ?? [];
  // Pratinjau memakai id yang sama dengan pesan tersimpan, jadi jawabannya lanjut tanpa berkedip saat disimpan.
  const pesan = disini ? [...tersimpan, ...jalan.pratinjau.filter((m) => !tersimpan.some((x) => x.id === m.id))] : tersimpan;
  const kosong = !pesan.length;
  const teks = tulis[agen] ?? "";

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
  }, [pesan.length, agen, aktif, kosong, reduce]);

  async function mulaiJalan(route: AgentKey, userText: string, isi: string | PilihanHarga, pakaiAi = true) {
    if (jalan || menunggu) return;
    const terakhir = dibuka[route] ?? daftarPercakapan(ws, route, isOwner)[0]?.id ?? "baru";
    setMenunggu(true); setGagal(null);
    let r: BalasanChat | GagalChat | null = null;
    const kembalikan = () => setTulis((m) => ({ ...m, [route]: m[route] || userText }));
    try { r = await pintu.chat(route, terakhir === "baru" ? `p-${Date.now()}` : terakhir, isi, pakaiAi); }
    catch { setGagal({ route, pesan: "Pesan belum terkirim. Periksa jaringan, lalu coba lagi." }); kembalikan(); }
    finally { setMenunggu(false); }
    if (!r) return;
    if ("galat" in r) {
      kembalikan();
      return setGagal({ route, pesan: r.galat, ...(r.tanpaAi ? { tanpaAi: () => { setTulis((m) => ({ ...m, [route]: "" })); void mulaiJalan(route, userText, isi, false); } } : {}) });
    }
    const { pesan: pratinjau, percakapan } = r, simpan = () => { r.simpan(); setNow(Date.now()); };
    setAgen(route); setDibuka((x) => ({ ...x, [route]: percakapan })); ikut.current = true;
    if (reduce || !pratinjau.at(-1)?.alur?.length) return simpan();
    setInfo(`${namaAgen(route)} sedang bekerja.`);
    setJalan({ route, teks: userText, pratinjau, simpan });
  }
  function selesaiPikir() { if (!jalan) return; jalan.simpan(); setJalan(null); setInfo("Hitungan selesai."); }
  function selesaiTulis() { window.setTimeout(() => { ikut.current = false; }, 700); }
  function kirim(isi: string) {
    const p = isi.trim();
    if (!p || p.length > 500 || jalan) return;
    setTulis((m) => ({ ...m, [agen]: "" }));
    void mulaiJalan(agen, p, p);
  }
  function pilihHarga(c: HargaCard | GantiCard, priceIdr: number) {
    if (c.budgetIdr === undefined) return;
    void mulaiJalan("HQ", "", { offerId: c.offerId, offerName: c.offerName, targetQty: c.targetQty, priceIdr, budgetIdr: c.budgetIdr ?? null, replaces: c.replaces });
  }
  function henti() {
    if (!jalan) return;
    setTulis((m) => ({ ...m, [jalan.route]: m[jalan.route as AgentKey] || jalan.teks }));
    setJalan(null); setInfo("Dihentikan. Tidak ada yang disimpan."); input.current?.focus();
  }
  function tombol(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); kirim(teks); }
  }

  const composer = (
    <>{gagal?.route === agen ? <div role="alert" className="mb-2.5 flex flex-wrap items-center justify-between gap-2.5 rounded-[16px] bg-[var(--cb-warn-soft)] px-4 py-3"><p className="flex min-w-0 flex-1 basis-[220px] items-center gap-2 font-semibold"><CircleAlert size={18} className="flex-none text-[var(--cb-warn)]" aria-hidden="true" />{gagal.pesan}</p>{gagal.tanpaAi ? <button type="button" className="cb-btn cb-btn-sm max-sm:w-full" onClick={gagal.tanpaAi}><Calculator size={15} aria-hidden="true" />Jawab tanpa AI</button> : null}</div> : null}<form className="rk-tulis" onSubmit={(e: FormEvent) => { e.preventDefault(); kirim(teks); }}>
      <textarea ref={input} rows={1} maxLength={500} value={teks} aria-label={`Pesan untuk ${isOwner ? namaAgen(agen) : "Asisten"}`} placeholder={agen === "HQ" ? "Mau bikin promo apa?" : (isOwner ? `Tanya soal ${AGEN[agen].bidang.toLowerCase()}` : "Tanya stok, promo, atau tugas")} onChange={(e) => setTulis((m) => ({ ...m, [agen]: e.target.value }))} onKeyDown={tombol} />
      {disini ? <button key="henti" type="button" className="rk-kirim" aria-label="Hentikan" onClick={henti}><Square size={15} fill="currentColor" aria-hidden="true" /></button>
        : <button key="kirim" type="submit" className="rk-kirim" aria-label="Kirim" disabled={!teks.trim() || !!jalan || menunggu}><ArrowUp size={19} aria-hidden="true" /></button>}
    </form></>
  );
  const barisContoh = (
    <ul className="grid gap-0.5">{(isOwner ? contoh(ws, agen) : contohStaf(ws)).map((c) => <li key={c.teks}><button type="button" className="rk-contoh" disabled={!!jalan} onClick={() => kirim(c.kirim)}><CornerDownRight size={17} className="flex-none" aria-hidden="true" />{c.teks}</button></li>)}</ul>
  );
  const nama = isOwner ? namaAgen(agen) : "Asisten";
  const buka = (id: string) => { setDibuka((x) => ({ ...x, [agen]: id })); setNow(Date.now()); setRiwayat(false); };
  const tombolan = (
    <>
      <button type="button" className="cb-btn cb-btn-sm" disabled={disini || !daftar.length} onClick={() => { setNow(Date.now()); setRiwayat(true); }}><History size={15} aria-hidden="true" />Riwayat</button>
      <button type="button" className="cb-btn cb-btn-sm" disabled={disini || kosong} onClick={() => { buka("baru"); input.current?.focus(); }}><SquarePen size={15} aria-hidden="true" />Percakapan baru</button>
    </>
  );

  return (
    <div className="rk flex min-h-0 flex-col gap-3 lg:flex-1 lg:flex-row lg:gap-4">
      {daftarAgen.length > 1 ? (
        <Kotak label="Pilih agen" className="p-2 max-lg:bg-transparent! max-lg:p-0! max-lg:shadow-none! lg:w-[270px] lg:flex-none lg:p-3">
          <ul className="cb-noscroll flex gap-1 max-lg:overflow-x-auto lg:grid lg:grid-cols-1">
            {daftarAgen.map((a) => { const akhir = utas(ws, a, isOwner).at(-1); const perlu = threadNeedsAction(ws, a); return (
              <li key={a} className="min-w-0 max-lg:flex-none"><button type="button" className="rk-baris max-lg:rounded-full! max-lg:py-1.5! max-lg:pl-1.5! max-lg:pr-4! max-lg:gap-2!" aria-current={a === agen ? "true" : undefined} onClick={() => { setAgen(a); setNow(Date.now()); }}>
                <Karakter agen={a} ukuran={34} kerja={jalan?.route === a} />
                <span className="min-w-0 flex-1"><b className="block font-semibold">{namaAgen(a)}</b><span className="cb-muted block truncate text-[12.5px] max-lg:hidden">{jalan?.route === a ? "Sedang bekerja" : akhir ? ramah(akhir.text) : AGEN[a].bidang}</span></span>
                {perlu ? <span className="h-2.5 w-2.5 flex-none rounded-full bg-[#d9540e]" role="img" aria-label="Menunggu keputusanmu" /> : null}
              </button></li>
            ); })}
          </ul>
        </Kotak>
      ) : null}

      <Kotak i={1} label={`Percakapan ${nama}`} className="flex min-h-0 flex-1 flex-col max-lg:bg-transparent! max-lg:shadow-none!">
        <header className="flex items-center gap-2 max-lg:justify-end lg:border-b lg:border-[var(--cb-line)] lg:px-5 lg:py-3">
          <span className="mr-auto flex items-center gap-3 max-lg:hidden"><Karakter agen={agen} ukuran={32} kerja={disini} /><b className="font-semibold">{nama}</b></span>
          {tombolan}
        </header>
        {kosong ? (
          <div className="mx-auto flex w-full max-w-[720px] flex-1 flex-col justify-center gap-5 px-6 py-10 max-lg:min-h-[calc(100dvh-330px)] max-lg:px-0 max-lg:py-4">
            <div className="grid justify-items-center gap-3 text-center"><Karakter agen={agen} ukuran={72} /><h2 className="text-[30px] font-semibold leading-none tracking-[-0.03em]">Tanya {nama}</h2></div>
            {composer}
            {ws.offers.length ? barisContoh : <button type="button" className="cb-btn mx-auto" onClick={() => onGo("data")}><Store size={16} aria-hidden="true" />Tambah menu dulu</button>}
          </div>
        ) : (
          <>
            <div className="cb-scroll min-h-0 flex-1 lg:overflow-y-auto">
              <div ref={isi} className="mx-auto grid w-full max-w-[760px] gap-5 px-6 py-6 max-lg:px-0 max-lg:py-3">
                {pesan.map((m, i) => { const cap = kapital(waktuTeks(m.at, now)); const lalu = pesan[i - 1]; return (
                  <Fragment key={m.id}>
                    {!lalu || m.at - lalu.at > 1_800_000 ? <p className="cb-faint text-center text-[12.5px]">{cap}</p> : null}
                    {m.role === "user" ? <Punyaku teks={m.text} /> : <Balasan m={m} hidup={disini && jalan.pratinjau.includes(m)} onPikir={selesaiPikir} onTulis={selesaiTulis} agen={agen} ws={ws} isOwner={isOwner} sibuk={!!jalan} terakhir={i === pesan.length - 1} onHarga={pilihHarga} onPanel={onPanel} onGo={onGo} />}
                  </Fragment>
                ); })}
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
      <PanelKanan buka={riwayat} onClose={() => setRiwayat(false)} judulId="riwayat-chat"><RiwayatChat key={agen} agen={agen} isOwner={isOwner} nama={nama} daftar={daftar} aktif={aktif} now={now} onPilih={buka} onHapus={(id) => { if (id === aktif) setDibuka((x) => ({ ...x, [agen]: undefined })); }} onClose={() => setRiwayat(false)} /></PanelKanan>
    </div>
  );
}

const Punyaku = ({ teks }: { teks: string }) => <p className="ml-auto max-w-[82%] rounded-[20px] rounded-br-[6px] bg-[var(--cb-pill)] px-4 py-2.5 text-[15px] leading-relaxed text-[var(--cb-on-pill)] [overflow-wrap:anywhere]">{teks}</p>;

function Balasan({ m, hidup, onPikir, onTulis, agen, ws, isOwner, sibuk, terakhir, onHarga, onPanel, onGo }: { m: ChatMessage; hidup: boolean; onPikir: () => void; onTulis: () => void; agen: AgentKey; ws: Workspace; isOwner: boolean; sibuk: boolean; terakhir: boolean; onHarga: (c: HargaCard | GantiCard, h: number) => void; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void }) {
  // Berpikir dulu, lalu menulis jawaban, baru kartu hasilnya muncul. Pesan lama langsung selesai.
  const [tahap, setTahap] = useState<"pikir" | "tulis" | "selesai">(hidup ? "pikir" : "selesai");
  const [baru] = useState(hidup);
  // Staf tidak menerima angka uang di layar; penegakan sesungguhnya tetap di server.
  const teks = isOwner ? ramah(m.text) : m.staf ? m.text : /Rp|%/.test(m.text) ? "Bagian keuangan hanya untuk Pemilik." : ramah(m.text);
  const kartu = (m.cards ?? []).filter((c) => isOwner || c.type === "stock");
  const node = useMemo(() => (isOwner || m.staf ? (m.alur ?? []).map(keNode) : []), [m.alur, m.staf, isOwner]);
  return (
    <div className="flex items-start gap-3 max-sm:gap-2.5">
      <Karakter agen={agen} ukuran={34} kerja={tahap !== "selesai"} />
      <div className="grid min-w-0 flex-1 gap-2.5">
        {node.length ? <ThinkingState className={`cb-trace pt-1 ${tahap === "pikir" ? "is-live" : ""}`} nodes={node} autoPlay={tahap === "pikir"} titleOf={judulAlur} thoughtLabel="Proses berpikir" pace={TEMPO} onSettled={() => { if (tahap !== "pikir") return; setTahap("tulis"); onPikir(); }} /> : null}
        {tahap === "pikir" ? null : <div className={`rk-jawab cb-trace ${node.length ? "" : "pt-1.5"}`}>{tahap === "tulis" ? <StreamingText text={teks} speed={18} chunkSize={2} onComplete={() => { setTahap("selesai"); onTulis(); }} /> : <Markdown text={teks} />}</div>}
        {tahap === "selesai" && kartu.length ? <div className={`rk-dalam divide-y divide-[var(--cb-line)] overflow-hidden ${baru ? "rk-muncul" : ""}`}>{kartu.map((c, i) => <Hasil key={i} c={c} ws={ws} isOwner={isOwner} aktif={terakhir && !sibuk} onHarga={onHarga} onPanel={onPanel} onGo={onGo} />)}</div> : null}
      </div>
    </div>
  );
}

/** Satu hasil jadi satu baris: apa, kesimpulannya, dan tindakan berikutnya. */
function Baris({ icon: Icon, ok = true, judul, isi, children }: { icon: typeof Package; ok?: boolean; judul: string; isi?: string; children?: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 px-4 py-3.5"><Icon size={18} className={`flex-none ${ok ? "text-[var(--cb-up)]" : "text-[var(--cb-warn)]"}`} aria-hidden="true" /><div className="min-w-[180px] flex-1"><p className="font-semibold">{judul}</p>{isi ? <p className="cb-muted text-[13px]">{isi}</p> : null}</div>{children}</div>;
}

/** Penolakan tetap terlihat di barisnya walau status belanja ikut berubah, misalnya jadi perlu dihitung ulang. */
function BarisBelanja({ d, onPanel }: { d: PoDraft; onPanel: (p: Panel) => void }) {
  const { sibuk, galat, kirim } = useKirim();
  const s = STATUS_BELANJA[d.status], buka = terbuka(d);
  return (
    <Baris icon={ClipboardCheck} ok={d.status === "PENDING" || d.status === "EXECUTED"} judul={d.items.length ? `Belanja ${bahan(d)} ${formatRupiah(d.totalIdr)}` : `${bahan(d)} belum punya supplier`} isi={buka ? (d.items.length ? `${d.supplierName}, dikirim ${Math.max(...d.items.map((x) => x.leadTimeDays))} hari` : undefined) : s.teks}>
      {buka ? <div className="flex gap-2 max-sm:w-full max-sm:*:flex-1">
        <button type="button" className="cb-btn" onClick={() => onPanel({ type: "po", id: d.id })}>Tinjau draf PO</button>
        {d.status === "PENDING" ? <button type="button" className="cb-btn cb-btn-ink" disabled={sibuk} onClick={() => void kirim(() => pintu.setujui(d.id))}><Check size={16} aria-hidden="true" />{sibuk ? "Menyetujui" : "Setujui"}</button> : null}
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
      return <Baris icon={Package} ok={!kurang.length} judul={kurang.length ? `Kurang ${kurang.map((l) => `${l.name} ${formatQty(l.shortage, l.baseUnit)}`).join(", ")}` : `Bahan cukup untuk ${c.targetQty} ${c.offerName}`} isi={kurang.length ? kurang.map((l) => `Ada ${formatQty(l.stock ?? 0, l.baseUnit)}, perlu ${formatQty(l.need, l.baseUnit)}`).join(". ") : undefined} />;
    }
    case "ingatan":
      return <Baris icon={History} ok={c.saranQty === null} judul={`Promo terakhir terjual ${c.terjual} dari ${c.target}`} isi={c.saranQty === null ? undefined : `Coba ${c.saranQty} porsi dulu supaya bahannya tidak sisa`} />;
    case "approval":
      return <>{draftsForCard(ws, c.draftIds).map((id) => { const d = ws.drafts.find((x) => x.id === id); return d ? <BarisBelanja key={id} d={d} onPanel={onPanel} /> : null; })}</>;
    case "poster": {
      const p = ws.posters.find((x) => x.id === c.posterId);
      return p ? <div className="flex items-center gap-4 px-4 py-3.5"><div className="w-[74px] flex-none overflow-hidden rounded-[10px]"><PosterSvg poster={p} /></div><div className="min-w-0 flex-1"><p className="font-semibold">{p.status === "CURRENT" ? "Poster siap dipakai" : "Poster versi lama"}</p><button type="button" className="cb-btn mt-2" onClick={() => onGo("promo")}><ImageIcon size={16} aria-hidden="true" />Buka promo</button></div></div> : null;
    }
    case "pricing":
      return <div className="px-4 py-4"><p className="font-semibold">Harga {formatRupiah(c.priceIdr)} cuma untung {untungTeks(c.marginPct)}</p><p className="cb-muted text-[13px]">Modalnya {formatRupiah(c.hppIdr)}. Pilih harga yang untungnya di atas {persen(c.thresholdPct / 100)}{c.replaces ? `. Ini akan menggantikan rencana ${c.replaces.targetQty} porsi di harga ${formatRupiah(c.replaces.priceIdr)}` : ""}:</p>
        <div className="mt-3 grid grid-cols-3 gap-2 max-sm:grid-cols-1">{c.options.map((o) => <button key={o.priceIdr} type="button" className="rk-pilihan justify-between! p-3.5! disabled:opacity-55" disabled={!aktif || !c.actionable || c.budgetIdr === undefined} onClick={() => onHarga(c, o.priceIdr)}><b className="text-[16px] font-semibold">{formatRupiah(o.priceIdr)}</b><span className="cb-muted text-[12.5px]">Untung {untungTeks(o.marginPct)}</span></button>)}</div></div>;
    case "replace":
      return <div className="px-4 py-4"><p className="font-semibold">Ganti rencana {c.offerName}?</p>
        <dl className="mt-3 grid grid-cols-2 gap-2">{[["Rencana sekarang", c.replaces.targetQty, c.replaces.priceIdr], ["Yang baru", c.targetQty, c.priceIdr]].map(([k, n, h]) => <div key={k} className="cb-well rounded-[14px] px-4 py-3"><dt className="cb-muted text-[12.5px]">{k}</dt><dd className="font-semibold">{n} porsi, {formatRupiah(Number(h))}</dd></div>)}</dl>
        <div className="mt-3 flex flex-wrap gap-2 max-sm:*:flex-1"><button type="button" className="cb-btn cb-btn-ink" disabled={!aktif} onClick={() => onHarga(c, c.priceIdr)}><Check size={16} aria-hidden="true" />Ganti dengan yang baru</button><button type="button" className="cb-btn" onClick={() => onGo("approvals")}>Lihat yang sekarang</button></div></div>;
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
