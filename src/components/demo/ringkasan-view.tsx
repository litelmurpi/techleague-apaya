"use client";
// Ringkasan Pemilik: brief HQ, keputusan, uang, menu, stok, promo, dan panel tinjau.

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, CircleAlert, CircleCheck, ClipboardCheck, CornerDownLeft, Download, ListTree, MessageSquare, PackagePlus, Search, ShoppingBasket, Truck, Wallet } from "lucide-react";
import { DEFAULT_PERIOD, readDataQuestion } from "@/lib/data-question";
import { formatRupiah } from "./mesin/umkm-engine";
import type { PoDraft, Workspace } from "./mesin/workspace-model";
import { pintu, useKirim } from "./pintu";
import { Bola, Judul, Karakter, KepalaPanel, Kotak, PanelKanan, persen, type Panel, type Tujuan } from "./bagian";
import { FormSupplier, IsiBelanja, alasan, bahan, drafTerbuka } from "./belanja";
import { ramah, untungTeks } from "./bahasa";
import { KerjaAgen, MulaiUsaha } from "./arah-view";
import { Grafik, IsiKartu, Komposisi, Kegiatan, MenuUntung, PilihPeriode, Pola, PromoBelanja, StokHabis, Tren, kartuAngka, rpSingkat, selesai } from "./ringkasan-data";
import { PERIODE, ringkas, type Periode, type Ringkas } from "./penjualan";
import { jawabPemilik } from "./tanya-pemilik";

/* ── brief ── */
const F_TGL = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const rentang = (u: Ringkas) => (u.dari === u.sampai ? F_TGL.format(Date.parse(u.dari)) : `${F_TGL.format(Date.parse(u.dari))} sampai ${F_TGL.format(Date.parse(u.sampai))}`);

function isiBrief(ws: Workspace, u: Ringkas, awal: string) {
  const [d] = drafTerbuka(ws);
  const uang = !u.transaksi ? `${awal} belum ada penjualan.` : `${awal} laba kotor ${formatRupiah(u.laba)}${u.naikLaba === null || Math.abs(u.naikLaba) < 0.005 ? "" : `, ${u.naikLaba > 0 ? "naik" : "turun"} ${persen(u.naikLaba)}`}.`;
  if (!d) return `${uang} Tidak ada belanja yang menunggu keputusanmu.`;
  if (d.status === "PENDING") return `${uang} ${bahan(d)} kurang untuk ${d.offerName}, dan belanjanya menunggu persetujuanmu.`;
  if (d.status === "STALE") return `${uang} Data belanja ${bahan(d)} berubah dan perlu dihitung ulang.`;
  return `${uang} ${d.offerName} tertahan: ${d.unsourced.length ? `${d.unsourced.map((u) => u.itemName).join(", ")} belum punya supplier` : "belanjanya melewati batas"}.`;
}

function ekspor(ws: Workspace, u: Ringkas) {
  const baris: (string | number)[][] = [[ws.name, rentang(u)], [], ["Omzet", u.omzet], ["Modal bahan dan kemasan", u.modal], ["Laba kotor", u.laba], ["Porsi terjual", u.porsi], ["Transaksi", u.transaksi], [], ["Menu", "Porsi", "Omzet", "Laba kotor"], ...u.menu.map((m) => [m.nama, m.cup, m.omzet, m.laba]), [], [u.perJam ? "Jam" : "Tanggal", "Omzet", "Modal", "Laba kotor", "Porsi", "Transaksi"], ...u.titik.filter((t) => !t.nanti).map((t) => [t.at.replace("T", " jam "), t.omzet, t.modal, t.omzet - t.modal, t.porsi, t.transaksi])];
  const csv = baris.map((r) => r.map((c) => `"${String(c).replace(/^(?=[=+@-])/, "'").replaceAll('"', '""')}"`).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = `ringkasan-${u.dari}-${u.sampai}.csv`; a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function RingkasanView({ ws, onPanel, onGo, toast }: {
  ws: Workspace; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void; toast: (t: string) => void;
}) {
  const [periode, setPeriode] = useState<Periode>("7");
  const [now] = useState(Date.now);

  // Penjualan yang baru masuk dari kasir lebih muda dari `now` saat halaman dibuka.
  const u = ringkas(ws, periode, Math.max(now, ws.sales?.at(-1)?.at ?? 0));
  const p = PERIODE.find((x) => x.id === periode) ?? { awal: `Rentang ${rentang(u)}`, banding: u.titik.length === 1 || u.perJam ? "hari sebelumnya" : `${u.titik.length} hari sebelumnya` };
  const antre = drafTerbuka(ws);
  const d = antre[0];
  const teks = isiBrief(ws, u, p.awal);
  const rincian = () => onPanel({ type: "uang", periode });

  // Sebelum ada penjualan semua grafik masih nol, jadi yang tampil langkah menyiapkan usahanya.
  if (!ws.sales?.length) return (
    <div className="rk grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(300px,380px)]">
      <Kotak label="Siapkan usahamu" className="p-5"><MulaiUsaha ws={ws} onGo={onGo} /></Kotak>
      {d ? <Kotak i={1} label="Perlu keputusan" className="p-5"><Judul icon={ClipboardCheck} extra={<span className="rk-hitung">{antre.length}</span>}>Perlu keputusan</Judul><div className="mt-3"><KartuDraf d={d} ws={ws} onPanel={onPanel} toast={toast} /></div></Kotak> : null}
    </div>
  );

  return (
    <div className="rk @container">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <PilihPeriode ws={ws} value={periode} onChange={setPeriode} now={now} />
        <p className="cb-muted text-[13px]">{rentang(u)}</p>
        <div className="flex gap-2">
          <button type="button" className="cb-btn" onClick={() => onGo("kasir")}><ShoppingBasket size={16} aria-hidden="true" />Buka kasir</button>
          <button type="button" className="cb-btn max-sm:hidden" disabled={!u.transaksi} onClick={() => { ekspor(ws, u); toast("Ringkasan diunduh"); }}><Download size={16} aria-hidden="true" />Ekspor</button>
        </div>
      </div>
      <div className="grid grid-cols-12 gap-4 max-sm:gap-3">
        <Kotak i={0} label="Brief HQ" className="col-span-12 flex flex-col p-6 max-sm:p-5 @[900px]:col-span-8">
          <div className="flex items-center gap-3"><Karakter ukuran={44} /><b className="text-[15px] font-semibold">Brief HQ</b></div>
          <AnimatePresence mode="wait" initial={false}>
            <motion.p key={teks} aria-live="polite" className="my-5 min-h-[2.7em] max-w-[34em] text-[clamp(20px,2.3cqw,27px)] font-medium leading-[1.35] tracking-[-0.02em]" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.15 } }} transition={{ duration: 0.45 }}>{teks}</motion.p>
          </AnimatePresence>
          <div className="mt-auto flex flex-wrap gap-2">
            <button type="button" className="cb-btn" onClick={rincian}><Wallet size={16} aria-hidden="true" />Rincian laba</button>
            <button type="button" className="cb-btn" onClick={() => onGo("chat")}><MessageSquare size={16} aria-hidden="true" />Tanya HQ</button>
          </div>
        </Kotak>

        <Kotak i={1} label="Perlu keputusan" className="col-span-12 flex flex-col p-5 @[900px]:col-span-4">
          <Judul icon={ClipboardCheck} extra={antre.length ? <span className="rk-hitung">{antre.length}</span> : null}>Perlu keputusan</Judul>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={d?.id ?? "kosong"} className="mt-3 flex flex-1 flex-col" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10, transition: { duration: 0.18 } }} transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}>
              {d ? <KartuDraf d={d} ws={ws} onPanel={onPanel} toast={toast} /> : (
                <div className="rk-dalam grid flex-1 place-content-center justify-items-center gap-3 p-5 text-center">
                  <CircleCheck size={26} className="text-[var(--cb-up)]" aria-hidden="true" /><p className="font-semibold">Semua sudah diputuskan</p>
                </div>
              )}
            </motion.div>
          </AnimatePresence>
          {antre.length > 1 ? (
            <button type="button" className="rk-lanjut" onClick={() => onGo("approvals")}><span className="truncate">Berikutnya: {bahan(antre[1])}</span><span className="flex-none font-semibold text-[var(--cb-text)]">Lihat semua</span></button>
          ) : null}
        </Kotak>

        <Kotak i={2} label="Omzet" className="rk-oranye col-span-6 @[1100px]:col-span-3"><KartuUang label="Omzet" nilai={u.omzet} naik={u.naikOmzet} dari={u.lalu ? rpSingkat(u.lalu.omzet) : p.banding} tren={selesai(u).map((t) => t.omzet)} onClick={rincian}>{u.porsi.toLocaleString("id-ID")} porsi, {u.transaksi.toLocaleString("id-ID")} transaksi</KartuUang></Kotak>
        <Kotak i={3} label="Laba kotor" className="rk-hijau col-span-6 @[1100px]:col-span-3"><KartuUang label="Laba kotor" nilai={u.laba} naik={u.naikLaba} dari={u.lalu ? rpSingkat(u.lalu.omzet - u.lalu.modal) : p.banding} tren={selesai(u).map((t) => t.omzet - t.modal)} onClick={rincian}>{u.omzet ? <Penggaris margin={u.margin * 100} batas={ws.policy.marginThresholdPct} /> : null}</KartuUang></Kotak>
        <Kotak i={4} label="Grafik omzet" className="col-span-12 flex flex-col p-5 max-sm:p-4 @[1100px]:col-span-6"><Grafik key={periode + u.dari} u={u} /></Kotak>

        {kartuAngka(u).map((k, i) => <Kotak key={k.judul} i={5 + i} label={k.judul} className="col-span-6 @[900px]:col-span-3"><IsiKartu k={k} /></Kotak>)}

        <Kotak i={9} label="Menu paling untung" className="col-span-12 p-5 @[900px]:col-span-7"><MenuUntung u={u} /></Kotak>
        <div className="col-span-12 grid content-stretch gap-4 max-sm:gap-3 @[900px]:col-span-5">
          <Kotak i={10} label="Komposisi omzet" className="@container p-5"><Komposisi key={periode} u={u} /></Kotak>
          <Kotak i={11} label="Akhir pekan dan hari kerja" className="p-5"><Pola ws={ws} now={now} /></Kotak>
        </div>
        <Kotak i={12} label="Perkiraan stok habis" className="@container col-span-12 p-5"><StokHabis ws={ws} now={now} /></Kotak>
        <Kotak i={13} label="Kerja agen" className="@container col-span-12 p-5"><KerjaAgen ws={ws} now={Math.max(now, ws.audit.at(-1)?.at ?? 0)} /></Kotak>
        <Kotak i={14} label="Promo dan belanja" className="col-span-12 p-5 @[900px]:col-span-6"><PromoBelanja ws={ws} now={now} onGo={onGo} /></Kotak>
        <Kotak i={15} label="Kegiatan terbaru" className="col-span-12 p-5 @[900px]:col-span-6"><Kegiatan ws={ws} now={now} onGo={onGo} /></Kotak>
      </div>
    </div>
  );
}

function KartuDraf({ d, ws, onPanel, toast }: { d: PoDraft; ws: Workspace; onPanel: (p: Panel) => void; toast: (t: string) => void }) {
  const bisa = d.status === "PENDING";
  const poin = alasan(d, ws).find((a) => a.ok === bisa);
  const tanpaSupplier = d.unsourced.length > 0;
  const { sibuk, galat, kirim } = useKirim();
  return (
    <div className="rk-dalam flex flex-1 flex-col gap-3 p-4">
      <div className="flex items-center gap-3">
        <Bola icon={bisa ? Truck : CircleAlert} warna={bisa ? "ops" : "stop"} />
        <div className="min-w-0"><p className="font-semibold leading-tight">{bisa ? `Beli ${bahan(d)}` : bahan(d)}</p><p className="cb-muted text-[12.5px]">{d.items.length ? `${formatRupiah(d.totalIdr)} · ${d.supplierName}` : `Untuk ${d.offerName}`}</p></div>
      </div>
      {galat ? <p role="alert" className="font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : poin ? <p className="rk-poin">{bisa ? <CircleCheck size={15} aria-hidden="true" /> : <CircleAlert size={15} aria-hidden="true" />}{poin.teks}</p> : null}
      <div className="mt-auto grid grid-cols-2 gap-2">
        {bisa ? <button type="button" className="cb-btn cb-btn-ink" disabled={sibuk} onClick={async () => { if (await kirim(() => pintu.setujui(d.id))) toast(`Belanja ${bahan(d)} disetujui`); }}><Check size={16} aria-hidden="true" />Setujui</button>
          : <button type="button" className="cb-btn cb-btn-ink" onClick={() => onPanel(tanpaSupplier ? { type: "supplier", itemId: d.unsourced[0].itemId, draftId: d.id } : { type: "po", id: d.id })}><PackagePlus size={16} aria-hidden="true" />{tanpaSupplier ? "Isi supplier" : "Perbaiki"}</button>}
        <button type="button" className="cb-btn" onClick={() => onPanel({ type: "po", id: d.id })}><Search size={16} aria-hidden="true" />Tinjau draf PO</button>
      </div>
    </div>
  );
}

function KartuUang({ label, nilai, naik, dari, tren, children, onClick }: { label: string; nilai: number; naik: number | null; dari: string; tren: number[]; children?: ReactNode; onClick: () => void }) {
  return (
    <div className="flex h-full min-h-[210px] flex-col p-5 max-sm:min-h-[184px] max-sm:p-4">
      <div className="flex items-center justify-between gap-2"><h2 className="text-[15px] font-semibold">{label}</h2>
        <button type="button" onClick={onClick} className="rk-rinci" aria-label={`Rincian ${label.toLowerCase()}`}><ListTree size={16} aria-hidden="true" /></button></div>
      <motion.p key={nilai} className="my-auto whitespace-nowrap py-3 text-[clamp(18px,2.65cqw,35px)] font-semibold tracking-[-0.035em] max-sm:text-[clamp(17px,5.1vw,26px)]" initial={{ opacity: 0.4, y: 6 }} animate={{ opacity: 1, y: 0 }}>{formatRupiah(nilai)}</motion.p>
      {naik !== null ? <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] font-medium"><span className="rk-naik">{Math.abs(naik) < 0.005 ? "Sama" : `${naik > 0 ? "Naik" : "Turun"} ${persen(naik)}`}</span>dari {dari}</p> : null}
      <Tren nilai={tren} className="mt-3" />
      <div className="mt-3 min-h-9 text-[12.5px] font-medium">{children}</div>
    </div>
  );
}

function Penggaris({ margin, batas }: { margin: number; batas: number }) {
  return (
    <div role="img" aria-label={`Untung ${untungTeks(margin)}, batas minimum ${batas}%`}>
      <div className="flex h-4 items-end justify-between" aria-hidden="true">{Array.from({ length: 34 }, (_, i) => { const p = (i / 33) * 100; const dekat = (x: number) => Math.abs(p - x) <= 1.52; return <i key={i} className={`rk-garis ${dekat(margin) ? "is-kini" : dekat(batas) ? "is-batas" : ""}`} />; })}</div>
      <p className="mt-1 flex justify-between gap-2" aria-hidden="true"><span>Batas {batas}%</span><b className="font-bold">Untung {untungTeks(margin)}</b></p>
    </div>
  );
}

/* ── tanya HQ ── */
type Jawab = { teks: string; aksi?: { label: string; jalan: () => void } };
const SARAN = ["Apa yang perlu diputuskan?", "Menu apa yang paling untung?", "Bagaimana laba 7 hari terakhir?", "Stok apa yang kurang?"];

export function TanyaHQ({ ws, onPanel, onGo }: { ws: Workspace; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void }) {
  const id = useId();
  const akar = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  const [buka, setBuka] = useState(false);
  const [q, setQ] = useState("");
  const [pilih, setPilih] = useState(-1);
  const [tanya, setTanya] = useState<string | null>(null);
  const [now] = useState(Date.now);
  const cocok = SARAN.filter((s) => s.toLowerCase().includes(q.trim().toLowerCase()));
  const tampil = cocok.length ? cocok : SARAN;

  useEffect(() => {
    const kunci = (e: globalThis.KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !document.querySelector("dialog[open]")) { e.preventDefault(); input.current?.focus(); } };
    const luar = (e: PointerEvent) => { if (!akar.current?.contains(e.target as Node)) setBuka(false); };
    window.addEventListener("keydown", kunci); window.addEventListener("pointerdown", luar);
    return () => { window.removeEventListener("keydown", kunci); window.removeEventListener("pointerdown", luar); };
  }, []);

  function jawab(teks: string): Jawab {
    const t = teks.toLowerCase(), u = ringkas(ws, "7", now), antre = drafTerbuka(ws);
    if (/putus|setuju|po\b|belanja/.test(t)) return antre.length
      ? { teks: `${antre.length} belanja menunggu: ${antre.map(bahan).join(" dan ")}.`, aksi: { label: "Tinjau", jalan: () => onPanel({ type: "po", id: antre[0].id }) } }
      : { teks: "Tidak ada belanja yang menunggu keputusanmu." };
    if (/stok|bahan|kurang/.test(t)) return { teks: antre.length ? `Yang kurang untuk promo: ${antre.map(bahan).join(" dan ")}.` : "Tidak ada kekurangan bahan yang menunggu keputusan.", aksi: antre.length ? { label: "Lihat belanja", jalan: () => onGo("approvals") } : undefined };
    const soal = readDataQuestion(teks, "2000-01-01", ws.offers, []), rinci = soal.period?.label !== DEFAULT_PERIOD || soal.menu.length > 0;
    const j = rinci && /omzet|laba|penjualan|laku|laris/.test(t) ? jawabPemilik(ws, teks, now) : null;
    if (j) return { teks: j.teks, aksi: { label: "Rincian laba", jalan: () => onPanel({ type: "uang" }) } };
    if (rinci && /menu|laku|untung|laba|omzet|uang/.test(t)) return { teks: "Pertanyaan ini perlu dibahas di Chat HQ.", aksi: { label: "Buka Chat HQ", jalan: () => onGo("chat") } };
    if (/menu|laku|untung/.test(t)) return { teks: u.menu[0] ? `${u.menu[0].nama} memberi laba terbesar 7 hari terakhir, ${formatRupiah(u.menu[0].laba)}.` : "Belum ada penjualan 7 hari terakhir.", aksi: { label: "Rincian laba", jalan: () => onPanel({ type: "uang" }) } };
    if (/laba|omzet|uang/.test(t)) return { teks: `7 hari terakhir omzet ${formatRupiah(u.omzet)} dan laba kotor ${formatRupiah(u.laba)}${u.naikLaba === null ? "" : `, ${u.naikLaba >= 0 ? "naik" : "turun"} ${persen(u.naikLaba)} dari 7 hari sebelumnya`}.`, aksi: { label: "Rincian laba", jalan: () => onPanel({ type: "uang" }) } };
    return { teks: "Pertanyaan ini perlu dibahas di Chat HQ.", aksi: { label: "Buka Chat HQ", jalan: () => onGo("chat") } };
  }
  function kirim(teks: string) { if (!teks.trim()) return; setQ(teks); setTanya(teks); setPilih(-1); }
  function tutup() { setBuka(false); setTanya(null); setQ(""); setPilih(-1); input.current?.blur(); }
  function tombol(e: KeyboardEvent) {
    if (e.key === "Escape") { e.preventDefault(); tutup(); return; }
    if (tanya || e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setBuka(true); setPilih((p) => (p + (e.key === "ArrowDown" ? 1 : p < 0 ? 0 : -1) + tampil.length) % tampil.length); }
    if (e.key === "Enter") { e.preventDefault(); kirim(pilih >= 0 ? tampil[pilih] : q); }
  }
  const j = tanya ? jawab(tanya) : null;

  return (
    <div ref={akar} className="rk-tanya" onKeyDown={tombol} onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setBuka(false); }}>
      <div className="rk-kolom">
      <span className="pointer-events-none absolute left-3 top-[11px] z-[1] flex"><Karakter ukuran={24} /></span>
      <input ref={input} role="combobox" aria-label="Tanya HQ" aria-expanded={buka && !tanya} aria-controls={`${id}-saran`} aria-autocomplete="list" aria-activedescendant={buka && !tanya && pilih >= 0 ? `${id}-${pilih}` : undefined}
        placeholder="Tanya HQ" autoComplete="off" maxLength={200} value={q} onFocus={() => setBuka(true)} onChange={(e) => { setQ(e.target.value); setTanya(null); setPilih(-1); setBuka(true); }} />
      <kbd>Ctrl K</kbd>
      <AnimatePresence>
        {buka ? (
          <motion.div className="cb-float absolute right-0 top-[calc(100%+8px)] w-[380px] max-w-[max(100%,min(380px,calc(100vw-86px)))] rounded-[22px] p-2" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }} transition={{ duration: 0.22 }}>
            {j ? (
              <div className="p-3" role="status">
                <div className="flex items-start gap-3"><Karakter ukuran={34} /><p className="pt-1 text-[15px] leading-normal">{j.teks}</p></div>
                {j.aksi ? <button type="button" className="cb-btn cb-btn-ink mt-3" onClick={() => { const f = j.aksi!.jalan; tutup(); f(); }}>{j.aksi.label}</button> : null}
              </div>
            ) : null}
            <ul id={`${id}-saran`} role="listbox" aria-label="Saran pertanyaan" hidden={!!j}>
              {tampil.map((s, i) => <li key={s} id={`${id}-${i}`} role="option" aria-selected={i === pilih} className="rk-saran" onPointerMove={() => setPilih(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => kirim(s)}><MessageSquare size={16} className="cb-muted flex-none" aria-hidden="true" /><span className="flex-1">{s}</span>{i === pilih ? <CornerDownLeft size={14} className="cb-faint" aria-hidden="true" /> : null}</li>)}
            </ul>
          </motion.div>
        ) : null}
      </AnimatePresence>
      </div>
    </div>
  );
}

/* ── panel kanan ── */
const PANEL_ID = "rk-panel-judul";
export function PanelRingkasan({ panel, ws, onClose, onPanel }: { panel: Panel; ws: Workspace; onClose: () => void; onPanel: (p: Panel) => void }) {
  // Isi terakhir ditahan supaya tidak hilang saat panel bergeser keluar.
  const [isi, setIsi] = useState<Panel>(null);
  if (panel && panel !== isi) setIsi(panel);
  const d = isi?.type === "po" ? ws.drafts.find((x) => x.id === isi.id) : undefined;
  return (
    <PanelKanan buka={!!panel} onClose={onClose} judulId={PANEL_ID}>
      {isi?.type === "uang" ? <IsiUang ws={ws} periode={isi.periode ?? "7"} onClose={onClose} />
        : isi?.type === "supplier" ? <FormSupplier key={isi.itemId} itemId={isi.itemId} draftId={isi.draftId} ws={ws} judulId={PANEL_ID} onClose={onClose} onPanel={onPanel} />
        : d ? <IsiBelanja key={d.id} d={d} ws={ws} judulId={PANEL_ID} onClose={onClose} onPanel={onPanel} /> : null}
    </PanelKanan>
  );
}

function IsiUang({ ws, periode, onClose }: { ws: Workspace; periode: Periode; onClose: () => void }) {
  const [now] = useState(Date.now);
  const u = ringkas(ws, periode, now);
  return (
    <>
      <KepalaPanel id={PANEL_ID} judul="Rincian laba" sub={rentang(u)} onClose={onClose} />
      <div className="cb-scroll flex-1 space-y-6 overflow-y-auto px-6 pb-6 max-sm:px-5">
        <dl className="cb-well rounded-[20px] px-5 py-2">
          {[["Omzet", u.omzet], ["Modal bahan dan kemasan", -u.modal], ["Laba kotor", u.laba]].map(([k, v], i) => <div key={k} className={`flex items-baseline justify-between gap-4 py-3 ${i === 2 ? "border-t border-[var(--cb-line-2)] text-[19px] font-semibold" : ""}`}><dt>{k}</dt><dd className="font-semibold">{Number(v) < 0 ? "−" : ""}{formatRupiah(Math.abs(Number(v)))}</dd></div>)}
        </dl>
        <p className="cb-muted">Belum dikurangi gaji, sewa, listrik, dan pajak.</p>
        <section><h3 className="font-semibold">Per menu</h3>
          <table className="mt-2 w-full text-left"><thead className="cb-muted text-[12.5px]"><tr><th className="py-2 font-medium">Menu</th><th className="py-2 text-right font-medium">Omzet</th><th className="py-2 text-right font-medium">Laba</th></tr></thead>
            <tbody>{u.menu.map((m) => <tr key={m.nama} className="border-t border-[var(--cb-line)]"><td className="py-3 pr-2 font-semibold">{m.nama}</td><td className="py-3 text-right">{formatRupiah(m.omzet)}</td><td className="py-3 pl-2 text-right font-semibold">{formatRupiah(m.laba)}</td></tr>)}</tbody></table>
        </section>
      </div>
    </>
  );
}
