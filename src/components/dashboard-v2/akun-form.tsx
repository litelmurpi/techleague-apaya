"use client";
// Isi Pengaturan yang disimpan server: nama usaha, dan untuk akun sungguhan juga profil dan password. Password tidak pernah disimpan di browser.

import { useState, type FormEvent } from "react";
import { Eye, EyeOff, KeyRound, Save } from "lucide-react";
import { Isian } from "./bagian";
import type { Akun } from "./kedai";
import { MIN_PASSWORD, pintu, useKirim } from "./pintu";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
type Props = { akun: Akun; toast: (t: string) => void };
const Galat = ({ id, teks }: { id: string; teks: string }) => (teks ? <p id={id} role="alert" className="font-semibold text-[var(--cb-down)] sm:col-span-2">{teks}</p> : null);

export function FormNamaUsaha({ nama: awal, toast }: { nama: string; toast: (t: string) => void }) {
  const [nama, setNama] = useState(awal);
  const { sibuk, galat, setGalat, kirim } = useKirim();
  const simpan = async (e: FormEvent) => {
    e.preventDefault();
    if (nama.trim().length < 3) return setGalat("Nama usaha minimal 3 huruf.");
    if (await kirim(() => pintu.gantiNamaUsaha(nama.trim()))) toast("Nama usaha diganti");
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex flex-wrap items-end gap-2.5">
      <div className="min-w-[200px] flex-1"><Isian label="Nama usaha"><input className="cb-input h-12!" value={nama} maxLength={60} autoComplete="organization" onChange={(e) => setNama(e.target.value)} /></Isian></div>
      <button type="submit" className="cb-btn cb-btn-ink h-12! max-sm:w-full" disabled={sibuk || nama.trim() === awal}><Save size={16} aria-hidden="true" />{sibuk ? "Menyimpan" : "Simpan nama"}</button>
      {galat ? <p role="alert" className="basis-full font-semibold text-[var(--cb-down)]">{galat}</p> : null}
    </form>
  );
}

export function FormProfil({ akun, toast }: Props) {
  const [nama, setNama] = useState(akun.name);
  const [email, setEmail] = useState(akun.email);
  const [password, setPassword] = useState("");
  const { sibuk, galat, setGalat, kirim } = useKirim();
  const gantiEmail = email.trim() !== akun.email;
  const simpan = async (e: FormEvent) => {
    e.preventDefault();
    if (nama.trim().length < 2) return setGalat("Isi namamu, minimal 2 huruf.");
    if (!EMAIL.test(email.trim())) return setGalat("Periksa lagi alamat emailnya.");
    if (gantiEmail && !password) return setGalat("Masukkan password sekarang untuk mengganti email.");
    const ok = await kirim(() => pintu.simpanProfil({ nama: nama.trim() === akun.name ? undefined : nama.trim(), ...(gantiEmail ? { email: email.trim(), password } : {}) }));
    if (gantiEmail) setPassword("");
    if (ok) toast("Profil tersimpan");
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="grid gap-3.5 sm:grid-cols-2">
      <Isian label="Nama"><input className="cb-input h-12!" value={nama} maxLength={60} autoComplete="name" onChange={(e) => setNama(e.target.value)} /></Isian>
      <Isian label="Email"><input className="cb-input h-12!" type="email" value={email} maxLength={120} autoComplete="email" onChange={(e) => setEmail(e.target.value)} /></Isian>
      {gantiEmail ? <Isian label="Password sekarang"><input className="cb-input h-12!" type="password" value={password} maxLength={128} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} /></Isian> : null}
      <Galat id="galat-profil" teks={galat} />
      <button type="submit" className="cb-btn cb-btn-ink h-12! justify-self-start max-sm:w-full sm:col-span-2" disabled={sibuk || (nama.trim() === akun.name && !gantiEmail)}><Save size={16} aria-hidden="true" />{sibuk ? "Menyimpan" : "Simpan profil"}</button>
    </form>
  );
}

export function FormPassword({ akun, toast }: Props) {
  const [isi, setIsi] = useState({ lama: "", baru: "", ulang: "" });
  const [lihat, setLihat] = useState(false);
  const { sibuk, galat, setGalat, kirim } = useKirim("Password gagal diganti.");
  const simpan = async (e: FormEvent) => {
    e.preventDefault();
    if (!isi.lama) return setGalat("Masukkan password sekarang.");
    if (isi.baru.length < MIN_PASSWORD) return setGalat(`Password baru minimal ${MIN_PASSWORD} karakter.`);
    if (isi.baru === isi.lama) return setGalat("Password baru harus berbeda dari yang sekarang.");
    if (isi.baru !== isi.ulang) return setGalat("Ulangan password baru belum sama.");
    if (await kirim(() => pintu.gantiPassword({ lama: isi.lama, baru: isi.baru }))) { setIsi({ lama: "", baru: "", ulang: "" }); setLihat(false); toast("Password diganti"); }
  };
  const kolom = (k: keyof typeof isi, label: string, auto: string) => (
    <Isian label={label}><input className="cb-input h-12!" type={lihat ? "text" : "password"} value={isi[k]} maxLength={128} autoComplete={auto} autoCapitalize="none" spellCheck={false} onChange={(e) => setIsi((x) => ({ ...x, [k]: e.target.value }))} /></Isian>
  );
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="grid gap-3.5 sm:grid-cols-2">
      {/* Pengelola password butuh tahu akun mana yang diganti. */}
      <input type="email" value={akun.email} autoComplete="username" readOnly hidden />
      {kolom("lama", "Password sekarang", "current-password")}
      <span className="max-sm:hidden" />
      {kolom("baru", `Password baru, minimal ${MIN_PASSWORD} karakter`, "new-password")}
      {kolom("ulang", "Ulangi password baru", "new-password")}
      <Galat id="galat-password" teks={galat} />
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button type="submit" className="cb-btn cb-btn-ink h-12! max-sm:w-full" disabled={sibuk || !(isi.lama || isi.baru || isi.ulang)}><KeyRound size={16} aria-hidden="true" />{sibuk ? "Menyimpan" : "Ganti password"}</button>
        <button type="button" className="cb-btn h-12! max-sm:w-full" aria-pressed={lihat} onClick={() => setLihat((x) => !x)}>{lihat ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}{lihat ? "Sembunyikan password" : "Tampilkan password"}</button>
      </div>
    </form>
  );
}
