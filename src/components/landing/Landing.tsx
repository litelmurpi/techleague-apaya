// Landing Kopilot: menjelaskan produk dari atas ke bawah, satu bagian satu layar. Huruf, warna, tombol, dan kartunya sama dengan dashboard.
// Urutannya: apa ini, demonya, siapa yang bekerja, bedanya, cara kerja, fitur, di HP, peran, kendali, detail, mulai, tanya jawab.
import type { CSSProperties, ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowDown, Check, LogIn, Minus, Plus, UserPlus } from "lucide-react";
import { Gaya, Karakter } from "@/components/demo/bagian";
import { STYLE } from "@/components/demo/gaya";
import { LogoKopilot } from "@/components/kopilot";
import { CaraKerja } from "./CaraKerja";
import { DemoDashboard } from "./DemoDashboard";
import { Geser, Pentas, Tumpuk } from "./gerak";
import { GulirHalus } from "./halus";
import { GAYA_LANDING } from "./gaya-landing";
import { AGEN, BANDING, BEDA, DETAIL, FITUR, HP, MULAI, TANYA } from "./isi";
import { Kendali } from "./Kendali";
import { MenuHp } from "./MenuHp";
import { Penutup } from "./Penutup";
import { Peran } from "./Peran";
import { DAFTAR, MASUK } from "./tautan";

const NAVIGASI: [string, string][] = [["Cara kerja", "#cara-kerja"], ["Fitur", "#fitur"], ["Di HP", "#di-hp"], ["Pemilik dan staf", "#peran"], ["Tanya jawab", "#tanya-jawab"]];
const ke = (i: number) => ({ "--i": i }) as CSSProperties;
const Centang = ({ children }: { children: ReactNode }) => <li className="flex gap-3"><Check size={18} strokeWidth={2.5} className="mt-[3px] flex-none text-[var(--cb-up)]" aria-hidden="true" /><span>{children}</span></li>;

const Atas = () => (
  <header className="ld-atas">
    <div className="ld-lebar flex items-center justify-between gap-4">
      <a href="#atas" aria-label="Kopilot, ke atas" className="flex min-h-11 items-center"><LogoKopilot className="h-7 w-auto text-[var(--espresso)] sm:h-8" /></a>
      <nav aria-label="Bagian halaman" className="hidden lg:flex">{NAVIGASI.map(([t, h]) => <a key={h} href={h} className="ld-tautan">{t}</a>)}</nav>
      <div className="flex items-center gap-2">
        <Link href={MASUK} className="cb-btn h-11! max-sm:hidden"><LogIn size={16} aria-hidden="true" />Masuk</Link>
        <Link href={DAFTAR} className="cb-btn cb-btn-ink h-11! max-sm:px-3.5!"><UserPlus size={16} className="max-sm:hidden" aria-hidden="true" />Buat akun</Link>
        <MenuHp tautan={[...NAVIGASI, ["Masuk", MASUK]]} />
      </div>
    </div>
    <i className="ld-baca" aria-hidden="true" />
  </header>
);

export function Landing() {
  return (
    <div className="cb ld" data-theme="light" data-palette="mono" id="atas">
      <style>{STYLE}</style>
      <style>{GAYA_LANDING}</style>
      <Gaya />
      <Atas />
      <main>
        <section aria-labelledby="ld-judul" className="ld-pembuka">
          <h1 id="ld-judul">Kerjaan rutin kedai kopimu jalan otomatis</h1>
          <div>
            <p className="ld-isi">Begitu penjualan dicatat di kasir, Kopilot mengurangi stok, menghitung laba, memberi tugas ke staf, dan mengirim laporannya ke emailmu. Belanja tetap menunggu persetujuanmu.</p>
            <div className="mt-7 flex flex-wrap gap-3"><Link href={DAFTAR} className="cb-btn cb-btn-ink ld-btn"><UserPlus size={17} aria-hidden="true" />Buat akun</Link><a href="#cara-kerja" className="cb-btn ld-btn"><ArrowDown size={17} aria-hidden="true" />Cara kerjanya</a></div>
          </div>
        </section>

        <Pentas id="demo" label="ld-judul" layar={1.35} className="ld-panggung"><DemoDashboard /></Pentas>

        <Pentas label="ld-agen" layar={1.8}>
          <div className="ld-lebar">
            <h2 id="ld-agen">Empat agen dan tugasnya masing-masing</h2>
            <p className="ld-isi mt-4 max-w-[60ch]">Semuanya membaca data kasir yang sama. Kalau ada yang ingin ditanyakan atau diminta, tulis saja ke HQ.</p>
            <ul className="ld-dek" tabIndex={0} aria-label="Empat agen">{AGEN.map((a, i) => (
              <li key={a.agen} style={ke(i)} className="ld-kartu flex flex-col p-[clamp(20px,1.8vw,26px)]"><Karakter agen={a.agen} ukuran={62} /><h3 className="mt-5 text-[23px]">{a.nama}</h3><p className="ld-isi mt-1.5 text-[16px] leading-normal">{a.isi}</p><ul className="mt-5 grid gap-2.5 border-t border-[var(--cb-line)] pt-5 text-[15px] leading-snug">{a.kerja.map((k) => <Centang key={k}>{k}</Centang>)}</ul></li>
            ))}</ul>
          </div>
        </Pentas>

        <Pentas label="ld-beda" layar={2}>
          <div className="ld-lebar grid items-center gap-x-[clamp(32px,4.5vw,72px)] gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <div>
              <h2 id="ld-beda">Yang berubah setelah pakai Kopilot</h2>
              <ul className="mt-[clamp(20px,3.4svh,34px)] grid gap-[clamp(14px,2.2svh,22px)]">{BEDA.map((b) => <li key={b.judul} className="flex gap-4"><b.icon size={22} className="mt-1 flex-none" aria-hidden="true" /><div><h3 className="text-[18.5px]">{b.judul}</h3><p className="ld-isi mt-0.5 text-[15.5px] leading-normal">{b.isi}</p></div></li>)}</ul>
            </div>
            <div className="ld-kartu overflow-hidden">
              <table className="ld-banding w-full text-left">
                <caption className="sr-only">Pekerjaan kedai tanpa dan dengan Kopilot</caption>
                <thead className="cb-muted text-[14px] max-md:sr-only"><tr>{["Pekerjaan", "Tanpa Kopilot", "Dengan Kopilot"].map((t) => <th key={t} scope="col" className="px-5 py-3.5 font-semibold">{t}</th>)}</tr></thead>
                <tbody>{BANDING.map(([a, b, c], i) => <tr key={a} style={ke(i)}><th scope="row">{a}</th><td className="ld-tanpa"><span className="sr-only">Tanpa Kopilot: </span><span>{b}</span></td><td className="ld-dengan"><span className="sr-only">Dengan Kopilot: </span>{c}</td></tr>)}</tbody>
              </table>
            </div>
          </div>
        </Pentas>

        <CaraKerja />

        <section id="fitur" aria-labelledby="ld-fitur" className="ld-fitur">
          <div className="ld-kepala">
            <h2 id="ld-fitur" className="ld-muncul">Yang bisa kamu kerjakan di Kopilot</h2>
            <nav aria-label="Daftar fitur" className="ld-muncul mt-8 flex flex-wrap gap-2">{FITUR.map((f) => <a key={f.id} href={`#fitur-${f.id}`} className="cb-btn h-11! text-[15px]!"><f.icon size={17} aria-hidden="true" />{f.nama}</a>)}</nav>
          </div>
          <Tumpuk label="Fitur Kopilot">
            {FITUR.map((f, i) => (
              <article key={f.id} id={`fitur-${f.id}`} tabIndex={-1} aria-label={f.nama} className="ld-lembar outline-none">
                <div className="ld-penjelasan">
                  <p className="flex items-center gap-2.5 font-semibold"><f.icon size={20} aria-hidden="true" />{f.nama}<span className="cb-muted ml-auto text-[15px]">{i + 1} dari {FITUR.length}</span></p>
                  <h3>{f.judul}</h3>
                  <p className="ld-isi">{f.isi}</p>
                  <ul>{f.poin.map((p) => <Centang key={p}>{p}</Centang>)}</ul>
                </div>
                <div className="ld-layarnya"><Image src={`/images/kedai/${f.id}.webp`} alt={f.alt} width={f.lebar} height={f.tinggi} sizes="(min-width:1024px) 58vw, 92vw" /></div>
              </article>
            ))}
          </Tumpuk>
        </section>

        <Geser id="di-hp" label="ld-hp">
          <li className="ld-hp-judul"><h2 id="ld-hp">Bisa dikerjakan dari HP</h2><p className="ld-isi mt-4">Buka dari browser, tanpa memasang aplikasi. Tampilannya disusun ulang untuk layar kecil, dan fitur utamanya tetap sama.</p></li>
          {HP.map((h) => <li key={h.gambar} className="ld-hp-isi"><div className="ld-hp"><Image src={`/images/kedai/${h.gambar}.webp`} alt={h.alt} width={720} height={1558} sizes="320px" /></div><div className="ld-hp-teks"><h3>{h.judul}</h3><p className="ld-isi">{h.isi}</p></div></li>)}
        </Geser>

        <Peran />
        <Kendali />

        <section aria-labelledby="ld-detail" className="ld-layar">
          <div className="ld-lebar">
            <h2 id="ld-detail" className="ld-muncul">Yang juga ada di Kopilot</h2>
            <ul className="ld-ubin" tabIndex={0} aria-label="Kemudahan lain">{DETAIL.map((d) => <li key={d.judul} className="ld-kartu ld-muncul"><d.icon size={25} aria-hidden="true" /><div><h3 className="text-[19px]">{d.judul}</h3><p className="ld-isi mt-1 text-[15.5px] leading-normal">{d.isi}</p></div></li>)}</ul>
          </div>
        </section>

        <Pentas label="ld-mulai" layar={1.9} className="bg-[#e6e5e1]">
          <div className="ld-lebar">
            <div className="flex flex-wrap items-end justify-between gap-6"><h2 id="ld-mulai">Mulai dalam lima langkah</h2><Link href={DAFTAR} className="cb-btn cb-btn-ink ld-btn max-sm:w-full"><UserPlus size={17} aria-hidden="true" />Buat akun</Link></div>
            <ol className="ld-langkah" tabIndex={0} aria-label="Lima langkah">{MULAI.map((m, i) => <li key={m.judul} style={ke(i)}><span className="ld-nomor"><m.icon size={24} aria-hidden="true" /></span><h3>{i + 1}. {m.judul}</h3><p className="ld-isi">{m.isi}</p></li>)}</ol>
          </div>
        </Pentas>

        <section id="tanya-jawab" aria-labelledby="ld-tanya" className="ld-layar">
          <div className="ld-lebar grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
            <h2 id="ld-tanya" className="ld-muncul">Tanya jawab</h2>
            <div className="border-b border-[var(--cb-line-2)]">{TANYA.map(([t, j]) => <details key={t} name="tanya-jawab" className="ld-tanya border-t border-[var(--cb-line-2)]"><summary>{t}<Plus size={21} className="ld-tambah flex-none" aria-hidden="true" /><Minus size={21} className="ld-kurang flex-none" aria-hidden="true" /></summary><p className="ld-isi max-w-[64ch] pb-6">{j}</p></details>)}</div>
          </div>
        </section>

        <Penutup />
      </main>

      <footer className="bg-[#1a1310] text-[var(--cream)]">
        <div className="ld-lebar grid grid-cols-2 gap-10 py-14 lg:grid-cols-[minmax(0,5fr)_repeat(3,minmax(0,2fr))]">
          <div className="max-lg:col-span-2"><LogoKopilot className="h-9 w-auto" /><p className="mt-5 max-w-[34ch] text-[15.5px] opacity-75">Asisten AI untuk pemilik kedai kopi. Dibuat untuk Tech League 2026.</p></div>
          {([["Fitur", FITUR.slice(0, 4).map((f) => [f.nama, `#fitur-${f.id}`])], ["Fitur lainnya", FITUR.slice(4).map((f) => [f.nama, `#fitur-${f.id}`])], ["Kopilot", [["Cara kerja", "#cara-kerja"], ["Tanya jawab", "#tanya-jawab"], ["Masuk", MASUK], ["Buat akun", DAFTAR]]]] as [string, [string, string][]][]).map(([j, t]) => <nav key={j} aria-label={j}><h3 className="text-[15px]">{j}</h3><ul className="mt-2">{t.map(([n, h]) => <li key={h}><a href={h} className="flex min-h-10 items-center text-[15.5px] opacity-75 transition-opacity hover:opacity-100">{n}</a></li>)}</ul></nav>)}
        </div>
      </footer>
      <GulirHalus />
    </div>
  );
}
