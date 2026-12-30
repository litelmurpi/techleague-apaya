"use client";
// Belanja bahan (draf PO): alasan yang bisa dicek, rincian dengan setujui/ubah/tolak, dan isi supplier.
// Dipakai panel kanan di semua halaman dan kolom detail di Persetujuan.

import { useState, type FormEvent } from "react";
import { motion } from "motion/react";
import { ArrowRight, Ban, Check, CircleAlert, CircleCheck, Clock, FilePen, PackagePlus, RefreshCw, Save } from "lucide-react";
import { formatQty, formatRupiah } from "./mesin/umkm-engine";
import type { PoDraft, Workspace } from "./mesin/workspace-model";
import { kedaiKini, pintu, useKirim } from "./pintu";
import { TombolWa, nomorSupplier, nomorWa, pesanPesanan } from "./wa";
import { Isian, KepalaPanel, Karakter, angka, persen, ribuan, type Panel } from "./bagian";
import { ramah, untungTeks, waktuTeks } from "./bahasa";
import { bahan, drafTerbuka, terbuka } from "./belanja-model";
import { porsiMuat } from "./arah";
import { JejakPromo } from "./arah-view";

export { bahan, drafTerbuka, terbuka };
export const STATUS_BELANJA: Record<PoDraft["status"], { teks: string; nada: "ok" | "awas" | "stop" | "tunggu" }> = {
  PENDING: { teks: "Menunggu", nada: "awas" }, STALE: { teks: "Data berubah", nada: "awas" }, BLOCKED: { teks: "Tertahan", nada: "stop" },
  EXECUTED: { teks: "Disetujui", nada: "ok" }, REJECTED: { teks: "Ditolak", nada: "tunggu" }, SUPERSEDED: { teks: "Diganti", nada: "tunggu" },
};
/** Alasan yang bisa dicek dari data draf, bukan skor keyakinan. */
export function alasan(d: PoDraft, ws: Workspace): { ok: boolean; teks: string }[] {
  const hasil: { ok: boolean; teks: string }[] = [];
  const banding = d.items.filter((i) => i.alternatives.length);
  if (banding.length) hasil.push(banding.every((i) => i.alternatives.every((a) => a.totalIdr >= i.totalIdr))
    ? { ok: true, teks: `Termurah dari ${Math.max(...banding.map((i) => i.alternatives.length)) + 1} supplier` }
    : { ok: false, teks: "Ada supplier yang lebih murah" });
  if (d.spendingLimitIdr !== null && d.items.length) hasil.push(d.planTotalIdr <= d.spendingLimitIdr
    ? { ok: true, teks: `Masih di bawah batas belanja ${formatRupiah(d.spendingLimitIdr)}` }
    : { ok: false, teks: `Melewati batas belanja ${formatRupiah(d.spendingLimitIdr)}` });
  const plan = ws.plans.find((p) => p.id === d.planId);
  if (plan && !plan.prakiraan) hasil.push({ ok: plan.margin.passes, teks: `Promo untung ${untungTeks(plan.margin.marginPct)}, batasmu ${persen(plan.margin.thresholdPct / 100)}` });
  d.unsourced.forEach((u) => hasil.push({ ok: false, teks: `${u.itemName} belum punya supplier` }));
  if (d.status === "STALE") hasil.push({ ok: false, teks: "Data berubah sejak belanja ini disiapkan" });
  return hasil;
}

/** Draf pengganti dari rencana yang baru dihitung, supaya panel bisa langsung melanjutkan. */
export const drafBaru = (offerId?: string) => { const w = kedaiKini(); return drafTerbuka(w).find((d) => w.plans.find((p) => p.id === d.planId)?.offerId === offerId); };

export function IsiBelanja({ d, ws, judulId, onClose, onPanel, onLanjut, onSetuju }: { d: PoDraft; ws: Workspace; judulId: string; onClose?: () => void; onPanel: (p: Panel) => void; onLanjut?: () => void; onSetuju?: () => void }) {
  const [mode, setMode] = useState<"lihat" | "tolak" | "ubah">("lihat");
  const { sibuk, galat, setGalat, kirim } = useKirim();
  const [now] = useState(Date.now);
  const plan = ws.plans.find((p) => p.id === d.planId);
  const limit = d.spendingLimitIdr;
  const lanjut = () => { const n = drafBaru(plan?.offerId); if (n) onPanel({ type: "po", id: n.id }); else onClose?.(); };

  const tolak = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget).get("alasan") ?? "").trim();
    if (reason.length < 3) return setGalat("Tulis alasan minimal 3 huruf.");
    if (await kirim(() => pintu.tolak(d.id, reason))) setMode("lihat");
  };
  const ubah = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!plan) return;
    const f = new FormData(e.currentTarget);
    const target = Number(angka(String(f.get("target")))), harga = Number(angka(String(f.get("harga"))));
    if (target < 1) return setGalat("Isi jumlah porsi, minimal 1.");
    if (harga < 1) return setGalat("Isi harga jualnya.");
    const overrides = Object.fromEntries(d.items.map((it) => [it.itemId, String(f.get(`s-${it.itemId}`))]).filter(([id, q]) => q !== d.items.find((x) => x.itemId === id)!.quoteId));
    if (target === plan.targetQty && harga === plan.priceIdr && !Object.keys(overrides).length) { setGalat(""); return setMode("lihat"); }
    if (await kirim(() => pintu.ubahBelanja(d.id, { targetQty: target, priceIdr: harga, supplierOverrides: Object.keys(overrides).length ? overrides : undefined }))) lanjut();
  };

  if (d.status === "EXECUTED") return (
    <>
      <KepalaPanel id={judulId} judul={bahan(d)} sub={d.supplierName} onClose={onClose} />
      <motion.div role="status" className="grid flex-1 place-content-center justify-items-center gap-2 px-6 py-12 text-center" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}>
        <span className="rk-sukses"><Check size={30} strokeWidth={2.6} aria-hidden="true" /></span>
        <p className="mt-4 text-[22px] font-semibold tracking-[-0.02em]">Belanja disetujui</p>
        <p className="cb-muted">{d.poNumber}, {formatRupiah(d.totalIdr)}</p>
        <p className="cb-muted">Stok bertambah setelah barang diterima.</p>
      </motion.div>
      {plan && !plan.automationId ? <div className="mx-6 mb-5 rounded-[20px] p-5 shadow-[inset_0_0_0_1px_var(--cb-line)] max-sm:mx-5"><h3 className="mb-4 font-semibold">Promo {plan.targetQty} {plan.offerName}</h3><JejakPromo p={plan} ws={ws} /></div> : null}
      <div className="grid gap-2 px-6 max-sm:px-5"><TombolWa pesan={pesanPesanan(ws, d)} nomor={nomorSupplier(ws, d.supplierName)} label={`Kirim pesanan ke ${d.supplierName}`} className="h-12! w-full" />{nomorSupplier(ws, d.supplierName) ? null : <p className="cb-muted text-center text-[13px]">Nomornya belum diisi, jadi pilih kontaknya di WhatsApp</p>}</div>
      {onLanjut || onClose ? <footer className="p-6 max-sm:p-5"><button type="button" className="cb-btn h-12! w-full" onClick={onLanjut ?? onClose}>{onLanjut ? <>Belanja berikutnya<ArrowRight size={16} aria-hidden="true" /></> : "Selesai"}</button></footer> : null}
    </>
  );

  const st = STATUS_BELANJA[d.status];
  const lewat = terbuka(d) && limit !== null && d.planTotalIdr > limit, muat = lewat ? porsiMuat(ws, d) : null, adaLain = !plan?.prakiraan && d.items.some((i) => i.alternatives.some((a) => a.totalIdr < i.totalIdr));
  return (
    <>
      <KepalaPanel id={judulId} judul={d.items.length ? `Beli ${bahan(d)}` : bahan(d)} sub={`Untuk ${plan && !plan.prakiraan ? `${plan.targetQty} ` : ""}${d.offerName}, disiapkan ${waktuTeks(d.createdAt, now)}`} onClose={onClose} extra={onClose ? null : <span className={`rk-status is-${st.nada}`}>{st.teks}</span>} />
      {mode === "ubah" && plan ? (
        <form onSubmit={ubah} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="cb-scroll grid flex-1 grid-cols-2 content-start gap-4 overflow-y-auto px-6 pb-6 max-sm:px-5">
            <Isian label="Jumlah porsi"><input name="target" className="cb-input h-12!" inputMode="numeric" defaultValue={plan.targetQty} maxLength={5} /></Isian>
            <Isian label="Harga jual (Rp)"><input name="harga" className="cb-input h-12!" inputMode="numeric" defaultValue={plan.priceIdr.toLocaleString("id-ID")} maxLength={11} /></Isian>
            {d.items.map((it) => <Isian key={it.itemId} lebar label={`Supplier ${it.itemName}`}><select name={`s-${it.itemId}`} className="cb-input h-12!" defaultValue={it.quoteId}>{[it, ...it.alternatives].map((q) => <option key={q.quoteId} value={q.quoteId}>{q.supplierName}, {formatRupiah(q.totalIdr)}</option>)}</select></Isian>)}
          </div>
          <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5">
            {galat ? <p role="alert" className="mb-3 font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}
            <div className="flex justify-end gap-2"><button type="button" className="cb-btn" onClick={() => { setMode("lihat"); setGalat(""); }}>Batal</button><button type="submit" className="cb-btn cb-btn-ink" disabled={sibuk}><RefreshCw size={16} aria-hidden="true" />Hitung ulang</button></div>
          </footer>
        </form>
      ) : (
        <>
          <div className="cb-scroll flex-1 space-y-5 overflow-y-auto px-6 pb-6 max-sm:px-5">
            {d.items.length ? (
              <section className="cb-well rounded-[20px] p-5">
                <p className="cb-muted text-[13px]">Total belanja</p>
                <p className="mt-1 text-[34px] font-semibold leading-none tracking-[-0.035em]">{formatRupiah(d.totalIdr)}</p>
                {limit !== null ? <><div className="rk-lintasan mt-4" role="img" aria-label={`Terpakai ${formatRupiah(d.planTotalIdr)} dari batas ${formatRupiah(limit)}`}><i style={{ width: `${Math.min(100, (d.planTotalIdr / limit) * 100)}%` }} /></div><p className="cb-muted mt-2 text-[13px]">{d.planTotalIdr <= limit ? `Sisa batas belanja ${formatRupiah(limit - d.planTotalIdr)}` : `Lebih ${formatRupiah(d.planTotalIdr - limit)} dari batas belanja`}</p></> : null}
              </section>
            ) : null}
            {d.status === "PENDING" ? <p className="flex items-center gap-2 text-[14px]"><Clock size={16} className="cb-muted flex-none" aria-hidden="true" />Putuskan sebelum {waktuTeks(d.expiresAt, now)}</p> : null}
            {d.status === "REJECTED" ? <p className="cb-well rounded-[20px] p-5">Kamu menolak: {d.rejectReason}</p> : null}
            {terbuka(d) ? (
              <section className="rounded-[20px] p-5 shadow-[inset_0_0_0_1px_var(--cb-line)]">
                <h3 className="flex items-center gap-2.5 font-semibold"><Karakter agen="OPS" ukuran={28} />Hasil cek</h3>
                <ul className="mt-3 grid gap-2.5">{alasan(d, ws).map((a) => <li key={a.teks} className="flex gap-2">{a.ok ? <CircleCheck size={18} className="flex-none text-[var(--cb-up)]" aria-label="Sesuai" /> : <CircleAlert size={18} className="flex-none text-[var(--cb-down)]" aria-label="Perlu perhatian" />}<span>{a.teks}</span></li>)}</ul>
              </section>
            ) : null}
            {muat !== null || (lewat && adaLain) ? (
              <section>
                <h3 className="font-semibold">Supaya masuk batas</h3>
                <div className="mt-2 flex flex-wrap gap-2">
                  {muat !== null ? <button type="button" className="cb-btn cb-btn-ink" disabled={sibuk} onClick={async () => { if (await kirim(() => pintu.ubahBelanja(d.id, { targetQty: muat }))) lanjut(); }}><RefreshCw size={16} aria-hidden="true" />Kurangi jadi {muat} porsi</button> : null}
                  {adaLain ? <button type="button" className="cb-btn" onClick={() => setMode("ubah")}><FilePen size={16} aria-hidden="true" />Ganti supplier</button> : null}
                </div>
                <p className="cb-muted mt-2 text-[13px]">Batas belanja diatur di Menu & Supplier</p>
              </section>
            ) : null}
            {d.items.map((it) => (
              <section key={it.itemId}>
                <h3 className="font-semibold">{it.itemName}</h3>
                <dl className="mt-2 divide-y divide-[var(--cb-line)]">
                  {[["Kurang", formatQty(it.shortage, it.baseUnit)], ["Dibeli", `${it.packs} × ${it.packLabel}`], ...(it.excess > 0 ? [["Lebih", formatQty(it.excess, it.baseUnit) + (it.isPerishable ? ", mudah basi" : "")]] : []), ["Dikirim", `${it.leadTimeDays} hari`]].map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-2.5"><dt className="cb-muted">{k}</dt><dd className="text-right font-semibold">{v}</dd></div>)}
                </dl>
                {it.alternatives.length ? <><h4 className="mt-4 text-[13px] font-semibold">Pembanding supplier</h4><ul className="mt-2 grid gap-2">{[it, ...it.alternatives].map((s, i) => <li key={s.quoteId} className={`flex items-center justify-between gap-3 rounded-[14px] px-4 py-3 ${i === 0 ? "shadow-[inset_0_0_0_1.5px_var(--cb-text)]" : "cb-well"}`}><span><b className="font-semibold">{s.supplierName}</b>{i === 0 ? <span className="cb-muted">, dipilih</span> : null}</span><b className="font-semibold">{formatRupiah(s.totalIdr)}</b></li>)}</ul></> : null}
              </section>
            ))}
            {d.unsourced.map((u) => <section key={u.itemId} className="flex justify-between gap-4"><h3 className="font-semibold">{u.itemName}</h3><p className="cb-muted">Kurang {formatQty(u.shortage, u.baseUnit)}</p></section>)}
            {d.status === "STALE" ? <ul className="cb-muted list-disc pl-5">{d.staleDiff.map((s) => <li key={s}>{ramah(s)}</li>)}</ul> : null}
          </div>
          {terbuka(d) ? (
            <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5">
              {galat ? <p role="alert" className="mb-3 font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}
              {mode === "tolak" ? (
                <form onSubmit={tolak} noValidate>
                  <label className="grid gap-2 font-semibold">Alasan menolak<input name="alasan" autoFocus className="cb-input h-12!" maxLength={200} /></label>
                  <div className="mt-3 flex justify-end gap-2"><button type="button" className="cb-btn" onClick={() => { setMode("lihat"); setGalat(""); }}>Batal</button><button type="submit" className="cb-btn cb-btn-ink" disabled={sibuk}><Ban size={16} aria-hidden="true" />Tolak belanja</button></div>
                </form>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="cb-btn cb-btn-ghost text-[var(--cb-down)]!" onClick={() => setMode("tolak")}><Ban size={16} aria-hidden="true" />Tolak</button>
                  {plan?.prakiraan ? <span className="ml-auto" /> : <button type="button" className="cb-btn ml-auto" onClick={() => setMode("ubah")}><FilePen size={16} aria-hidden="true" />Ubah</button>}
                  {d.status === "PENDING" ? <button type="button" className="cb-btn cb-btn-ink max-sm:order-first max-sm:h-12! max-sm:w-full" disabled={sibuk} onClick={() => { onSetuju?.(); void kirim(() => pintu.setujui(d.id)); }}><Check size={16} aria-hidden="true" />Setujui {formatRupiah(d.totalIdr)}</button>
                    : d.status === "STALE" ? <button type="button" className="cb-btn cb-btn-ink max-sm:order-first max-sm:h-12! max-sm:w-full" disabled={sibuk} onClick={async () => { if (await kirim(() => pintu.hitungUlang(d.id))) lanjut(); }}><RefreshCw size={16} aria-hidden="true" />Hitung ulang</button>
                    : d.unsourced.length ? <button type="button" className="cb-btn cb-btn-ink max-sm:order-first max-sm:h-12! max-sm:w-full" onClick={() => onPanel({ type: "supplier", itemId: d.unsourced[0].itemId, draftId: d.id })}><PackagePlus size={16} aria-hidden="true" />Isi supplier</button> : null}
                </div>
              )}
            </footer>
          ) : null}
        </>
      )}
    </>
  );
}

/** Mengisi supplier lalu, bila datang dari belanja yang tertahan, langsung menghitung ulang belanja itu. */
export function FormSupplier({ itemId, draftId, quoteId, ws, judulId, onClose, onPanel }: { itemId: string; draftId?: string; quoteId?: string; ws: Workspace; judulId: string; onClose: () => void; onPanel: (p: Panel) => void }) {
  const lama = ws.quotes.find((q) => q.id === quoteId);
  const [item, setItem] = useState(lama?.itemId ?? (itemId || ws.items[0]?.id) ?? "");
  const [harga, setHarga] = useState(String(lama?.pricePerPackIdr ?? ""));
  const { sibuk, galat, setGalat, kirim } = useKirim("Supplier gagal disimpan.");
  const b = ws.items.find((x) => x.id === item);
  const simpan = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => String(f.get(k) ?? "").trim();
    const isi = Number(s("isi")), min = Number(s("min") || 1), hariKirim = Number(s("kirim") || 1);
    if (s("nama").length < 2) return setGalat("Isi nama suppliernya.");
    if (!s("kemasan")) return setGalat("Isi nama kemasannya, misalnya Botol 1 L.");
    if (!(isi > 0)) return setGalat("Isi kemasan harus lebih dari 0.");
    if (!(Number(harga) > 0)) return setGalat("Isi harga per kemasan.");
    const whatsapp = s("wa") ? nomorWa(s("wa")) : undefined;
    if (whatsapp === null) return setGalat("Periksa lagi nomor WhatsApp-nya, misalnya 0812 3456 7890.");
    const offerId = ws.plans.find((p) => p.id === ws.drafts.find((d) => d.id === draftId)?.planId)?.offerId;
    if (!(await kirim(() => pintu.simpanSupplier({ id: quoteId, supplierId: lama?.supplierId ?? s("nama").toLowerCase().replace(/\W+/g, "-"), supplierName: s("nama"), itemId: item, packSize: isi, packLabel: s("kemasan"), pricePerPackIdr: Number(harga), moqPacks: min, leadTimeDays: hariKirim, isActive: !lama || f.get("aktif") === "on", whatsapp })))) return;
    if (!draftId) return onClose();
    const baru = (await kirim(() => pintu.hitungUlang(draftId))) ? drafBaru(offerId) : undefined;
    if (baru) onPanel({ type: "po", id: baru.id }); else onClose();
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex min-h-0 flex-1 flex-col">
      <KepalaPanel id={judulId} judul={lama ? "Ubah supplier" : itemId && b ? `Supplier ${b.name}` : "Tambah supplier"} onClose={onClose} />
      <div className="cb-scroll grid flex-1 grid-cols-2 content-start gap-4 overflow-y-auto px-6 pb-6 max-sm:px-5">
        {!itemId && !lama ? <Isian lebar label="Bahan"><select className="cb-input h-12!" value={item} onChange={(e) => setItem(e.target.value)}>{ws.items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Isian> : null}
        <Isian lebar label="Nama supplier"><input name="nama" className="cb-input h-12!" defaultValue={lama?.supplierName} maxLength={60} autoComplete="off" /></Isian>
        <Isian lebar label="Nomor WhatsApp"><input name="wa" type="tel" className="cb-input h-12!" defaultValue={lama?.whatsapp ? `+${lama.whatsapp}` : ""} placeholder="Boleh dikosongkan" maxLength={20} autoComplete="off" /></Isian>
        <Isian label="Kemasan"><input name="kemasan" className="cb-input h-12!" defaultValue={lama?.packLabel} placeholder="Botol 1 L" maxLength={30} /></Isian>
        <Isian label={`Isi per kemasan (${b?.baseUnit ?? "pcs"})`}><input name="isi" className="cb-input h-12!" inputMode="numeric" defaultValue={lama?.packSize} maxLength={7} /></Isian>
        <Isian lebar label="Harga per kemasan (Rp)"><input className="cb-input h-12!" inputMode="numeric" value={ribuan(harga)} onChange={(e) => setHarga(angka(e.target.value))} maxLength={12} /></Isian>
        <Isian label="Minimal beli (kemasan)"><input name="min" className="cb-input h-12!" inputMode="numeric" defaultValue={lama?.moqPacks ?? 1} maxLength={4} /></Isian>
        <Isian label="Lama kirim (hari)"><input name="kirim" className="cb-input h-12!" inputMode="numeric" defaultValue={lama?.leadTimeDays ?? 1} maxLength={3} /></Isian>
        {lama ? <div className="col-span-2"><label className="rk-opsi"><input name="aktif" type="checkbox" defaultChecked={lama.isActive} />Masih dipakai</label></div> : null}
      </div>
      <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5">
        {galat ? <p role="alert" className="mb-3 font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}
        <button type="submit" className="cb-btn cb-btn-ink h-12! w-full" disabled={sibuk}><Save size={16} aria-hidden="true" />{draftId ? "Simpan dan hitung belanjanya" : "Simpan"}</button>
      </footer>
    </form>
  );
}
