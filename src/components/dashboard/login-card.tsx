"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ArrowLeft, Coffee, KeyRound, LogIn, Mail, ShieldCheck, UserRound, type LucideIcon } from "lucide-react";
import { ApiFailure, api } from "@/lib/api";
import type { Role } from "@/lib/workspace-model";
import { pintu } from "@/components/dashboard-v2/pintu";
import { Btn, Field, inputCls } from "./ui";
import { ThemeToggle, useThemeScope } from "./theme-toggle";

const QUICK: { label: string; detail: string; preset: string; role: Role; icon: LucideIcon; tag: string }[] = [
  { label: "Masuk sebagai Pemilik", detail: "Kedai Kopi Senja · F&B", preset: "kedai-kopi-senja", role: "OWNER", icon: ShieldCheck, tag: "OWNER" },
  { label: "Masuk sebagai Staf", detail: "Kedai Kopi Senja · uji AT-09", preset: "kedai-kopi-senja", role: "STAFF", icon: UserRound, tag: "STAFF" },
  { label: "Coba kedai kedua", detail: "Kedai Kopi Pagi · F&B", preset: "kedai-kopi-pagi", role: "OWNER", icon: Coffee, tag: "OWNER" },
];

export function LoginCard() {
  useThemeScope();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function enter({ preset, role }: Pick<(typeof QUICK)[number], "preset" | "role">) {
    setBusy(true);
    setError(null);
    try {
      // A session from an earlier visit moves to the choice made here; without one a new demo starts, as OWNER.
      await api("/api/demo/preset", { body: { presetKey: preset } }).catch((e) => {
        if (e instanceof ApiFailure && e.status === 401) return api("/api/demo", { body: { presetKey: preset } });
        throw e;
      });
      await api("/api/demo/role", { body: { role } });
    } catch (e) {
      setBusy(false);
      return setError(e instanceof Error ? e.message : "Sesi gagal dibuka.");
    }
    // Read the new session first, so the dashboard never shows what it held for the previous one.
    await pintu.muatUlang();
    router.push("/dashboard");
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email") ?? "").trim();
    if (!/^\S+@\S+\.\S+$/.test(email)) return setError("Masukkan alamat email yang valid.");
    if (String(f.get("password") ?? "").length < 6) return setError("Kata sandi minimal 6 karakter.");
    setError(null);
    void enter(QUICK[0]);
  }

  return (
    <div className="d-app flex min-h-dvh flex-col bg-[var(--d-canvas)] text-[var(--d-ink)]">
      <header className="flex h-14 items-center justify-between px-4 sm:px-6">
        <Link href="/" className="inline-flex h-9 items-center gap-2 rounded-lg px-2 text-[14px] font-medium hover:bg-[var(--d-soft)]">
          <ArrowLeft className="size-4" aria-hidden="true" />
          Beranda
        </Link>
        <span className="flex items-center gap-3">
          <ThemeToggle className="h-9 rounded-lg px-2 text-[13px] font-medium text-[var(--d-mute)] hover:bg-[var(--d-soft)] hover:text-[var(--d-ink)]" showLabel />
        </span>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 pb-10">
        <div className="d-step-in grid w-full max-w-[920px] overflow-hidden rounded-[20px] border border-[var(--d-line)] bg-[var(--d-surface)] shadow-[0_20px_60px_rgba(17,18,17,0.08)] md:grid-cols-[1fr_1fr]">
          <section className="flex flex-col gap-5 p-6 sm:p-8">
            <div className="flex items-center gap-2.5">
              <span className="grid size-9 place-items-center rounded-[10px] bg-[var(--d-ink)] text-[var(--d-on-ink)]" aria-hidden="true">
                <svg viewBox="0 0 20 20" className="size-[18px]" fill="currentColor">
                  <rect x="2" y="2" width="7" height="7" rx="1.5" />
                  <rect x="11" y="2" width="7" height="7" rx="3.5" />
                  <rect x="2" y="11" width="7" height="7" rx="1.5" />
                  <rect x="11" y="11" width="7" height="7" rx="1.5" opacity="0.45" />
                </svg>
              </span>
              <span className="text-[16px] font-semibold">AI Headquarters</span>
            </div>
            <div>
              <h1 className="text-[26px] font-semibold tracking-[-0.02em]">Masuk ke workspace</h1>
              <p className="mt-1 text-[14.5px] text-[var(--d-mute)]">Kelola promo, draf PO dan evaluasi usahamu.</p>
            </div>
            <form onSubmit={submit} className="flex flex-col gap-3.5" noValidate>
              <Field label="Email">
                <span className="relative">
                  <Mail className="pointer-events-none absolute left-3 top-3 size-4 text-[var(--d-mute)]" aria-hidden="true" />
                  <input name="email" type="email" autoComplete="email" required className={`${inputCls} pl-9`} placeholder="pemilik@usaha.id" />
                </span>
              </Field>
              <Field label="Kata sandi">
                <span className="relative">
                  <KeyRound className="pointer-events-none absolute left-3 top-3 size-4 text-[var(--d-mute)]" aria-hidden="true" />
                  <input name="password" type="password" autoComplete="current-password" required minLength={6} className={`${inputCls} pl-9`} />
                </span>
              </Field>
              {error ? (
                <p role="alert" className="text-[13.5px] text-[var(--d-danger)]">
                  {error}
                </p>
              ) : null}
              <Btn type="submit" variant="primary" disabled={busy} icon={LogIn} className="mt-1 w-full">
                Masuk
              </Btn>
            </form>
            <p className="rounded-[10px] bg-[var(--d-soft)] px-3 py-2 text-[12.5px] text-[var(--d-mute)]">
              Akun sungguhan belum tersedia. Email dan kata sandi tidak dikirim ke mana pun; tombol Masuk membuka sesi demo.
            </p>
          </section>

          <section className="flex flex-col gap-3 border-t border-[var(--d-line)] bg-[var(--d-rail)] p-6 text-white sm:p-8 md:border-l md:border-t-0">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold">
              <Coffee className="size-4 text-[var(--d-rail-mute)]" aria-hidden="true" />
              Masuk cepat sesi demo
            </h2>
            <ul className="flex flex-col gap-2">
              {QUICK.map((q) => (
                <li key={q.label}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void enter(q)}
                    className="flex w-full items-center gap-3 rounded-[12px] border border-[#26292a] bg-[var(--d-rail-2)] p-3 text-left transition-colors hover:border-[#3a3e40] hover:bg-[#1d2021]"
                  >
                    <span className="grid size-9 shrink-0 place-items-center rounded-[9px] bg-[#262829]">
                      <q.icon className="size-4" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14.5px] font-medium">{q.label}</span>
                      <span className="block truncate text-[12.5px] text-[var(--d-rail-mute)]">{q.detail}</span>
                    </span>
                    <span className="rounded-md bg-[#2b2e2f] px-1.5 py-0.5 font-mono text-[11px] text-[#cfd1cd]">{q.tag}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="mt-auto pt-2 text-[12.5px] text-[var(--d-rail-mute)]">Data contoh sintetis. Reset kapan saja dari Pengaturan.</p>
          </section>
        </div>
      </main>
    </div>
  );
}
