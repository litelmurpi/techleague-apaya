"use client";
// Halaman masuk dan daftar. Akun sungguhan diperiksa server; dua tombol demo membuka kedai contoh sebagai Pemilik atau Staf.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { LogIn, ShieldCheck, ShoppingBasket, UserPlus } from "lucide-react";
import { Gaya, Karakter } from "@/components/dashboard-v2/bagian";
import { AGEN } from "@/components/dashboard-v2/bahasa";
import { STYLE } from "@/components/dashboard-v2/gaya";
import { pintu } from "@/components/dashboard-v2/pintu";
import { urbanist } from "@/components/huruf";
import { LogoKopilot } from "@/components/kopilot";
import { SignInDivider, SignInField, SignInPage } from "@/components/ui/sign-in";
import { ApiFailure, api } from "@/lib/api";
import type { AgentKey, Role } from "@/lib/workspace-model";

const KERJA: [AgentKey, string][] = [["OPS", "Memantau stok dari setiap penjualan"], ["FINANCE", "Menghitung laba dan membuat laporan"], ["HQ", "Merangkum kondisi kedai"], ["CREATIVE", "Membuat poster dan teks promo"]];
const PRESET = "kedai-kopi-senja";

const TAUTAN = "font-semibold text-[var(--cb-text)] underline underline-offset-4";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function Bingkai({ judul, foto, children }: { judul: string; foto: string; children: ReactNode }) {
  return (
    <div className={`${urbanist.variable} cb min-h-[100dvh]`} data-theme="light" data-palette="mono">
      <style>{STYLE}</style>
      <Gaya />
      <SignInPage
        title={judul}
        heroImageSrc={foto}
        brand={<Link href="/" aria-label="Kopilot, ke beranda" className="self-start"><LogoKopilot className="h-9 w-auto text-[#251C18]" /></Link>}
        cards={KERJA.map(([a, t]) => <div key={a} className="flex items-start gap-3 rounded-[20px] bg-[rgba(252,252,251,.92)] p-3.5 text-[#121212]"><Karakter agen={a} ukuran={36} /><p className="min-w-0 text-[13.5px] leading-snug"><b className="block text-[14.5px] font-semibold">{AGEN[a].nama}</b>{t}</p></div>)}
      >
        {children}
      </SignInPage>
    </div>
  );
}

/** Membuka sesi lalu masuk ke dashboard. */
function useMasuk() {
  const router = useRouter(), [galat, setGalat] = useState(""), [sibuk, setSibuk] = useState(false);

  async function masuk(buka: () => Promise<unknown>) {
    setSibuk(true); setGalat("");
    try { await buka(); }
    catch (e) { setSibuk(false); return setGalat(e instanceof Error ? e.message : "Belum bisa masuk. Coba lagi."); }
    // Sesi barunya dibaca dulu, supaya dashboard tidak sempat menampilkan isi sesi sebelumnya.
    await pintu.muatUlang();
    router.push("/dashboard");
  }
  return { galat, setGalat, sibuk, masuk };
}

export function LoginCard() {
  const { galat, setGalat, sibuk, masuk } = useMasuk();
  const demo = (role: Role) => masuk(async () => {
    // Sesi dari kunjungan sebelumnya dipindah ke kedai contoh; tanpa sesi, demo baru dibuat sebagai Pemilik.
    await api("/api/demo/preset", { body: { presetKey: PRESET } }).catch((e) => {
      if (e instanceof ApiFailure && e.status === 401) return api("/api/demo", { body: { presetKey: PRESET } });
      throw e;
    });
    await api("/api/demo/role", { body: { role } });
  });
  function akun(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget), email = String(f.get("email") ?? "").trim(), password = String(f.get("password") ?? "");
    if (!EMAIL.test(email)) return setGalat("Periksa lagi alamat emailnya.");
    if (!password) return setGalat("Masukkan passwordmu.");
    void masuk(() => api("/api/auth/login", { body: { email, password } }));
  }

  return (
    <Bingkai judul="Masuk ke usahamu" foto="/images/cafe-barista.webp">
      <form className="grid gap-4" onSubmit={akun} onChange={() => setGalat("")} noValidate>
        <SignInField label="Email" name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={120} placeholder="nama@usaha.id" />
        <SignInField label="Password" name="password" type="password" autoComplete="current-password" maxLength={128} />
        {galat ? <p role="alert" className="font-semibold text-[var(--cb-down)]">{galat}</p> : null}
        <button type="submit" className="cb-btn cb-btn-ink h-13! w-full text-[15px]!" disabled={sibuk}><LogIn size={17} aria-hidden="true" />{sibuk ? "Memeriksa" : "Masuk"}</button>
      </form>
      <SignInDivider>atau coba demo</SignInDivider>
      <div className="grid grid-cols-2 gap-3">
        {([["OWNER", "Pemilik", ShieldCheck], ["STAFF", "Staf", ShoppingBasket]] as const).map(([r, t, Ikon]) => <button key={r} type="button" className="cb-btn h-13! text-[15px]!" disabled={sibuk} onClick={() => void demo(r)} aria-label={`Coba demo sebagai ${t}`}><Ikon size={17} aria-hidden="true" />{t}</button>)}
      </div>
      <p className="cb-muted text-center">Belum punya akun? <Link href="/daftar" className={TAUTAN}>Buat akun</Link></p>
    </Bingkai>
  );
}

export function DaftarCard() {
  const { galat, setGalat, sibuk, masuk } = useMasuk();
  function daftar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget), isi = (k: string) => String(f.get(k) ?? "").trim(), password = String(f.get("password") ?? "");
    if (isi("nama").length < 2) return setGalat("Isi namamu, minimal 2 huruf.");
    if (isi("usaha").length < 3) return setGalat("Isi nama usahanya, minimal 3 huruf.");
    if (!EMAIL.test(isi("email"))) return setGalat("Periksa lagi alamat emailnya.");
    if (password.length < 8) return setGalat("Password minimal 8 karakter.");
    void masuk(() => api("/api/auth/register", { body: { name: isi("nama"), businessName: isi("usaha"), email: isi("email"), password } }));
  }
  return (
    <Bingkai judul="Buat akun" foto="/images/cafe-interior.webp">
      <form className="grid gap-4" onSubmit={daftar} onChange={() => setGalat("")} noValidate>
        <SignInField label="Nama" name="nama" autoComplete="name" maxLength={60} />
        <SignInField label="Nama usaha" name="usaha" autoComplete="organization" maxLength={60} />
        <SignInField label="Email" name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={254} placeholder="nama@usaha.id" />
        <SignInField label="Password, minimal 8 karakter" name="password" type="password" autoComplete="new-password" maxLength={128} />
        {galat ? <p role="alert" className="font-semibold text-[var(--cb-down)]">{galat}</p> : null}
        <button type="submit" className="cb-btn cb-btn-ink h-13! w-full text-[15px]!" disabled={sibuk}><UserPlus size={17} aria-hidden="true" />{sibuk ? "Membuat akun" : "Buat akun"}</button>
      </form>
      <p className="cb-muted text-center">Sudah punya akun? <Link href="/login" className={TAUTAN}>Masuk</Link></p>
    </Bingkai>
  );
}

const pantauTanda = (f: () => void) => { window.addEventListener("hashchange", f); return () => window.removeEventListener("hashchange", f); };

/** Dibuka dari tautan undangan. Tokennya di belakang tanda #, jadi tidak ikut terkirim ke log server. */
export function UndanganCard() {
  const token = useSyncExternalStore(pantauTanda, () => window.location.hash.slice(1), () => null);
  const [cek, setCek] = useState<{ token: string; info: { name: string; businessName: string } | null; pesan: string } | null>(null), { galat, setGalat, sibuk, masuk } = useMasuk();
  useEffect(() => {
    if (token === null) return;
    let batal = false;
    api<{ name: string; businessName: string }>("/api/auth/invite", { body: { token } }).then((info) => ({ token, info, pesan: "" }), (e: unknown) => ({ token, info: null, pesan: e instanceof Error ? e.message : "Undangan belum bisa dibuka. Coba lagi." }))
      .then((hasil) => { if (!batal) setCek(hasil); });
    return () => { batal = true; };
  }, [token]);
  const kini = cek?.token === token ? cek : null, foto = "/images/cafe-evening.webp";
  if (!kini) return <Bingkai judul="Undangan staf" foto={foto}><p role="status" className="cb-muted">Memeriksa undangan</p></Bingkai>;
  if (!kini.info) return <Bingkai judul="Undangan tidak bisa dibuka" foto={foto}><p className="text-[15px] leading-relaxed">{kini.pesan}</p><Link href="/login" className="cb-btn h-13! w-full text-[15px]!"><LogIn size={17} aria-hidden="true" />Ke halaman masuk</Link></Bingkai>;
  function gabung(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget), email = String(f.get("email") ?? "").trim(), password = String(f.get("password") ?? "");
    if (!EMAIL.test(email)) return setGalat("Periksa lagi alamat emailnya.");
    if (password.length < 8) return setGalat("Password minimal 8 karakter.");
    void masuk(() => api("/api/auth/invite/accept", { body: { token, email, password } }));
  }
  return (
    <Bingkai judul={`Gabung ke ${kini.info.businessName}`} foto={foto}>
      <p className="text-[15px] leading-relaxed">Halo {kini.info.name}, buat akun stafmu untuk membuka Kasir, Stok, dan Tugas.</p>
      <form className="grid gap-4" onSubmit={gabung} onChange={() => setGalat("")} noValidate>
        <SignInField label="Email" name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={254} placeholder="nama@email.com" />
        <SignInField label="Password, minimal 8 karakter" name="password" type="password" autoComplete="new-password" maxLength={128} />
        {galat ? <p role="alert" className="font-semibold text-[var(--cb-down)]">{galat}</p> : null}
        <button type="submit" className="cb-btn cb-btn-ink h-13! w-full text-[15px]!" disabled={sibuk}><UserPlus size={17} aria-hidden="true" />{sibuk ? "Membuka" : "Gabung"}</button>
      </form>
    </Bingkai>
  );
}
