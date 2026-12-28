"use client";
// Promo: satu promo dari kesiapan, poster, sampai hasilnya. Menggabungkan Promo & Poster dengan Evaluasi.

import { useState, type FormEvent } from "react";
import { Check, CircleAlert, CircleCheck, ClipboardCheck, Copy, Lightbulb, Megaphone, MessageSquare, Package, Save, TrendingUp } from "lucide-react";
import { evaluateCampaign, formatQty, formatRupiah } from "@/lib/umkm-engine";
import { perishableNamesFor, recommendations } from "@/lib/workspace-model";
import type { PromoPlan, Workspace } from "./kedai";
import { pintu, useKirim } from "./pintu";
import { PosterDownload } from "@/components/dashboard/poster";
import { Isian, Judul, Karakter, Kosong, Kotak, angka, persen, type Panel, type Tujuan } from "./bagian";
import { bahan, terbuka } from "./belanja";
import { STATUS_PROMO, kapital, ramah, untungTeks, waktuTeks } from "./bahasa";

export function PromoView({ ws, onPanel, onGo }: { ws: Workspace; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void }) {
  const [pilih, setPilih] = useState<string | null>(null);
  const [now] = useState(Date.now);
  const promo = ws.plans.filter((p) => (p.status !== "SUPERSEDED" || ws.evaluations.some((e) => e.planId === p.id))).sort((a, b) => b.createdAt - a.createdAt);
  const p = promo.find((x) => x.id === pilih) ?? promo.find((x) => x.posterId) ?? promo[0];
  const rencana = <button type="button" className="cb-btn cb-btn-ink max-sm:h-12! max-sm:w-full" onClick={() => onGo("chat")}><Megaphone size={16} aria-hidden="true" />Rencanakan promo</button>;
  if (!p) return <Kotak label="Promo"><Kosong icon={Megaphone} teks="Belum ada promo">{rencana}</Kosong></Kotak>;

  return (
    <div className="rk grid items-start gap-4 lg:grid-cols-[minmax(260px,320px)_minmax(0,1fr)]">
      <Kotak label="Daftar promo" className="p-3">
        <ul className="cb-noscroll flex gap-1 max-lg:overflow-x-auto lg:grid">
          {promo.map((x) => { const s = statusPromo(x, ws); return (
            <li key={x.id} className="max-lg:min-w-[230px]"><button type="button" className="rk-baris" aria-current={x.id === p.id ? "true" : undefined} onClick={() => setPilih(x.id)}>
              <span className="min-w-0 flex-1"><b className="block font-semibold">{x.targetQty} {x.offerName}</b><span className="cb-muted block text-[12.5px]">{formatRupiah(x.priceIdr)}, {waktuTeks(x.createdAt, now)}</span><span className={`rk-status is-${s.nada} mt-1.5 inline-block text-[11.5px]!`}>{s.teks}</span></span>
            </button></li>
          ); })}
        </ul>
        <div className="p-2 pt-3">{rencana}</div>
      </Kotak>
      <Rincian key={p.id} p={p} ws={ws} onPanel={onPanel} onGo={onGo} />
    </div>
  );
}
const statusPromo = (p: PromoPlan, ws: Workspace) => (ws.evaluations.some((e) => e.planId === p.id) ? { teks: "Selesai", nada: "tunggu" as const } : STATUS_PROMO[p.status]);

function Rincian({ p, ws, onPanel, onGo }: { p: PromoPlan; ws: Workspace; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void }) {
  const poster = ws.posters.find((x) => x.id === p.posterId);
  const draf = ws.drafts.filter((d) => p.draftIds.includes(d.id));
  const tunggu = draf.filter(terbuka);
  const kurang = p.stock?.lines.filter((l) => !l.sufficient) ?? [];
  const cek: { ok: boolean; teks: string; aksi?: { label: string; jalan: () => void } }[] = [
    p.margin.passes ? { ok: true, teks: `Harga aman, untung ${untungTeks(p.margin.marginPct)}` } : { ok: false, teks: `Untung baru ${untungTeks(p.margin.marginPct)}, batasmu ${persen(p.margin.thresholdPct / 100)}`, aksi: { label: "Pilih harga", jalan: () => onGo("chat") } },
    ...(p.stock ? [!kurang.length ? { ok: true, teks: "Bahan cukup" } : tunggu.length ? { ok: false, teks: `Belanja ${tunggu.map(bahan).join(", ")} menunggu keputusanmu`, aksi: { label: "Tinjau", jalan: () => onPanel({ type: "po", id: tunggu[0].id }) } } : draf.some((d) => d.status === "REJECTED") ? { ok: false, teks: "Belanjanya kamu tolak" } : { ok: true, teks: "Belanja sudah disetujui" }] : []),
    ...(poster ? [{ ok: poster.status === "CURRENT", teks: poster.status === "CURRENT" ? "Poster siap" : "Poster versi lama" }] : []),
  ];
  const selesai = ws.evaluations.findLast((e) => e.planId === p.id);
  const bisaCatat = p.status === "EXECUTED" || p.status === "READY";

  return (
    <div className="@container grid gap-4">
      <div className="grid items-start gap-4 @[720px]:grid-cols-[minmax(0,1fr)_280px]">
        <div className="grid gap-4">
          <Kotak i={1} label="Ringkasan promo" className="p-6 max-sm:p-5">
            <h2 className="text-[25px] font-semibold leading-tight tracking-[-0.025em]">{p.targetQty} {p.offerName}</h2>
            <dl className="mt-5 grid grid-cols-3 gap-4">
              {[["Harga jual", formatRupiah(p.priceIdr)], ["Modal", formatRupiah(p.hppIdr)], ["Untung per porsi", formatRupiah(p.priceIdr - p.hppIdr)]].map(([k, v]) => <div key={k}><dt className="cb-muted text-[13px]">{k}</dt><dd className="mt-0.5 text-[clamp(16px,2.6cqw,21px)] font-semibold tracking-[-0.02em]">{v}</dd></div>)}
            </dl>
            <ul className="mt-5 divide-y divide-[var(--cb-line)] border-t border-[var(--cb-line)]">
              {cek.map((c) => <li key={c.teks} className="flex min-h-14 flex-wrap items-center gap-2.5 py-2">{c.ok ? <CircleCheck size={18} className="flex-none text-[var(--cb-up)]" aria-label="Beres" /> : <CircleAlert size={18} className="flex-none text-[var(--cb-warn)]" aria-label="Perlu tindakan" />}<span className="min-w-0 flex-1 font-medium">{c.teks}</span>{c.aksi ? <button type="button" className="cb-btn cb-btn-ink" onClick={c.aksi.jalan}><ClipboardCheck size={16} aria-hidden="true" />{c.aksi.label}</button> : null}</li>)}
            </ul>
          </Kotak>
          {bisaCatat || selesai ? <HasilPromo p={p} ws={ws} bisaCatat={bisaCatat} /> : null}
          {p.stock ? <Kotak i={3} label="Kebutuhan bahan" className="p-5">
            <Judul icon={Package}>Kebutuhan bahan</Judul>
            <ul className="mt-2 divide-y divide-[var(--cb-line)]">{p.stock.lines.map((l) => <li key={l.itemId} className="flex items-center justify-between gap-4 py-2.5"><span>{l.name}<span className="cb-muted block text-[12.5px]">Perlu {formatQty(l.need, l.baseUnit)}, stok sekarang {l.stock === null ? "belum dihitung" : formatQty(l.stock, l.baseUnit)}</span></span><span className={`rk-status ${l.sufficient ? "" : "is-awas"}`}>{l.sufficient ? "Cukup" : `Kurang ${formatQty(l.shortage, l.baseUnit)}`}</span></li>)}</ul>
          </Kotak> : null}
          {p.hppLines.length ? <Kotak i={3} label="Bahan per porsi" className="p-5">
            <Judul icon={TrendingUp}>Modal per porsi</Judul>
            <ul className="mt-2 divide-y divide-[var(--cb-line)]">{p.hppLines.map((l) => <li key={l.itemId} className="flex justify-between gap-4 py-2.5"><span>{l.name} <span className="cb-muted">{formatQty(l.qty, l.baseUnit)}</span></span><b className="font-semibold">{formatRupiah(l.costIdr)}</b></li>)}</ul>
          </Kotak> : null}
        </div>
        {poster ? (
          <div className="grid gap-4">
            <Kotak i={2} label="Poster" className="rk-poster p-4"><PosterDownload poster={poster} /></Kotak>
            <Kotak i={3} label="Teks promosi" className="grid gap-4 p-5"><Salin label="WhatsApp" teks={poster.copyWa} /><Salin label="Instagram" teks={poster.copyIg} /></Kotak>
          </div>
        ) : <Kotak i={2} label="Poster"><Kosong icon={MessageSquare} teks="Poster dibuat setelah harganya aman" /></Kotak>}
      </div>
    </div>
  );
}

function Salin({ label, teks }: { label: string; teks: string }) {
  const [status, setStatus] = useState<"" | "ok" | "gagal">("");
  return (
    <div>
      <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">{label}</h3>
        <button type="button" className="cb-btn cb-btn-sm" aria-label={`Salin teks ${label}`} onClick={async () => { try { await navigator.clipboard.writeText(teks); setStatus("ok"); } catch { setStatus("gagal"); } window.setTimeout(() => setStatus(""), 1800); }}>{status === "ok" ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}<span aria-live="polite">{status === "ok" ? "Tersalin" : status === "gagal" ? "Gagal, salin manual" : "Salin"}</span></button></div>
      <p className="cb-muted mt-1.5 text-[13.5px] leading-relaxed [overflow-wrap:anywhere]">{teks}</p>
    </div>
  );
}

function HasilPromo({ p, ws, bisaCatat }: { p: PromoPlan; ws: Workspace; bisaCatat: boolean }) {
  const simpanan = ws.evaluations.filter((e) => e.planId === p.id).reverse(), akhir = simpanan[0], kasir = p.posSales?.units ?? 0;
  const [now] = useState(Date.now);
  const [sumber, setSumber] = useState<"POS" | "MANUAL">(akhir?.source ?? (kasir ? "POS" : "MANUAL"));
  const [isi, setIsi] = useState(String(akhir?.actualUnitsSold ?? ""));
  const { sibuk, galat, setGalat, kirim } = useKirim("Hasil gagal disimpan.");
  const nilai = sumber === "POS" ? String(kasir) : isi;
  const ev = nilai !== "" ? evaluateCampaign(p.targetQty, Number(nilai), p.priceIdr, p.hppIdr, p.posSales) : null;
  const berubah = nilai !== String(akhir?.actualUnitsSold ?? "");
  const saran = ev ? recommendations(ev, ws.policy.marginThresholdPct, perishableNamesFor(ws, p.offerId)) : [];
  const simpan = async (e: FormEvent) => {
    e.preventDefault();
    if (nilai === "") return setGalat("Isi jumlah yang terjual.");
    await kirim(() => pintu.catatHasil(p.id, Number(nilai), sumber, p.posSales?.ref));
  };
  return (
    <Kotak i={2} label="Hasil promo" className="p-5">
      <Judul icon={ClipboardCheck}>Hasil promo</Judul>
      {bisaCatat ? (
        <form onSubmit={simpan} noValidate className="mt-3 grid gap-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Sumber angka"><label className="rk-opsi"><input type="radio" name="sumber" checked={sumber === "POS"} onChange={() => { setSumber("POS"); setGalat(""); }} />Dari kasir, {kasir} porsi</label><label className="rk-opsi"><input type="radio" name="sumber" checked={sumber === "MANUAL"} onChange={() => { setSumber("MANUAL"); setGalat(""); }} />Isi sendiri</label></div>
          <div className="flex flex-wrap items-end gap-3">
            {sumber === "MANUAL" ? <Isian label={`Terjual dari ${p.targetQty} porsi`}><input className="cb-input h-12! w-[170px]!" inputMode="numeric" maxLength={5} value={isi} onChange={(e) => { setIsi(angka(e.target.value)); setGalat(""); }} /></Isian> : null}
            <button type="submit" className="cb-btn cb-btn-ink h-12!" disabled={!berubah || sibuk}>{berubah || !akhir ? <Save size={16} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}{sibuk ? "Menyimpan" : berubah || !akhir ? "Simpan hasil" : "Tersimpan"}</button>
          </div>
        </form>
      ) : null}
      {galat ? <p role="alert" className="mt-2 font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}
      {ev ? (
        <>
          <dl className="mt-5 grid grid-cols-3 gap-4">{[["Terjual", `${ev.actualUnitsSold} dari ${ev.targetQty}`], ["Omzet", formatRupiah(ev.actualRevenueIdr)], ["Laba kotor", formatRupiah(ev.actualGrossProfitIdr)]].map(([k, v]) => <div key={k}><dt className="cb-muted text-[13px]">{k}</dt><dd className="mt-0.5 text-[clamp(15px,2.4cqw,19px)] font-semibold tracking-[-0.02em]">{v}</dd></div>)}</dl>
          <div className="rk-lintasan mt-4" role="img" aria-label={`Tercapai ${Math.round(ev.achievementPct)} persen dari target`}><i style={{ width: `${Math.min(100, ev.achievementPct)}%` }} /></div>
          <h3 className="mt-5 flex items-center gap-2.5 font-semibold"><Karakter agen="HQ" ukuran={26} />Saran promo berikutnya</h3>
          <ul className="mt-2 grid gap-2.5">{saran.map((s) => <li key={s} className="flex gap-2.5 leading-relaxed"><Lightbulb size={16} className="cb-muted mt-1 flex-none" aria-hidden="true" />{ramah(s)}</li>)}</ul>
        </>
      ) : null}
      {simpanan.length ? <section className="mt-5 border-t border-[var(--cb-line)] pt-4"><h3 className="font-semibold">Pernah disimpan</h3><ul className="mt-1 divide-y divide-[var(--cb-line)]">{simpanan.map((e) => <li key={e.id} className="flex justify-between gap-4 py-2.5"><span>{e.actualUnitsSold} dari {e.targetQty} porsi<span className="cb-muted block text-[12.5px]">{kapital(waktuTeks(e.createdAt, now))}{e.source ? (e.source === "POS" ? ", dari kasir" : ", diisi sendiri") : ""}</span></span><b className="font-semibold">{formatRupiah(e.actualGrossProfitIdr)}</b></li>)}</ul></section> : null}
    </Kotak>
  );
}
