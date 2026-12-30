"use client";
// Halaman masuk. Akun sungguhan diperiksa server; dua tombol demo membuka kedai contoh sebagai Pemilik atau Staf.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { LogIn, ShieldCheck, ShoppingBasket } from "lucide-react";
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

export function LoginCard() {
  const router = useRouter(), [galat, setGalat] = useState(""), [sibuk, setSibuk] = useState(false);

  async function masuk(buka: () => Promise<unknown>) {
    setSibuk(true); setGalat("");
    try { await buka(); }
    catch (e) { setSibuk(false); return setGalat(e instanceof Error ? e.message : "Belum bisa masuk. Coba lagi."); }
    // Sesi barunya dibaca dulu, supaya dashboard tidak sempat menampilkan isi sesi sebelumnya.
    await pintu.muatUlang();
    router.push("/dashboard");
  }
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
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return setGalat("Periksa lagi alamat emailnya.");
    if (!password) return setGalat("Masukkan passwordmu.");
    void masuk(() => api("/api/auth/login", { body: { email, password } }));
  }

  return (
    <div className={`${urbanist.variable} cb min-h-[100dvh]`} data-theme="light" data-palette="mono">
      <style>{STYLE}</style>
      <Gaya />
      <SignInPage
        title="Masuk ke usahamu"
        heroImageSrc="/images/cafe-barista.webp"
        brand={<Link href="/" aria-label="Kopilot, ke beranda" className="self-start"><LogoKopilot className="h-9 w-auto text-[#251C18]" /></Link>}
        cards={KERJA.map(([a, t]) => <div key={a} className="flex items-start gap-3 rounded-[20px] bg-[rgba(252,252,251,.92)] p-3.5 text-[#121212]"><Karakter agen={a} ukuran={36} /><p className="min-w-0 text-[13.5px] leading-snug"><b className="block text-[14.5px] font-semibold">{AGEN[a].nama}</b>{t}</p></div>)}
      >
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
      </SignInPage>
    </div>
  );
}
