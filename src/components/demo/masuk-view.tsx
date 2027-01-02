"use client";
// Halaman sebelum dashboard: masuk, daftar, lupa password, password baru, dan undangan staf. Semua aksinya lewat pintu.ts.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, KeyRound, LogIn, MailCheck, ShieldCheck, ShoppingBasket, UserPlus } from "lucide-react";
import { LogoKopilot } from "@/components/kopilot";
import { SignInDivider, SignInField, SignInPage } from "@/components/ui/sign-in";
import { ALAMAT, EMAIL, beranda } from "./alamat";
import { AGEN } from "./bahasa";
import { Gaya, Karakter } from "./bagian";
import { STYLE } from "./gaya";
import { MIN_PASSWORD, peranKini, pintu, useKirim } from "./pintu";
import type { AgentKey, Role } from "./mesin/workspace-model";

const KERJA: [AgentKey, string][] = [["HQ", "Merencanakan promo dari satu kalimat"], ["FINANCE", "Menjaga untung tetap di atas batas"], ["OPS", "Memantau stok dan memilih supplier"], ["CREATIVE", "Membuat poster dan teks promo"]];

function Bingkai({ judul, foto, children }: { judul: string; foto: string; children: ReactNode }) {
  return (
    <div className="cb min-h-[100dvh]" data-theme="light" data-palette="mono">
      <style>{STYLE}</style>
      <Gaya />
      <SignInPage
        title={judul}
        heroImageSrc={foto}
        brand={<LogoKopilot className="h-9 w-auto self-start text-[#251C18]" />}
        cards={KERJA.map(([a, t]) => <div key={a} className="flex items-start gap-3 rounded-[20px] bg-[rgba(252,252,251,.92)] p-3.5 text-[#121212]"><Karakter agen={a} ukuran={36} /><p className="min-w-0 text-[13.5px] leading-snug"><b className="block text-[14.5px] font-semibold">{AGEN[a].nama}</b>{t}</p></div>)}
      >
        {children}
      </SignInPage>
    </div>
  );
}
const Galat = ({ teks }: { teks: string }) => (teks ? <p role="alert" className="font-semibold text-[var(--cb-down)]">{teks}</p> : null);
const Kirim = ({ sibuk, teks, tunggu, icon: Ikon }: { sibuk: boolean; teks: string; tunggu: string; icon: typeof LogIn }) => <button type="submit" className="cb-btn cb-btn-ink h-13! w-full text-[15px]!" disabled={sibuk}><Ikon size={17} aria-hidden="true" />{sibuk ? tunggu : teks}</button>;
/** Next.js menyimpan halaman yang ditinggalkan dalam keadaan tersembunyi, jadi isian (termasuk password) dikosongkan saat pergi. */
function useFormBersih(bersihkan: () => void) {
  const form = useRef<HTMLFormElement>(null), simpan = useRef(bersihkan);
  useLayoutEffect(() => { simpan.current = bersihkan; });
  useLayoutEffect(() => { const f = form.current; return () => { f?.reset(); simpan.current(); }; }, []);
  return form;
}
const TAUTAN = "font-semibold text-[var(--cb-text)] underline underline-offset-4";

export function MasukView() {
  const router = useRouter(), { sibuk, galat, setGalat, kirim } = useKirim("Belum bisa masuk. Coba lagi."), form = useFormBersih(() => setGalat(""));
  const masuk = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget), email = String(f.get("email") ?? "").trim(), password = String(f.get("password") ?? "");
    if (!EMAIL.test(email)) return setGalat("Periksa lagi alamat emailnya.");
    if (!password) return setGalat("Masukkan passwordmu.");
    if (await kirim(() => pintu.masuk({ email, password }))) router.push(beranda(peranKini()));
  };
  const demo = async (role: Role) => { if (await kirim(() => pintu.masukDemo(role))) router.push(beranda(role)); };
  return (
    <Bingkai judul="Masuk ke usahamu" foto="/images/cafe-barista.webp">
      <form ref={form} className="grid gap-4" onSubmit={masuk} onChange={() => setGalat("")} noValidate>
        <SignInField label="Email" name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={120} placeholder="nama@usaha.id" />
        <SignInField label="Password" name="password" type="password" autoComplete="current-password" maxLength={128} extra={<Link href={ALAMAT.lupa} className="text-[13.5px] font-medium underline underline-offset-4">Lupa password?</Link>} />
        <Galat teks={galat} />
        <Kirim sibuk={sibuk} teks="Masuk" tunggu="Memeriksa" icon={LogIn} />
      </form>
      <SignInDivider>atau coba demo</SignInDivider>
      <div className="grid grid-cols-2 gap-3">
        {([["OWNER", "Pemilik", ShieldCheck], ["STAFF", "Staf", ShoppingBasket]] as const).map(([r, t, Ikon]) => <button key={r} type="button" className="cb-btn h-13! text-[15px]!" disabled={sibuk} onClick={() => void demo(r)} aria-label={`Coba demo sebagai ${t}`}><Ikon size={17} aria-hidden="true" />{t}</button>)}
      </div>
      <p className="cb-muted text-center">Belum punya akun? <Link href={ALAMAT.daftar} className={TAUTAN}>Buat akun</Link></p>
    </Bingkai>
  );
}

export function DaftarView() {
  const router = useRouter(), { sibuk, galat, setGalat, kirim } = useKirim("Akun belum dibuat. Coba lagi."), form = useFormBersih(() => setGalat(""));
  const daftar = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget), s = (k: string) => String(f.get(k) ?? "").trim(), password = String(f.get("password") ?? "");
    if (s("nama").length < 2) return setGalat("Isi namamu, minimal 2 huruf.");
    if (s("usaha").length < 3) return setGalat("Isi nama usahanya, minimal 3 huruf.");
    if (!EMAIL.test(s("email"))) return setGalat("Periksa lagi alamat emailnya.");
    if (password.length < MIN_PASSWORD) return setGalat(`Password minimal ${MIN_PASSWORD} karakter.`);
    if (await kirim(() => pintu.daftar({ nama: s("nama"), email: s("email"), password, usaha: s("usaha") }))) router.push(ALAMAT.pemilik);
  };
  return (
    <Bingkai judul="Buat akun" foto="/images/cafe-interior.webp">
      <form ref={form} className="grid gap-4" onSubmit={daftar} onChange={() => setGalat("")} noValidate>
        <SignInField label="Nama" name="nama" autoComplete="name" maxLength={60} />
        <SignInField label="Nama usaha" name="usaha" autoComplete="organization" maxLength={60} />
        <SignInField label="Email" name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={120} placeholder="nama@usaha.id" />
        <SignInField label={`Password, minimal ${MIN_PASSWORD} karakter`} name="password" type="password" autoComplete="new-password" maxLength={128} />
        <Galat teks={galat} />
        <Kirim sibuk={sibuk} teks="Buat akun" tunggu="Membuat akun" icon={UserPlus} />
      </form>
      <p className="cb-muted text-center">Sudah punya akun? <Link href={ALAMAT.masuk} className={TAUTAN}>Masuk</Link></p>
    </Bingkai>
  );
}

export function LupaView() {
  const [ke, setKe] = useState(""), { sibuk, galat, setGalat, kirim } = useKirim("Permintaan gagal dikirim. Coba lagi."), form = useFormBersih(() => { setKe(""); setGalat(""); });
  const minta = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get("email") ?? "").trim();
    if (!EMAIL.test(email)) return setGalat("Periksa lagi alamat emailnya.");
    if (await kirim(() => pintu.lupaPassword(email))) setKe(email);
  };
  const kembali = <Link href={ALAMAT.masuk} className="cb-btn h-13! w-full text-[15px]!"><ArrowLeft size={17} aria-hidden="true" />Kembali ke halaman masuk</Link>;
  return (
    <Bingkai judul={ke ? "Cek emailmu" : "Lupa password"} foto="/images/cafe-latte-art.webp">
      {ke ? <p role="status" className="flex gap-3 text-[15px] leading-relaxed"><MailCheck size={20} className="mt-0.5 flex-none text-[var(--cb-up)]" aria-hidden="true" /><span className="min-w-0 [overflow-wrap:anywhere]">Kalau {ke} terdaftar, tautan untuk membuat password baru dikirim ke sana.</span></p> : (
        <form ref={form} className="grid gap-4" onSubmit={minta} onChange={() => setGalat("")} noValidate>
          <SignInField label="Email akunmu" name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={120} placeholder="nama@usaha.id" />
          <Galat teks={galat} />
          <Kirim sibuk={sibuk} teks="Kirim tautan" tunggu="Mengirim" icon={MailCheck} />
        </form>
      )}
      {kembali}
    </Bingkai>
  );
}

const pantauTanda = (f: () => void) => { window.addEventListener("hashchange", f); return () => window.removeEventListener("hashchange", f); };
type Info = NonNullable<Awaited<ReturnType<typeof pintu.periksaTautan>>>;

/** Dibuka dari tautan email atau undangan. Tokennya di belakang tanda #, jadi tidak ikut terkirim ke log server. */
export function TautanView({ jenis }: { jenis: Info["jenis"] }) {
  const token = useSyncExternalStore(pantauTanda, () => location.hash.slice(1), () => null);
  const [cek, setCek] = useState<{ token: string; info: Info | null } | null>(null), [beres, setBeres] = useState(false);
  useEffect(() => {
    if (token === null) return;
    let batal = false;
    pintu.periksaTautan(token).catch(() => null).then((info) => { if (!batal) setCek({ token, info: info?.jenis === jenis ? info : null }); });
    return () => { batal = true; setCek(null); setBeres(false); };
  }, [token, jenis]);
  const undangan = jenis === "UNDANGAN", info = cek?.token === token ? cek.info : undefined, foto = undangan ? "/images/cafe-evening.webp" : "/images/cafe-latte-art.webp";
  if (beres) return <Bingkai judul="Password diganti" foto={foto}><Link href={ALAMAT.masuk} className="cb-btn cb-btn-ink h-13! w-full text-[15px]!"><LogIn size={17} aria-hidden="true" />Masuk</Link></Bingkai>;
  if (info === undefined) return <Bingkai judul={undangan ? "Undangan staf" : "Buat password baru"} foto={foto}><p role="status" className="cb-muted">Memeriksa tautan</p></Bingkai>;
  if (!info) return (
    <Bingkai judul="Tautan tidak berlaku" foto={foto}>
      <p className="text-[15px] leading-relaxed">{undangan ? "Minta pemilik usahamu mengirim undangan baru." : "Tautannya sudah dipakai atau lewat 1 jam."}</p>
      <Link href={undangan ? ALAMAT.masuk : ALAMAT.lupa} className="cb-btn cb-btn-ink h-13! w-full text-[15px]!">{undangan ? <ArrowLeft size={17} aria-hidden="true" /> : <MailCheck size={17} aria-hidden="true" />}{undangan ? "Ke halaman masuk" : "Minta tautan baru"}</Link>
    </Bingkai>
  );
  return <Bingkai judul={undangan ? `Gabung ke ${info.usaha}` : "Buat password baru"} foto={foto}><FormSandi token={token!} info={info} onBeres={() => setBeres(true)} /></Bingkai>;
}

function FormSandi({ token, info, onBeres }: { token: string; info: Info; onBeres: () => void }) {
  const router = useRouter(), undangan = info.jenis === "UNDANGAN", { sibuk, galat, setGalat, kirim } = useKirim("Password belum tersimpan. Coba lagi."), form = useFormBersih(() => setGalat(""));
  const simpan = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password") ?? "");
    if (password.length < MIN_PASSWORD) return setGalat(`Password minimal ${MIN_PASSWORD} karakter.`);
    if (!(await kirim(() => pintu.pakaiTautan(token, password)))) return;
    if (undangan) router.push(beranda(peranKini())); else onBeres();
  };
  return (
    <form ref={form} className="grid gap-4" onSubmit={simpan} onChange={() => setGalat("")} noValidate>
      <SignInField label="Email" name="email" type="email" autoComplete="username" value={info.email} readOnly />
      <SignInField label={`Password, minimal ${MIN_PASSWORD} karakter`} name="password" type="password" autoComplete="new-password" maxLength={128} />
      <Galat teks={galat} />
      <Kirim sibuk={sibuk} teks={undangan ? "Gabung" : "Simpan password"} tunggu="Menyimpan" icon={undangan ? UserPlus : KeyRound} />
    </form>
  );
}
