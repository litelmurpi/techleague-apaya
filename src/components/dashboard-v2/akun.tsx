"use client";
// Ganti akun (Pemilik atau Staf), ganti usaha, dan membuat usaha sendiri. Dibuka dari foto profil di kanan atas.

import { useEffect, useRef, useState, type FormEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, LogOut, Plus, Store } from "lucide-react";
import type { Role, Sesi } from "./kedai";
import { pintu, useKirim } from "./pintu";
import { Isian, KepalaPanel, PanelKanan, angka, ribuan } from "./bagian";
import { ramah } from "./bahasa";

const inisial = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((x) => x[0]?.toUpperCase()).join("");
const CONTOH = [{ key: "kedai-kopi-senja", nama: "Kedai Kopi Senja" }, { key: "kedai-kopi-pagi", nama: "Kedai Kopi Pagi" }];
const AKUN: { role: Role; nama: string; jabatan: string }[] = [{ role: "OWNER", nama: "Pemilik", jabatan: "Melihat uang dan memutuskan" }, { role: "STAFF", nama: "Staf", jabatan: "Kasir, stok, dan tugas" }];

/** Usaha yang bisa dibuka di sesi demo ini: contoh bawaan, dan satu usaha buatan sendiri. */
export const daftarUsaha = (sesi: Sesi) => !sesi.isDemo ? [{ key: "custom", nama: sesi.outlet.name }] : [...CONTOH, ...(sesi.ownBusiness ? [{ key: "custom", nama: sesi.ownBusiness.name }] : [])];

/** Memuat halaman masuk dari awal, jadi tidak ada data usaha yang tertinggal di memori. */
export async function keluar(toast: (t: string) => void) {
  const r = await pintu.keluar();
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- muat ulang penuh memang disengaja
  if (r.ok) window.location.assign("/login"); else toast(r.message);
}

export function GantiAkun({ sesi, toast }: { sesi: Sesi; toast: (t: string) => void }) {
  const role = sesi.actor.role, usaha = daftarUsaha(sesi), dibuka = sesi.workspace.presetKey ?? "custom";
  const [buka, setBuka] = useState(false);
  const [form, setForm] = useState(0);
  const [sibuk, setSibuk] = useState(false);
  const akar = useRef<HTMLDivElement>(null), tombol = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!buka) return;
    const luar = (e: PointerEvent) => { if (!akar.current?.contains(e.target as Node)) setBuka(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setBuka(false); tombol.current?.focus(); } };
    window.addEventListener("pointerdown", luar); window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("pointerdown", luar); window.removeEventListener("keydown", esc); };
  }, [buka]);
  const aku = AKUN.find((a) => a.role === role)!;
  const jalankan = async (kerja: ReturnType<typeof pintu.gantiAkun>, pesan: string) => { setBuka(false); setSibuk(true); const r = await kerja; setSibuk(false); toast(r.ok ? pesan : r.message); };
  const ganti = (a: (typeof AKUN)[number]) => (a.role === role ? setBuka(false) : void jalankan(pintu.gantiAkun(a.role), `Sekarang sebagai ${a.nama}`));
  const pindah = (w: { key: string; nama: string }) => (w.key === dibuka ? setBuka(false) : void jalankan(pintu.pindahUsaha(w.key), `Pindah ke ${w.nama}`));

  return (
    <div ref={akar} className="relative">
      <button ref={tombol} type="button" className="rk-akun" aria-haspopup="true" aria-expanded={buka} aria-label={`Akun, sekarang ${aku.nama}`} disabled={sibuk} onClick={() => setBuka((x) => !x)}>
        <span className="rk-foto" data-peran={role} aria-hidden="true">{inisial(aku.nama)}</span><span className="max-sm:hidden lg:max-[1200px]:hidden">{aku.nama}</span>
      </button>
      <AnimatePresence>
        {buka ? (
          <motion.div className="cb-float absolute right-0 top-[calc(100%+8px)] z-50 w-[300px] rounded-[22px] p-2" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }} transition={{ duration: 0.22 }}>
            <p className="cb-muted px-3 pb-1 pt-2 text-[12.5px] font-medium">{sesi.isDemo ? "Ganti akun" : "Akun"}</p>
            <ul>{AKUN.filter((a) => sesi.isDemo || a.role === role).map((a) => <li key={a.role}><button type="button" className="rk-baris py-2.5!" aria-current={a.role === role ? "true" : undefined} onClick={() => ganti(a)}><span className="rk-foto" data-peran={a.role} aria-hidden="true">{inisial(a.nama)}</span><span className="min-w-0 flex-1"><b className="block truncate font-semibold">{a.nama}</b><span className="cb-muted text-[12.5px]">{a.jabatan}</span></span>{a.role === role ? <Check size={17} aria-hidden="true" /> : null}</button></li>)}</ul>
            <p className="cb-muted px-3 pb-1 pt-3 text-[12.5px] font-medium">Usaha</p>
            <ul>{usaha.map((w) => <li key={w.key}><button type="button" className="rk-baris py-2.5!" aria-current={w.key === dibuka ? "true" : undefined} onClick={() => pindah(w)}><Store size={17} className="cb-muted flex-none" aria-hidden="true" /><span className="min-w-0 flex-1 truncate font-medium">{w.nama}</span>{w.key === dibuka ? <Check size={17} aria-hidden="true" /> : null}</button></li>)}</ul>
            {sesi.isDemo && role === "OWNER" && !sesi.ownBusiness ? <button type="button" className="rk-baris py-2.5! font-medium" onClick={() => { setBuka(false); setForm(Date.now()); }}><Plus size={17} className="cb-muted flex-none" aria-hidden="true" />Buat usaha sendiri</button> : null}
            <button type="button" className="rk-baris mt-1 border-t border-[var(--cb-line)] py-2.5! font-medium" onClick={() => { setBuka(false); void keluar(toast); }}><LogOut size={17} className="cb-muted flex-none" aria-hidden="true" />Keluar</button>
          </motion.div>
        ) : null}
      </AnimatePresence>
      <PanelKanan buka={form > 0} onClose={() => setForm(0)} judulId="usaha-panel">{form ? <FormUsaha key={form} onClose={() => setForm(0)} toast={toast} /> : null}</PanelKanan>
    </div>
  );
}

function FormUsaha({ onClose, toast }: { onClose: () => void; toast: (t: string) => void }) {
  const [untung, setUntung] = useState("35");
  const [belanja, setBelanja] = useState("300000");
  const { sibuk, galat, setGalat, kirim } = useKirim("Usaha gagal dibuat.");
  const simpan = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("nama") ?? "").trim();
    if (name.length < 3) return setGalat("Isi nama usahanya, minimal 3 huruf.");
    if (untung === "" || Number(untung) > 99) return setGalat("Untung minimal harus antara 0 dan 99%.");
    if (belanja !== "" && Number(belanja) < 1) return setGalat("Belanja maksimal harus lebih dari Rp0, atau kosongkan.");
    if (await kirim(() => pintu.buatUsaha({ name, businessType: "FNB", marginThresholdPct: Number(untung), spendingLimitIdr: belanja === "" ? null : Number(belanja) }))) { toast(`${name} siap diisi`); onClose(); }
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex min-h-0 flex-1 flex-col">
      <KepalaPanel id="usaha-panel" judul="Buat usaha sendiri" onClose={onClose} />
      <div className="cb-scroll grid flex-1 content-start gap-4 overflow-y-auto px-6 pb-6 max-sm:px-5">
        <Isian label="Nama usaha"><input name="nama" className="cb-input h-12!" maxLength={40} autoComplete="off" /></Isian>
        <Isian label="Untung minimal (%)"><input className="cb-input h-12!" inputMode="numeric" value={untung} maxLength={2} onChange={(e) => setUntung(angka(e.target.value))} /></Isian>
        <Isian label="Belanja maksimal per promo (Rp)"><input className="cb-input h-12!" inputMode="numeric" value={ribuan(belanja)} placeholder="Tanpa batas" maxLength={13} onChange={(e) => setBelanja(angka(e.target.value))} /></Isian>
      </div>
      <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5">{galat ? <p role="alert" className="mb-3 font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}<button type="submit" className="cb-btn cb-btn-ink h-12! w-full" disabled={sibuk}><Plus size={16} aria-hidden="true" />Buat usaha</button></footer>
    </form>
  );
}
