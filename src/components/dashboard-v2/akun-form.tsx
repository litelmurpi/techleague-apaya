"use client";
// Isi Pengaturan untuk akun yang sedang masuk: profil dan password. Password tidak pernah disimpan di browser.

import { useState, type FormEvent } from "react";
import { Eye, EyeOff, KeyRound, Save } from "lucide-react";
import { EMAIL } from "./alamat";
import { Isian } from "./bagian";
import { MIN_PASSWORD, pintu, useKirim, type Akun } from "./pintu";

type Props = { akun: Akun; toast: (t: string) => void };
const Galat = ({ id, teks }: { id: string; teks: string }) => (teks ? <p id={id} role="alert" className="font-semibold text-[var(--cb-down)] sm:col-span-2">{teks}</p> : null);

export function FormProfil({ akun, toast }: Props) {
  const [nama, setNama] = useState(akun.nama);
  const [email, setEmail] = useState(akun.email);
  const [password, setPassword] = useState("");
  const { sibuk, galat, setGalat, kirim } = useKirim();
  const gantiEmail = email.trim() !== akun.email;
  const simpan = async (e: FormEvent) => {
    e.preventDefault();
    if (nama.trim().length < 2) return setGalat("Isi namamu, minimal 2 huruf.");
    if (!EMAIL.test(email.trim())) return setGalat("Periksa lagi alamat emailnya.");
    if (gantiEmail && !password) return setGalat("Masukkan password sekarang untuk mengganti email.");
    const ok = await kirim(() => pintu.simpanProfil({ nama: nama.trim() === akun.nama ? undefined : nama.trim(), ...(gantiEmail ? { email: email.trim(), password } : {}) }));
    if (gantiEmail) setPassword("");
    if (ok) toast("Profil tersimpan");
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="grid gap-3.5 sm:grid-cols-2">
      <Isian label="Nama"><input className="cb-input h-12!" value={nama} maxLength={60} autoComplete="name" onChange={(e) => setNama(e.target.value)} /></Isian>
      <Isian label="Email"><input className="cb-input h-12!" type="email" value={email} maxLength={120} autoComplete="email" onChange={(e) => setEmail(e.target.value)} /></Isian>
      {gantiEmail ? <Isian label="Password sekarang"><input className="cb-input h-12!" type="password" value={password} maxLength={128} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} /></Isian> : null}
      <Galat id="galat-profil" teks={galat} />
      <button type="submit" className="cb-btn cb-btn-ink justify-self-start max-sm:h-12! max-sm:w-full sm:col-span-2" disabled={sibuk || (nama.trim() === akun.nama && !gantiEmail)}><Save size={16} aria-hidden="true" />{sibuk ? "Menyimpan" : "Simpan profil"}</button>
    </form>
  );
}

export function FormPassword({ akun, toast, onTutup }: Props & { onTutup: () => void }) {
  const [isi, setIsi] = useState({ lama: "", baru: "", ulang: "" });
  const [lihat, setLihat] = useState(false);
  const { sibuk, galat, setGalat, kirim } = useKirim("Password gagal diganti.");
  const simpan = async (e: FormEvent) => {
    e.preventDefault();
    if (!isi.lama) return setGalat("Masukkan password sekarang.");
    if (isi.baru.length < MIN_PASSWORD) return setGalat(`Password baru minimal ${MIN_PASSWORD} karakter.`);
    if (isi.baru === isi.lama) return setGalat("Password baru harus berbeda dari yang sekarang.");
    if (isi.baru !== isi.ulang) return setGalat("Ulangan password baru belum sama.");
    if (await kirim(() => pintu.gantiPassword({ lama: isi.lama, baru: isi.baru }))) { toast("Password diganti"); onTutup(); }
  };
  const kolom = (k: keyof typeof isi, label: string, auto: string) => (
    <Isian label={label}><input className="cb-input h-12!" type={lihat ? "text" : "password"} value={isi[k]} maxLength={128} autoComplete={auto} autoCapitalize="none" spellCheck={false} onChange={(e) => setIsi((x) => ({ ...x, [k]: e.target.value }))} /></Isian>
  );
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="grid gap-3.5 sm:grid-cols-2">
      {/* Pengelola password butuh tahu akun mana yang diganti. */}
      <input type="email" value={akun.email} autoComplete="username" readOnly hidden />
      <div className="grid sm:col-span-2">{kolom("lama", "Password sekarang", "current-password")}</div>
      {kolom("baru", `Password baru, minimal ${MIN_PASSWORD} karakter`, "new-password")}
      {kolom("ulang", "Ulangi password baru", "new-password")}
      <p className="cb-muted text-[13px] sm:col-span-2">Perangkat lain harus masuk lagi setelah password diganti.</p>
      <Galat id="galat-password" teks={galat} />
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button type="submit" className="cb-btn cb-btn-ink max-sm:h-12! max-sm:w-full" disabled={sibuk || !(isi.lama || isi.baru || isi.ulang)}><KeyRound size={16} aria-hidden="true" />{sibuk ? "Menyimpan" : "Ganti password"}</button>
        <button type="button" className="cb-btn max-sm:h-12! max-sm:w-full" aria-pressed={lihat} onClick={() => setLihat((x) => !x)}>{lihat ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}{lihat ? "Sembunyikan password" : "Tampilkan password"}</button>
        <button type="button" className="cb-btn cb-btn-ghost max-sm:h-12! max-sm:w-full" onClick={onTutup}>Batal</button>
      </div>
    </form>
  );
}
