import Link from "next/link";
import { LogIn, UserPlus } from "lucide-react";
import { KubahPartikel } from "./KubahPartikel";
import { DAFTAR, MASUK } from "./tautan";

export function Penutup() {
  return (
    <section aria-labelledby="ld-penutup" className="relative isolate flex min-h-[100svh] flex-col items-center overflow-hidden bg-[var(--espresso)] px-5 pb-[clamp(220px,40svh,460px)] pt-[clamp(110px,15svh,170px)] text-center text-[var(--cream)]">
      <KubahPartikel className="absolute inset-0 -z-10" />
      <h2 id="ld-penutup" className="max-w-[17ch] text-[clamp(36px,5.6vw,72px)]!">Mulai dari satu penjualan</h2>
      <p className="mt-6 max-w-[46ch] text-balance text-[clamp(17px,1.5vw,20px)] opacity-80">Buat akun, isi bahan dan menu, lalu catat penjualan pertamamu di kasir.</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3"><Link href={DAFTAR} className="cb-btn ld-btn bg-[var(--cream)]! text-[var(--espresso)]! shadow-none!"><UserPlus size={17} aria-hidden="true" />Buat akun</Link><Link href={MASUK} className="cb-btn ld-btn bg-transparent! shadow-[inset_0_0_0_1px_rgba(247,242,232,.4)]! hover:bg-[rgba(247,242,232,.12)]!"><LogIn size={17} aria-hidden="true" />Masuk</Link></div>
    </section>
  );
}
