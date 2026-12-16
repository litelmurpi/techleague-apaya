import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, ShieldCheck, AlertTriangle } from "lucide-react";
import { ClosedLoopSimulator } from "@/components/landing/ClosedLoopSimulator";
import {
  PRESETS,
  calcEvaluation,
  calcGrossMarginPct,
  formatPctId,
  formatRupiah,
} from "@/components/landing/fixtures";

function CairnMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" fill="currentColor">
      <ellipse cx="16" cy="25.6" rx="11.6" ry="4.4" />
      <ellipse cx="15" cy="16.7" rx="8" ry="3.5" />
      <ellipse cx="16.7" cy="9.5" rx="5.1" ry="2.6" />
      <ellipse cx="15.7" cy="4.3" rx="2.7" ry="1.6" />
    </svg>
  );
}

export const metadata: Metadata = {
  title: "Preview Publik | AI Headquarters",
  description:
    "Preview publik tanpa login dan 0 biaya LLM untuk meninjau studi kasus Kedai Kopi Senja dan Toko Ritel Karya Lokal.",
};

export default function PublicPreviewPage() {
  const kopi = PRESETS["kopi-senja"];
  const ritel = PRESETS["karya-lokal"];
  const kopiEval = calcEvaluation(kopi.targetQty, kopi.defaultActualUnits, kopi.validPriceIdr, kopi.hppIdr);
  const ritelMargin = calcGrossMarginPct(ritel.validPriceIdr, ritel.hppIdr);

  return (
    <div className="min-h-screen bg-[var(--hq-bg)] text-[var(--hq-ink)]">
      <header className="sticky top-0 z-40 border-b border-[var(--hq-line)] bg-[var(--hq-bg)]/90 backdrop-blur-md">
        <div className="mx-auto flex h-[64px] max-w-[1280px] items-center justify-between gap-4 px-5 sm:px-8">
          <div className="flex items-center gap-4">
            <Link
              href="/"
              className="inline-flex h-9 items-center gap-2 rounded-full border border-[var(--hq-line)] bg-[var(--hq-surface)] px-3.5 text-[13px] font-medium text-[var(--hq-ink)] hover:bg-[var(--hq-soft)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Beranda</span>
            </Link>
            <span className="inline-flex items-center gap-2 text-[15px] font-semibold">
              <CairnMark size={18} />
              <span>Preview Publik</span>
            </span>
          </div>

          <span className="rounded-full bg-[var(--hq-soft)] px-3 py-1 font-mono text-[11px] font-medium text-[var(--hq-mute)]">
            Mode Baca · 0 Biaya LLM
          </span>
        </div>
      </header>

      <main className="pb-16">
        {/* Compact Read-Only Summary */}
        <section className="mx-auto max-w-[1280px] px-5 pt-10 sm:px-8">
          <div className="max-w-[68ch]">
            <h1 className="hq-serif text-[clamp(2.1rem,4vw,3.3rem)] leading-[1.06]">
              Ringkasan studi kasus lintas UMKM tanpa login.
            </h1>
            <p className="mt-3 text-[15px] leading-[1.7] text-[var(--hq-mute)]">
              Halaman ini menyajikan alur deterministik P0 dengan data contoh sintetis untuk
              pengunjung QR dan juri Tech League 2026 tanpa memanggil API LLM.
            </p>
          </div>

          <div className="mt-8 grid gap-5 md:grid-cols-2">
            {/* Preset A Summary */}
            <article className="rounded-[18px] border border-[var(--hq-line)] bg-[var(--hq-surface)] p-6">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[18px] font-semibold text-[var(--hq-ink)]">
                  {kopi.businessName}
                </h2>
                <span className="rounded-full bg-[var(--hq-soft)] px-2.5 py-0.5 font-mono text-[11px] font-semibold">
                  {kopi.businessTypeLabel}
                </span>
              </div>
              <p className="mt-2 text-[13.5px] text-[var(--hq-mute)]">
                {kopi.offerName} · Target {kopi.targetQty} paket · HPP {formatRupiah(kopi.hppIdr)}
              </p>

              <ul className="mt-4 space-y-2 text-[13px] text-[var(--hq-ink)]">
                <li className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hq-accent)]" aria-hidden="true" />
                  <span>
                    Harga uji {formatRupiah(kopi.failingPriceIdr)} ditolak (30,56%), dikoreksi ke{" "}
                    {formatRupiah(kopi.validPriceIdr)} (43,18%).
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hq-agent)]" aria-hidden="true" />
                  <span>
                    Stok Susu Oat kurang 10 L → draf PO FreshDairy {formatRupiah(240000)} (alternatif
                    KopiSupply {formatRupiah(260000)}).
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hq-agent)]" aria-hidden="true" />
                  <span>
                    Evaluasi {kopi.defaultActualUnits} paket terjual: omzet{" "}
                    {formatRupiah(kopiEval.actualRevenueIdr)}, laba kotor{" "}
                    {formatRupiah(kopiEval.actualGrossProfitIdr)}.
                  </span>
                </li>
              </ul>
            </article>

            {/* Preset B Summary */}
            <article className="rounded-[18px] border border-[var(--hq-line)] bg-[var(--hq-surface)] p-6">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[18px] font-semibold text-[var(--hq-ink)]">
                  {ritel.businessName}
                </h2>
                <span className="rounded-full bg-[var(--hq-soft)] px-2.5 py-0.5 font-mono text-[11px] font-semibold">
                  {ritel.businessTypeLabel}
                </span>
              </div>
              <p className="mt-2 text-[13.5px] text-[var(--hq-mute)]">
                {ritel.offerName} · Target {ritel.targetQty} paket · HPP {formatRupiah(ritel.hppIdr)}
              </p>

              <ul className="mt-4 space-y-2 text-[13px] text-[var(--hq-ink)]">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hq-agent)]" aria-hidden="true" />
                  <span>
                    Harga jual {formatRupiah(ritel.validPriceIdr)} lolos guardrail dengan margin{" "}
                    {formatPctId(ritelMargin)} (batas bawah {formatRupiah(94616)}).
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hq-agent)]" aria-hidden="true" />
                  <span>
                    Kekurangan 8 pcs Kaos Polos → PO 2 pack (10 pcs, excess 2 pcs) Konveksi Nusantara{" "}
                    {formatRupiah(440000)}.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hq-agent)]" aria-hidden="true" />
                  <span>
                    Berjalan di skema dan mesin kalkulasi yang sama tanpa perubahan kode.
                  </span>
                </li>
              </ul>
            </article>
          </div>
        </section>

        {/* Reuse Interactive 6-Stage Simulator */}
        <ClosedLoopSimulator />
      </main>
    </div>
  );
}
