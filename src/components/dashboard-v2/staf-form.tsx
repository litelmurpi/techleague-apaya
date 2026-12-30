"use client";
// Staf di Pengaturan, khusus Pemilik dengan akun sendiri: undang, salin tautan, dan cabut akses.
// Password dibuat staf sendiri dari tautannya; Pemilik tidak pernah melihatnya.

import { useState, type FormEvent } from "react";
import { Link2, Send, UserMinus, UserPlus } from "lucide-react";
import { Isian, Konfirmasi } from "./bagian";
import { ALAMAT, EMAIL } from "./alamat";
import { pintu, useKirim, type Staf } from "./pintu";

const inisial = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((x) => x[0]?.toUpperCase()).join("");

export function DaftarStaf({ staf, toast }: { staf: Staf[]; toast: (t: string) => void }) {
  const [tambah, setTambah] = useState(false);
  const [cabut, setCabut] = useState<Staf | null>(null);
  const { sibuk, galat, setGalat, kirim } = useKirim("Undangan belum dibuat. Coba lagi.");
  const undang = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget), nama = String(f.get("nama") ?? "").trim(), email = String(f.get("email") ?? "").trim();
    if (nama.length < 2) return setGalat("Isi nama stafnya, minimal 2 huruf.");
    if (!EMAIL.test(email)) return setGalat("Periksa lagi alamat emailnya.");
    if (await kirim(() => pintu.undangStaf({ nama, email }))) { setTambah(false); toast(`Undangan untuk ${nama} disiapkan`); }
  };
  const salin = async (s: Staf) => {
    const r = await pintu.tautanUndangan(s.id);
    if (!r.ok || !r.token) return toast(r.message);
    try { await navigator.clipboard.writeText(`${location.origin}${ALAMAT.undangan}#${r.token}`); toast("Tautan undangan tersalin"); }
    catch { toast("Tautan gagal disalin. Coba lagi."); }
  };
  const ya = async () => {
    if (!cabut) return;
    const r = await pintu.cabutStaf(cabut.id);
    toast(!r.ok ? r.message : cabut.aktif ? `Akses ${cabut.nama} dicabut` : `Undangan ${cabut.nama} dibatalkan`); setCabut(null);
  };
  return (
    <>
      {staf.length ? <ul className="divide-y divide-[var(--cb-line)]">{staf.map((s) => (
        <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-2.5 py-3 first:pt-0">
          <span className="rk-foto" data-peran="STAFF" aria-hidden="true">{inisial(s.nama)}</span>
          <span className="min-w-[150px] flex-1"><b className="flex flex-wrap items-center gap-2 font-semibold"><span className="[overflow-wrap:anywhere]">{s.nama}</span><span className={`rk-status text-[11.5px]! ${s.aktif ? "" : "is-awas"}`}>{s.aktif ? "Aktif" : "Menunggu"}</span></b><span className="cb-muted block text-[13px] [overflow-wrap:anywhere]">{s.email}</span></span>
          <span className="flex gap-2 max-sm:w-full max-sm:*:flex-1">
            {s.aktif ? null : <button type="button" className="cb-btn cb-btn-sm" aria-label={`Salin tautan undangan ${s.nama}`} onClick={() => void salin(s)}><Link2 size={15} aria-hidden="true" />Salin tautan</button>}
            <button type="button" className="cb-btn cb-btn-sm text-[var(--cb-down)]!" aria-label={`${s.aktif ? "Cabut akses" : "Batalkan undangan"} ${s.nama}`} onClick={() => setCabut(s)}><UserMinus size={15} aria-hidden="true" />{s.aktif ? "Cabut akses" : "Batalkan"}</button>
          </span>
        </li>
      ))}</ul> : null}
      {tambah ? (
        <form onSubmit={undang} onChange={() => setGalat("")} noValidate className={`grid gap-3.5 sm:grid-cols-2 ${staf.length ? "border-t border-[var(--cb-line)] pt-4" : ""}`}>
          <Isian label="Nama staf"><input name="nama" className="cb-input h-12!" maxLength={60} autoComplete="off" autoFocus /></Isian>
          <Isian label="Email staf"><input name="email" type="email" className="cb-input h-12!" maxLength={120} autoComplete="off" autoCapitalize="none" spellCheck={false} /></Isian>
          {galat ? <p role="alert" className="font-semibold text-[var(--cb-down)] sm:col-span-2">{galat}</p> : null}
          <div className="flex flex-wrap gap-2 sm:col-span-2"><button type="submit" className="cb-btn cb-btn-ink max-sm:h-12! max-sm:w-full" disabled={sibuk}><Send size={16} aria-hidden="true" />{sibuk ? "Mengundang" : "Undang"}</button><button type="button" className="cb-btn cb-btn-ghost max-sm:h-12! max-sm:w-full" onClick={() => { setTambah(false); setGalat(""); }}>Batal</button></div>
        </form>
      ) : <button type="button" className="cb-btn justify-self-start max-sm:h-12! max-sm:w-full" onClick={() => setTambah(true)}><UserPlus size={16} aria-hidden="true" />Tambah staf</button>}
      <Konfirmasi buka={!!cabut} judul={cabut?.aktif ? `Cabut akses ${cabut.nama}?` : `Batalkan undangan ${cabut?.nama ?? ""}?`} aksi={cabut?.aktif ? "Cabut akses" : "Batalkan undangan"} onBatal={() => setCabut(null)} onYa={ya}>
        {cabut?.aktif ? `${cabut.nama} tidak bisa masuk lagi. Transaksi dan tugas yang sudah dicatat tetap ada.` : "Tautan yang sudah dikirim tidak bisa dipakai lagi."}
      </Konfirmasi>
    </>
  );
}
