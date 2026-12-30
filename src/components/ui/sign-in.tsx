"use client";

import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import Image from "next/image";
import { Eye, EyeOff } from "lucide-react";

const CSS = `
@keyframes si-naik{from{opacity:0;filter:blur(8px);transform:translateY(18px)}}
@keyframes si-geser{from{opacity:0;filter:blur(8px);transform:translateX(36px)}}
@keyframes si-kartu{from{opacity:0;filter:blur(8px);transform:translateY(18px) scale(.96)}}
.si-naik>*{animation:si-naik .6s cubic-bezier(.16,1,.3,1) backwards}
.si-naik>*:nth-child(2){animation-delay:.07s}.si-naik>*:nth-child(3){animation-delay:.14s}.si-naik>*:nth-child(4){animation-delay:.21s}.si-naik>*:nth-child(5){animation-delay:.28s}.si-naik>*:nth-child(6){animation-delay:.35s}
.si-geser{animation:si-geser .8s .1s cubic-bezier(.16,1,.3,1) backwards}
.si-kartu>*{animation:si-kartu .6s .45s cubic-bezier(.16,1,.3,1) backwards}
.si-kartu>*:nth-child(2){animation-delay:.55s}.si-kartu>*:nth-child(3){animation-delay:.65s}.si-kartu>*:nth-child(4){animation-delay:.75s}
.si-kolom{border-radius:16px;background:var(--cb-well);box-shadow:inset 0 0 0 1px var(--cb-line);transition:background-color .2s,box-shadow .2s}
.si-kolom:focus-within{background:var(--cb-float);box-shadow:inset 0 0 0 2px var(--cb-text)}
.cb .si-kolom input{width:100%;height:52px;padding:0 16px;border:0;background:transparent;color:var(--cb-text);font-size:16px;outline:none}
.si-kolom input::placeholder{color:var(--cb-faint)}
@media(prefers-reduced-motion:reduce){.si-naik>*,.si-geser,.si-kartu>*{animation:none}}
`;

export function SignInField({ label, extra, ...input }: { label: string; extra?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId(), [lihat, setLihat] = useState(false), sandi = input.type === "password";
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-3"><label htmlFor={id} className="text-[13.5px] font-medium">{label}</label>{extra}</div>
      <div className="si-kolom flex items-center">
        <input id={id} {...input} type={sandi && lihat ? "text" : input.type} />
        {sandi ? <button type="button" className="cb-muted mr-1 grid h-11 w-11 flex-none place-items-center rounded-full" aria-label={lihat ? "Sembunyikan password" : "Tampilkan password"} aria-pressed={lihat} onClick={() => setLihat((x) => !x)}>{lihat ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}</button> : null}
      </div>
    </div>
  );
}

export const SignInDivider = ({ children }: { children: ReactNode }) => <div className="cb-muted flex items-center gap-4 text-[13px]"><span className="h-px flex-1 bg-[var(--cb-line-2)]" />{children}<span className="h-px flex-1 bg-[var(--cb-line-2)]" /></div>;

/** Formulir di kiri, foto dengan kartu di kanan. Di layar kecil fotonya hilang supaya formulir langsung terlihat. */
export function SignInPage({ title, brand, heroImageSrc, cards, children }: { title: string; brand: ReactNode; heroImageSrc: string; cards?: ReactNode; children: ReactNode }) {
  return (
    <main className="grid min-h-[100dvh] lg:grid-cols-2">
      <style>{CSS}</style>
      <section className="flex min-w-0 flex-col px-5 py-6 sm:px-10">
        {brand}
        <div className="m-auto w-full max-w-[440px] py-8"><div className="si-naik grid gap-6"><h1 className="text-[clamp(32px,4vw,44px)] font-semibold leading-[1.05] tracking-[-0.035em]">{title}</h1>{children}</div></div>
      </section>
      <section className="relative p-4 max-lg:hidden">
        <div className="si-geser sticky top-4 h-[calc(100dvh-32px)] min-h-[560px] overflow-hidden rounded-[28px]">
          <Image src={heroImageSrc} alt="" fill priority sizes="50vw" className="object-cover" />
          {cards ? <div className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/55 to-transparent p-6 pt-28"><div className="si-kartu grid grid-cols-2 gap-3">{cards}</div></div> : null}
        </div>
      </section>
    </main>
  );
}
