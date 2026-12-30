"use client";
// Ganti akun (Pemilik atau Staf), ganti usaha, dan membuat usaha sendiri. Dibuka dari foto profil di kanan atas.

import { useEffect, useRef, useState, type FormEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, Plus, Store, Trash2 } from "lucide-react";
import type { BusinessType, Role, Workspace } from "./mesin/workspace-model";
import { pintu, useKirim } from "./pintu";
import { Isian, KepalaPanel, Konfirmasi, PanelKanan, angka, ribuan } from "./bagian";
import { ramah } from "./bahasa";

const inisial = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((x) => x[0]?.toUpperCase()).join("");
const MILIK_SENDIRI = "ws-custom-";

export function GantiAkun({ role, ws, usaha, pemilik, staf, demo, toast, onGanti }: { role: Role; ws: Workspace; usaha: Workspace[]; pemilik: string; staf: string; demo: boolean; toast: (t: string) => void; onGanti: (r: Role) => void }) {
  const [buka, setBuka] = useState(false);
  const [form, setForm] = useState(0);
  const [hapus, setHapus] = useState<Workspace | null>(null);
  const akar = useRef<HTMLDivElement>(null), tombol = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!buka) return;
    const luar = (e: PointerEvent) => { if (!akar.current?.contains(e.target as Node)) setBuka(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setBuka(false); tombol.current?.focus(); } };
    window.addEventListener("pointerdown", luar); window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("pointerdown", luar); window.removeEventListener("keydown", esc); };
  }, [buka]);
  const akun: { role: Role; nama: string; jabatan: string }[] = [{ role: "OWNER", nama: pemilik, jabatan: "Pemilik" }, { role: "STAFF", nama: staf, jabatan: "Staf" }];
  const aku = akun.find((a) => a.role === role)!;
  const ganti = async (a: (typeof akun)[number]) => { setBuka(false); if (a.role === role) return; const r = await pintu.gantiAkun(a.role); if (r.ok) onGanti(a.role); toast(r.ok ? `Masuk sebagai ${a.nama}, ${a.jabatan}` : r.message); };
  const pindah = async (w: Workspace) => { setBuka(false); if (w.id === ws.id) return; const r = await pintu.pindahUsaha(w.id); toast(r.ok ? `Pindah ke ${w.name}` : r.message); };

  return (
    <div ref={akar} className="relative">
      <button ref={tombol} type="button" className="rk-akun" aria-haspopup="true" aria-expanded={buka} aria-label={`Ganti akun, sekarang ${aku.nama}, ${aku.jabatan}`} onClick={() => setBuka((x) => !x)}>
        <span className="rk-foto" data-peran={role} aria-hidden="true">{inisial(aku.nama)}</span><span className="max-sm:hidden lg:max-[1200px]:hidden">{aku.jabatan}</span>
      </button>
      <AnimatePresence>
        {buka ? (
          <motion.div className="cb-float absolute right-0 top-[calc(100%+8px)] z-50 w-[300px] rounded-[22px] p-2" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }} transition={{ duration: 0.22 }}>
            <p className="cb-muted px-3 pb-1 pt-2 text-[12.5px] font-medium">{demo ? "Ganti akun" : "Akun"}</p>
            <ul>{akun.filter((a) => demo || a.role === role).map((a) => <li key={a.role}><button type="button" className="rk-baris py-2.5!" aria-current={a.role === role ? "true" : undefined} onClick={() => void ganti(a)}><span className="rk-foto" data-peran={a.role} aria-hidden="true">{inisial(a.nama)}</span><span className="min-w-0 flex-1"><b className="block truncate font-semibold">{a.nama}</b><span className="cb-muted text-[12.5px]">{a.jabatan}</span></span>{a.role === role ? <Check size={17} aria-hidden="true" /> : null}</button></li>)}</ul>
            <p className="cb-muted px-3 pb-1 pt-3 text-[12.5px] font-medium">Usaha</p>
            <ul>{usaha.map((w) => <li key={w.id} className="flex items-center gap-1"><button type="button" className="rk-baris min-w-0 flex-1 py-2.5!" aria-current={w.id === ws.id ? "true" : undefined} onClick={() => void pindah(w)}><Store size={17} className="cb-muted flex-none" aria-hidden="true" /><span className="min-w-0 flex-1 truncate font-medium">{w.name}</span>{w.id === ws.id ? <Check size={17} aria-hidden="true" /> : null}</button>{role === "OWNER" && demo && w.id.startsWith(MILIK_SENDIRI) ? <button type="button" className="grid h-11 w-11 flex-none place-items-center rounded-full text-[var(--cb-down)] hover:bg-[var(--cb-well)]" aria-label={`Hapus ${w.name}`} onClick={() => { setBuka(false); setHapus(w); }}><Trash2 size={17} aria-hidden="true" /></button> : null}</li>)}</ul>
            {role === "OWNER" && !usaha.some((w) => w.id.startsWith(MILIK_SENDIRI)) ? <button type="button" className="rk-baris py-2.5! font-medium" onClick={() => { setBuka(false); setForm(Date.now()); }}><Plus size={17} className="cb-muted flex-none" aria-hidden="true" />Buat usaha sendiri</button> : null}
          </motion.div>
        ) : null}
      </AnimatePresence>
      <PanelKanan buka={form > 0} onClose={() => setForm(0)} judulId="usaha-panel">{form ? <FormUsaha key={form} onClose={() => setForm(0)} toast={toast} /> : null}</PanelKanan>
      <Konfirmasi buka={!!hapus} judul="Hapus usaha?" aksi="Hapus usaha" onBatal={() => setHapus(null)} onYa={async () => { if (!hapus) return; const r = await pintu.hapusUsaha(hapus.id); toast(r.ok ? `${hapus.name} dihapus` : r.message); setHapus(null); }}>
        <b className="font-semibold text-[var(--cb-text)]">{hapus?.name}</b> beserta {hapus?.offers.length ?? 0} menu, {hapus?.items.length ?? 0} bahan, {hapus?.sales?.length ?? 0} transaksi, dan semua percakapannya akan hilang. Ini tidak bisa dikembalikan.
      </Konfirmasi>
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
    if (await kirim(() => pintu.buatUsaha({ name, businessType: String(f.get("jenis")) as BusinessType, marginThresholdPct: Number(untung), spendingLimitIdr: belanja === "" ? null : Number(belanja) }))) { toast(`${name} siap diisi`); onClose(); }
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex min-h-0 flex-1 flex-col">
      <KepalaPanel id="usaha-panel" judul="Buat usaha sendiri" onClose={onClose} />
      <div className="cb-scroll grid flex-1 content-start gap-4 overflow-y-auto px-6 pb-6 max-sm:px-5">
        <Isian label="Nama usaha"><input name="nama" className="cb-input h-12!" maxLength={40} autoComplete="off" /></Isian>
        <Isian label="Jenis usaha"><select name="jenis" className="cb-input h-12!"><option value="FNB">Makanan dan minuman</option><option value="BAKERY">Roti dan kue</option><option value="RETAIL">Toko</option><option value="OTHER">Lainnya</option></select></Isian>
        <Isian label="Untung minimal (%)"><input className="cb-input h-12!" inputMode="numeric" value={untung} maxLength={2} onChange={(e) => setUntung(angka(e.target.value))} /></Isian>
        <Isian label="Belanja maksimal per promo (Rp)"><input className="cb-input h-12!" inputMode="numeric" value={ribuan(belanja)} placeholder="Tanpa batas" maxLength={13} onChange={(e) => setBelanja(angka(e.target.value))} /></Isian>
      </div>
      <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5">{galat ? <p role="alert" className="mb-3 font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}<button type="submit" className="cb-btn cb-btn-ink h-12! w-full" disabled={sibuk}><Plus size={16} aria-hidden="true" />Buat usaha</button></footer>
    </form>
  );
}
