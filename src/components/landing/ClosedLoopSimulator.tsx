"use client";

import * as React from "react";
import {
  Coffee,
  ShoppingBag,
  Target,
  Calculator,
  Package,
  Image as ImageIcon,
  ShieldCheck,
  TrendingUp,
  AlertTriangle,
  CheckCircle2,
  RotateCcw,
  Copy,
  Check,
  Ban,
} from "lucide-react";
import {
  PRESETS,
  type BusinessPresetKey,
  calcEvaluation,
  calcGrossMarginPct,
  calcMinMathPrice,
  formatPctId,
  formatRupiah,
} from "./fixtures";

type StageId = 0 | 1 | 2 | 3 | 4 | 5;
type DraftStatus = "PENDING" | "BLOCKED" | "EXECUTED" | "REJECTED" | "SUPERSEDED";

const STAGES = [
  { id: 0 as StageId, title: "Tujuan & Konteks Outlet", icon: Target, role: "HQ Orchestrator" },
  { id: 1 as StageId, title: "Validasi HPP & Margin", icon: Calculator, role: "Finance" },
  { id: 2 as StageId, title: "Cek Stok & Multi-Supplier PO", icon: Package, role: "Ops" },
  { id: 3 as StageId, title: "Poster Anti-Typo & Copy", icon: ImageIcon, role: "Creative" },
  { id: 4 as StageId, title: "Gerbang Persetujuan (HITL)", icon: ShieldCheck, role: "Pemilik" },
  { id: 5 as StageId, title: "Evaluasi Pasca-Promo", icon: TrendingUp, role: "Closed-Loop" },
] as const;

export function ClosedLoopSimulator() {
  const [presetKey, setPresetKey] = React.useState<BusinessPresetKey>("kopi-senja");
  const preset = PRESETS[presetKey];

  const [activeStage, setActiveStage] = React.useState<StageId>(1);
  const [selectedPrice, setSelectedPrice] = React.useState<number>(preset.failingPriceIdr);
  const [selectedSupplierId, setSelectedSupplierId] = React.useState<string>(preset.suppliers[0].id);
  const [tightLimit, setTightLimit] = React.useState<boolean>(false);
  const [posterPriceOverride, setPosterPriceOverride] = React.useState<number | null>(null);
  const [draftStatus, setDraftStatus] = React.useState<DraftStatus>("PENDING");
  const [auditEntries, setAuditEntries] = React.useState<string[]>([]);
  const [actualUnits, setActualUnits] = React.useState<number>(preset.defaultActualUnits);
  const [copiedKey, setCopiedKey] = React.useState<"wa" | "ig" | null>(null);

  const handleSelectPreset = (key: BusinessPresetKey) => {
    const next = PRESETS[key];
    setPresetKey(key);
    setSelectedPrice(next.validPriceIdr);
    setSelectedSupplierId(next.suppliers[0].id);
    setTightLimit(false);
    setPosterPriceOverride(null);
    setDraftStatus("PENDING");
    setAuditEntries([]);
    setActualUnits(next.defaultActualUnits);
  };

  const resetAll = () => {
    setSelectedPrice(preset.failingPriceIdr);
    setSelectedSupplierId(preset.suppliers[0].id);
    setTightLimit(false);
    setPosterPriceOverride(null);
    setDraftStatus("PENDING");
    setAuditEntries([]);
    setActualUnits(preset.defaultActualUnits);
    setActiveStage(1);
  };

  const activeMarginPct = calcGrossMarginPct(selectedPrice, preset.hppIdr);
  const minMathPrice = calcMinMathPrice(preset.hppIdr, preset.marginThresholdPct);
  const marginPasses = activeMarginPct >= preset.marginThresholdPct;

  const activeSupplier =
    preset.suppliers.find((s) => s.id === selectedSupplierId) ?? preset.suppliers[0];
  const activeSpendingLimit = tightLimit
    ? preset.spendingLimitBlocked
    : preset.spendingLimitDefault;
  const exceedsSpendingLimit = activeSupplier.totalCostIdr > activeSpendingLimit;

  const effectiveDraftStatus: DraftStatus = exceedsSpendingLimit ? "BLOCKED" : draftStatus;

  const approvedPosterPrice = posterPriceOverride ?? (marginPasses ? selectedPrice : preset.validPriceIdr);
  const evalResult = calcEvaluation(
    preset.targetQty,
    actualUnits,
    marginPasses ? selectedPrice : preset.validPriceIdr,
    preset.hppIdr
  );

  const handleApprovePo = () => {
    if (exceedsSpendingLimit) return;
    setDraftStatus("EXECUTED");
    setAuditEntries((prev) => [
      `PO disetujui pemilik: ${activeSupplier.name} (${formatRupiah(activeSupplier.totalCostIdr)}) -> PO-20261213-0001`,
      ...prev,
    ]);
  };

  const handleReviseSupplier = () => {
    const alt = preset.suppliers.find((s) => s.id !== activeSupplier.id);
    if (alt) {
      setSelectedSupplierId(alt.id);
      setDraftStatus("PENDING");
      setAuditEntries((prev) => [
        `Draf ${activeSupplier.name} ditandai SUPERSEDED; versi baru ke ${alt.name} (${formatRupiah(alt.totalCostIdr)}) status PENDING.`,
        ...prev,
      ]);
    } else {
      setDraftStatus("SUPERSEDED");
      setAuditEntries((prev) => [
        `Draf ${activeSupplier.name} ditandai SUPERSEDED untuk perhitungan ulang versi baru.`,
        ...prev,
      ]);
    }
  };

  const handleRejectPo = () => {
    setDraftStatus("REJECTED");
    setAuditEntries((prev) => [
      `Draf ${activeSupplier.name} ditolak pemilik (REJECTED). Tidak ada PO diterbitkan.`,
      ...prev,
    ]);
  };

  const handleCopy = async (kind: "wa" | "ig", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(kind);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setCopiedKey(null);
    }
  };

  return (
    <section
      id="simulasi"
      className="mx-auto max-w-[1280px] scroll-mt-20 px-5 py-16 sm:px-8 sm:py-24"
    >
      <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-[62ch]">
          <h2 className="hq-serif text-[clamp(2rem,4vw,3.35rem)] leading-[1.06] text-[var(--hq-ink)]">
            Simulasi siklus tertutup 6 tahap pada dua jenis UMKM.
          </h2>
          <p className="mt-3 text-[15.5px] leading-[1.7] text-[var(--hq-mute)]">
            Uji langsung bagaimana mesin yang sama menangani resep F&amp;B dan bundling SKU ritel,
            dari koreksi margin gagal sampai evaluasi penjualan.
          </p>
        </div>

        {/* Preset Switcher + Data contoh + Reset */}
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex h-10 items-center gap-2 rounded-full border border-[var(--hq-line)] bg-[var(--hq-surface)] px-3.5 font-mono text-[11px] font-medium text-[var(--hq-mute)]">
            <span className="h-2 w-2 rounded-full bg-[var(--hq-accent)]" aria-hidden="true" />
            <span>Data contoh sintetis</span>
          </span>
          <div
            role="tablist"
            aria-label="Pilih preset UMKM"
            className="inline-flex rounded-full border border-[var(--hq-line)] bg-[var(--hq-surface)] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={presetKey === "kopi-senja"}
              onClick={() => handleSelectPreset("kopi-senja")}
              className={[
                "inline-flex h-10 items-center gap-2 rounded-full px-4 text-[13px] font-semibold transition-colors",
                presetKey === "kopi-senja"
                  ? "bg-[var(--hq-ink)] text-[var(--hq-bg)]"
                  : "text-[var(--hq-mute)] hover:text-[var(--hq-ink)]",
              ].join(" ")}
            >
              <Coffee className="h-4 w-4" aria-hidden="true" />
              <span>Kedai Kopi Senja</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={presetKey === "karya-lokal"}
              onClick={() => handleSelectPreset("karya-lokal")}
              className={[
                "inline-flex h-10 items-center gap-2 rounded-full px-4 text-[13px] font-semibold transition-colors",
                presetKey === "karya-lokal"
                  ? "bg-[var(--hq-ink)] text-[var(--hq-bg)]"
                  : "text-[var(--hq-mute)] hover:text-[var(--hq-ink)]",
              ].join(" ")}
            >
              <ShoppingBag className="h-4 w-4" aria-hidden="true" />
              <span>Toko Ritel Karya Lokal</span>
            </button>
          </div>

          <button
            type="button"
            onClick={resetAll}
            className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[var(--hq-line)] bg-[var(--hq-surface)] px-3.5 text-[12.5px] font-medium text-[var(--hq-mute)] transition-colors hover:bg-[var(--hq-soft)] hover:text-[var(--hq-ink)]"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* Main Two-Column Cairn-Inspired Canvas */}
      <div className="mt-10 grid items-start gap-6 lg:grid-cols-[minmax(0,4.5fr)_minmax(0,7.5fr)] lg:gap-10">
        {/* Left: 6-Stage Selector List */}
        <div
          role="tablist"
          aria-orientation="vertical"
          aria-label="Tahap siklus AI Headquarters"
          className="divide-y divide-[var(--hq-line)] border-y border-[var(--hq-line)]"
        >
          {STAGES.map((stage, idx) => {
            const Icon = stage.icon;
            const isActive = activeStage === stage.id;
            return (
              <button
                key={stage.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveStage(stage.id)}
                className={[
                  "group relative flex w-full items-center justify-between gap-3 py-4 text-left transition-colors",
                  isActive ? "text-[var(--hq-ink)]" : "text-[var(--hq-mute)] hover:text-[var(--hq-ink)]",
                ].join(" ")}
              >
                <span
                  aria-hidden="true"
                  className={[
                    "absolute top-0 left-0 h-[2px] bg-[var(--hq-accent)] transition-all duration-300",
                    isActive ? "w-full opacity-100" : "w-0 opacity-0",
                  ].join(" ")}
                />
                <span className="flex items-center gap-3">
                  <span
                    className={[
                      "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] transition-colors",
                      isActive
                        ? "bg-[var(--hq-ink)] text-[var(--hq-bg)]"
                        : "bg-[var(--hq-soft)] text-[var(--hq-mute)] group-hover:text-[var(--hq-ink)]",
                    ].join(" ")}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <span>
                    <span className="block text-[14.5px] font-semibold">
                      {idx + 1}. {stage.title}
                    </span>
                    <span className="block font-mono text-[11px] text-[var(--hq-faint)]">
                      {stage.role}
                    </span>
                  </span>
                </span>
                <span
                  className={[
                    "font-mono text-[11px] font-medium",
                    isActive ? "text-[var(--hq-accent)]" : "text-[var(--hq-faint)]",
                  ].join(" ")}
                >
                  {isActive ? "Aktif" : "Pilih"}
                </span>
              </button>
            );
          })}
        </div>

        {/* Right: Framed Architectural Window & Interactive Stage Panel */}
        <div className="relative rounded-[20px] border border-[var(--hq-line)] bg-[#0c0d0d] p-4 shadow-[0_28px_60px_-28px_rgba(12,13,13,0.35)] sm:p-6">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-[20px] bg-[radial-gradient(circle_at_90%_10%,rgba(42,110,224,0.16),transparent_44%),radial-gradient(circle_at_10%_95%,rgba(228,87,46,0.12),transparent_50%)]"
          />

          <div
            key={`${presetKey}-${activeStage}`}
            role="tabpanel"
            className="hq-enter relative rounded-[16px] bg-[var(--hq-surface)] p-5 text-[var(--hq-ink)] shadow-[0_20px_50px_-20px_rgba(0,0,0,0.5)] sm:p-6"
          >
            {/* Card Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hq-line)] pb-4">
              <div>
                <p className="font-mono text-[11px] font-medium text-[var(--hq-faint)] uppercase">
                  {preset.businessName} · {preset.businessTypeLabel}
                </p>
                <h3 className="mt-0.5 text-[18px] font-semibold text-[var(--hq-ink)]">
                  {STAGES[activeStage].title}
                </h3>
              </div>
              <span className="rounded-full bg-[var(--hq-soft)] px-3 py-1 font-mono text-[11px] font-semibold text-[var(--hq-ink)]">
                {preset.offerName} · {preset.targetQty} paket
              </span>
            </div>

            {/* Stage 1: Tujuan & Konteks */}
            {activeStage === 0 ? (
              <div className="mt-5 space-y-4">
                <div className="rounded-[12px] bg-[#0c0d0d] p-4 text-[13.5px] leading-relaxed text-[#f2f2ef]">
                  <span className="mb-1 block font-mono text-[11px] text-white/55">
                    Perintah pemilik ke HQ Orchestrator
                  </span>
                  &ldquo;{preset.promptExample}&rdquo;
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-[12px] bg-[var(--hq-bg)] p-3.5">
                    <span className="block text-[11.5px] text-[var(--hq-faint)]">Kebijakan Margin</span>
                    <strong className="hq-tabular mt-1 block font-mono text-[16px]">
                      Min. {preset.marginThresholdPct}%
                    </strong>
                  </div>
                  <div className="rounded-[12px] bg-[var(--hq-bg)] p-3.5">
                    <span className="block text-[11.5px] text-[var(--hq-faint)]">Batas Belanja PO</span>
                    <strong className="hq-tabular mt-1 block font-mono text-[16px]">
                      {formatRupiah(preset.spendingLimitDefault)}
                    </strong>
                  </div>
                  <div className="rounded-[12px] bg-[var(--hq-bg)] p-3.5">
                    <span className="block text-[11.5px] text-[var(--hq-faint)]">HPP per Paket</span>
                    <strong className="hq-tabular mt-1 block font-mono text-[16px]">
                      {formatRupiah(preset.hppIdr)}
                    </strong>
                  </div>
                </div>

                <div className="rounded-[12px] border border-[var(--hq-line)] p-3.5">
                  <span className="block font-mono text-[11px] font-semibold text-[var(--hq-agent)]">
                    Trace: get_outlet_context()
                  </span>
                  <p className="mt-1 text-[13px] text-[var(--hq-mute)]">
                    Outlet {preset.outletLocation} terverifikasi. Komposisi {preset.offerName} terdiri
                    dari {preset.components.length} komponen dengan satuan dasar tervalidasi.
                  </p>
                </div>
              </div>
            ) : null}

            {/* Stage 2: Validasi HPP & Margin */}
            {activeStage === 1 ? (
              <div className="mt-5 space-y-4">
                <div>
                  <span className="block text-[12.5px] font-semibold text-[var(--hq-ink)]">
                    Pilih skenario harga jual untuk diuji guardrail:
                  </span>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedPrice(preset.failingPriceIdr)}
                      aria-pressed={selectedPrice === preset.failingPriceIdr}
                      className={[
                        "h-10 rounded-full px-3.5 font-mono text-[12.5px] font-medium transition-colors",
                        selectedPrice === preset.failingPriceIdr
                          ? "bg-[var(--hq-accent)] text-white"
                          : "border border-[var(--hq-line)] bg-[var(--hq-bg)] text-[var(--hq-ink)] hover:bg-[var(--hq-soft)]",
                      ].join(" ")}
                    >
                      Uji {formatRupiah(preset.failingPriceIdr)} (Di bawah batas)
                    </button>
                    {preset.practicalOptions.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setSelectedPrice(opt)}
                        aria-pressed={selectedPrice === opt}
                        className={[
                          "h-10 rounded-full px-3.5 font-mono text-[12.5px] font-medium transition-colors",
                          selectedPrice === opt
                            ? "bg-[var(--hq-agent)] text-white"
                            : "border border-[var(--hq-line)] bg-[var(--hq-bg)] text-[var(--hq-ink)] hover:bg-[var(--hq-soft)]",
                        ].join(" ")}
                      >
                        {formatRupiah(opt)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-[12px] bg-[var(--hq-bg)] p-3.5">
                    <span className="block text-[11.5px] text-[var(--hq-faint)]">HPP / Modal Paket</span>
                    <strong className="hq-tabular mt-1 block font-mono text-[17px]">
                      {formatRupiah(preset.hppIdr)}
                    </strong>
                  </div>
                  <div className="rounded-[12px] bg-[var(--hq-bg)] p-3.5">
                    <span className="block text-[11.5px] text-[var(--hq-faint)]">
                      Margin Kotor ({formatRupiah(selectedPrice)})
                    </span>
                    <strong
                      className={[
                        "hq-tabular mt-1 block font-mono text-[17px]",
                        marginPasses ? "text-[var(--hq-agent)]" : "text-[var(--hq-accent)]",
                      ].join(" ")}
                    >
                      {formatPctId(activeMarginPct)}
                    </strong>
                  </div>
                  <div className="rounded-[12px] bg-[var(--hq-bg)] p-3.5">
                    <span className="block text-[11.5px] text-[var(--hq-faint)]">
                      Batas Bawah ({preset.marginThresholdPct}%)
                    </span>
                    <strong className="hq-tabular mt-1 block font-mono text-[17px]">
                      {formatRupiah(minMathPrice)}
                    </strong>
                  </div>
                </div>

                {!marginPasses ? (
                  <div className="flex items-start gap-3 rounded-[12px] bg-[#fff3ef] p-4 text-[13px] text-[#9f2f12]">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hq-accent)]" aria-hidden="true" />
                    <div>
                      <strong className="block font-semibold">
                        Guardrail menghentikan pembuatan PO &amp; poster
                      </strong>
                      <p className="mt-1 leading-relaxed">
                        Margin {formatPctId(activeMarginPct)} lebih rendah dari batas{" "}
                        {preset.marginThresholdPct}%. Klik salah satu opsi praktis (disarankan{" "}
                        <button
                          type="button"
                          onClick={() => setSelectedPrice(preset.validPriceIdr)}
                          className="font-mono font-semibold underline underline-offset-2"
                        >
                          {formatRupiah(preset.validPriceIdr)}
                        </button>
                        ) agar langkah Ops &amp; Creative dapat dilanjutkan.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-3 rounded-[12px] bg-[#eef4fd] p-4 text-[13px] text-[#1e40af]">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hq-agent)]" aria-hidden="true" />
                    <div>
                      <strong className="block font-semibold">
                        Margin lolos guardrail ({formatPctId(activeMarginPct)})
                      </strong>
                      <p className="mt-1 leading-relaxed">
                        Harga {formatRupiah(selectedPrice)} memenuhi ambang {preset.marginThresholdPct}%.
                        Margin kotor dihitung dari biaya bahan/barang dan kemasan (belum termasuk sewa,
                        gaji, listrik, pajak, dan MDR).
                      </p>
                    </div>
                  </div>
                )}
              </div>
            ) : null}

            {/* Stage 3: Cek Stok & Multi-Supplier PO */}
            {activeStage === 2 ? (
              <div className="mt-5 space-y-4">
                <div className="overflow-x-auto rounded-[12px] border border-[var(--hq-line)]">
                  <table className="w-full text-left text-[12.5px]">
                    <thead className="bg-[var(--hq-bg)] text-[11px] font-semibold text-[var(--hq-faint)] uppercase">
                      <tr>
                        <th className="px-3.5 py-2.5">Komponen / SKU</th>
                        <th className="px-3.5 py-2.5">Kebutuhan</th>
                        <th className="px-3.5 py-2.5">Stok</th>
                        <th className="px-3.5 py-2.5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--hq-line)]">
                      {preset.components.map((comp) => (
                        <tr key={comp.name}>
                          <td className="px-3.5 py-2.5 font-medium text-[var(--hq-ink)]">
                            {comp.name}
                            {comp.isPerishable ? (
                              <span className="ml-1.5 rounded bg-[#fef3c7] px-1.5 py-0.5 font-mono text-[10px] text-[#92400e]">
                                Mudah basi
                              </span>
                            ) : null}
                          </td>
                          <td className="px-3.5 py-2.5 text-[var(--hq-mute)]">{comp.usageLabel}</td>
                          <td className="hq-tabular px-3.5 py-2.5 font-mono text-[var(--hq-mute)]">
                            {comp.stockLabel}
                          </td>
                          <td className="px-3.5 py-2.5">
                            <span
                              className={[
                                "inline-flex rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold",
                                comp.isShort
                                  ? "bg-[#fff3ef] text-[var(--hq-accent)]"
                                  : "bg-[#eef4fd] text-[var(--hq-agent)]",
                              ].join(" ")}
                            >
                              {comp.shortageLabel}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Supplier Comparison + Spending Limit Toggle */}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <span className="block text-[12px] font-semibold text-[var(--hq-ink)]">
                      Pilih penawaran supplier ({preset.shortageItemName}):
                    </span>
                    <div className="mt-2 flex flex-col gap-2">
                      {preset.suppliers.map((sup) => (
                        <button
                          key={sup.id}
                          type="button"
                          onClick={() => setSelectedSupplierId(sup.id)}
                          aria-pressed={activeSupplier.id === sup.id}
                          className={[
                            "flex items-center justify-between rounded-[11px] border p-3 text-left text-[12.5px] transition-colors",
                            activeSupplier.id === sup.id
                              ? "border-[var(--hq-ink)] bg-[var(--hq-bg)]"
                              : "border-[var(--hq-line)] bg-[var(--hq-surface)] hover:bg-[var(--hq-bg)]",
                          ].join(" ")}
                        >
                          <div>
                            <strong className="block font-semibold text-[var(--hq-ink)]">
                              {sup.name}{" "}
                              {sup.isDefault ? (
                                <span className="ml-1 font-mono text-[10.5px] font-medium text-[var(--hq-agent)]">
                                  Termurah
                                </span>
                              ) : null}
                            </strong>
                            <span className="text-[11.5px] text-[var(--hq-mute)]">
                              {sup.packsNeeded} × {sup.packLabel} (MOQ {sup.moqPacks}, kirim {sup.leadTimeDays} hari)
                            </span>
                          </div>
                          <strong className="hq-tabular font-mono text-[13px] text-[var(--hq-ink)]">
                            {formatRupiah(sup.totalCostIdr)}
                          </strong>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-col justify-between rounded-[12px] bg-[var(--hq-bg)] p-3.5">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold text-[var(--hq-ink)]">
                          Uji Batas Belanja
                        </span>
                        <button
                          type="button"
                          onClick={() => setTightLimit((v) => !v)}
                          aria-pressed={tightLimit}
                          className="rounded-full border border-[var(--hq-line)] bg-[var(--hq-surface)] px-3 py-1 font-mono text-[11px] font-semibold text-[var(--hq-ink)] hover:bg-[var(--hq-soft)]"
                        >
                          {tightLimit
                            ? `Ketat: ${formatRupiah(preset.spendingLimitBlocked)}`
                            : `Normal: ${formatRupiah(preset.spendingLimitDefault)}`}
                        </button>
                      </div>
                      <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--hq-mute)]">
                        Total draf PO:{" "}
                        <strong className="hq-tabular font-mono text-[var(--hq-ink)]">
                          {formatRupiah(activeSupplier.totalCostIdr)}
                        </strong>{" "}
                        terhadap batas{" "}
                        <strong className="hq-tabular font-mono text-[var(--hq-ink)]">
                          {formatRupiah(activeSpendingLimit)}
                        </strong>
                        .
                      </p>
                      {activeSupplier.excessQtyBase > 0 ? (
                        <p className="mt-1.5 text-[11.5px] text-[#92400e]">
                          Sisa lebih beli (MOQ): {activeSupplier.excessQtyBase} {activeSupplier.unitLabel}.
                        </p>
                      ) : null}
                      {activeSupplier.varianceNote ? (
                        <p className="mt-1.5 text-[11.5px] text-[var(--hq-agent)]">
                          {activeSupplier.varianceNote}
                        </p>
                      ) : null}
                    </div>

                    <div
                      className={[
                        "mt-3 rounded-[9px] px-3 py-2 font-mono text-[11.5px] font-semibold",
                        exceedsSpendingLimit
                          ? "bg-[#fff3ef] text-[var(--hq-accent)]"
                          : "bg-[#eef4fd] text-[var(--hq-agent)]",
                      ].join(" ")}
                    >
                      {exceedsSpendingLimit
                        ? "Status: BLOCKED (Melampaui batas belanja)"
                        : "Status: PENDING (Siap ditinjau di gerbang HITL)"}
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {/* Stage 4: Poster Anti-Typo & Copy WA/IG */}
            {activeStage === 3 ? (
              <div className="mt-5 grid gap-5 sm:grid-cols-[0.95fr_1.05fr]">
                {/* Rendered Deterministic Poster Preview */}
                <div className="flex flex-col justify-between rounded-[14px] bg-[#0c0d0d] p-5 text-[#f7f7f5]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10.5px] tracking-wider text-white/65 uppercase">
                      Poster PNG · next/og
                    </span>
                    <span
                      className={[
                        "rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold",
                        posterPriceOverride
                          ? "bg-[#fef3c7] text-[#92400e]"
                          : "bg-[#2a6ee0] text-white",
                      ].join(" ")}
                    >
                      {posterPriceOverride ? "V2 CURRENT (V1 OUTDATED)" : "V1 CURRENT"}
                    </span>
                  </div>

                  <div className="my-6">
                    <p className="font-mono text-[11px] text-[var(--hq-accent)] uppercase">
                      {preset.businessName}
                    </p>
                    <h4 className="hq-serif mt-1 text-[30px] leading-tight text-white">
                      {preset.offerName}
                    </h4>
                    <p className="mt-2 text-[12.5px] text-white/70">{preset.eventLabel}</p>
                    <div className="mt-4 inline-flex items-baseline gap-2 rounded-[10px] bg-white px-4 py-2 text-[#111211]">
                      <span className="hq-tabular font-mono text-[22px] font-bold">
                        {formatRupiah(approvedPosterPrice)}
                      </span>
                      <span className="text-[11px] text-[#5c5f5b]">/ paket</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between border-t border-white/15 pt-3 text-[11px] text-white/65">
                    <span>0% typo nominal</span>
                    <button
                      type="button"
                      onClick={() =>
                        setPosterPriceOverride((prev) =>
                          prev ? null : preset.revisedPriceIdr
                        )
                      }
                      className="font-mono font-semibold text-white underline underline-offset-2"
                    >
                      {posterPriceOverride
                        ? "Kembalikan harga V1"
                        : `Uji revisi ke ${formatRupiah(preset.revisedPriceIdr)}`}
                    </button>
                  </div>
                </div>

                {/* WA & IG Copy Cards */}
                <div className="flex flex-col gap-3">
                  {(
                    [
                      {
                        key: "wa" as const,
                        label: "Draf Copy WhatsApp",
                        text: preset.copyWa(
                          formatRupiah(approvedPosterPrice),
                          preset.offerName,
                          preset.businessName
                        ),
                      },
                      {
                        key: "ig" as const,
                        label: "Draf Caption Instagram",
                        text: preset.copyIg(
                          formatRupiah(approvedPosterPrice),
                          preset.offerName,
                          preset.businessName
                        ),
                      },
                    ] as const
                  ).map((item) => (
                    <div
                      key={item.key}
                      className="rounded-[12px] border border-[var(--hq-line)] bg-[var(--hq-bg)] p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-semibold text-[var(--hq-ink)]">
                          {item.label}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopy(item.key, item.text)}
                          className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--hq-surface)] px-2.5 text-[11px] font-medium text-[var(--hq-ink)] shadow-xs hover:bg-[var(--hq-soft)]"
                        >
                          {copiedKey === item.key ? (
                            <>
                              <Check className="h-3 w-3 text-[var(--hq-agent)]" aria-hidden="true" />
                              <span>Tersalin</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" aria-hidden="true" />
                              <span>Salin</span>
                            </>
                          )}
                        </button>
                      </div>
                      <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--hq-mute)]">
                        {item.text}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Stage 5: Gerbang Persetujuan (HITL) */}
            {activeStage === 4 ? (
              <div className="mt-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] bg-[var(--hq-bg)] p-4">
                  <div>
                    <span className="block font-mono text-[11px] text-[var(--hq-faint)]">
                      Draf PO Supplier · {activeSupplier.name}
                    </span>
                    <strong className="hq-tabular mt-0.5 block font-mono text-[22px] text-[var(--hq-ink)]">
                      {formatRupiah(activeSupplier.totalCostIdr)}
                    </strong>
                    <span className="text-[12px] text-[var(--hq-mute)]">
                      Kekurangan {preset.shortageQtyLabel} → beli {activeSupplier.packsNeeded}{" "}
                      {activeSupplier.packLabel.toLowerCase()} (MOQ {activeSupplier.moqPacks})
                    </span>
                  </div>

                  <span
                    className={[
                      "rounded-full px-3 py-1 font-mono text-[11.5px] font-semibold",
                      effectiveDraftStatus === "EXECUTED"
                        ? "bg-[#eef4fd] text-[var(--hq-agent)]"
                        : effectiveDraftStatus === "BLOCKED" || effectiveDraftStatus === "REJECTED"
                          ? "bg-[#fff3ef] text-[var(--hq-accent)]"
                          : "bg-[#fef3c7] text-[#92400e]",
                    ].join(" ")}
                  >
                    {effectiveDraftStatus}
                  </span>
                </div>

                {exceedsSpendingLimit ? (
                  <div className="flex items-start gap-2.5 rounded-[12px] bg-[#fff3ef] p-3.5 text-[12.5px] text-[#9f2f12]">
                    <Ban className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hq-accent)]" aria-hidden="true" />
                    <p>
                      Tombol Setujui dinonaktifkan karena total PO melebihi batas belanja{" "}
                      {formatRupiah(activeSpendingLimit)}. Ubah batas di Tahap 3 atau pilih
                      supplier lebih hemat.
                    </p>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={exceedsSpendingLimit || effectiveDraftStatus === "EXECUTED"}
                    onClick={handleApprovePo}
                    className="inline-flex h-11 items-center gap-2 rounded-full bg-[var(--hq-agent)] px-5 text-[13px] font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>Setujui Draf PO</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleReviseSupplier}
                    className="inline-flex h-11 items-center gap-2 rounded-full border border-[var(--hq-line)] bg-[var(--hq-surface)] px-4 text-[13px] font-semibold text-[var(--hq-ink)] hover:bg-[var(--hq-soft)]"
                  >
                    <span>Revisi Supplier</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleRejectPo}
                    className="inline-flex h-11 items-center gap-2 rounded-full border border-[var(--hq-line)] bg-[var(--hq-surface)] px-4 text-[13px] font-semibold text-[var(--hq-accent)] hover:bg-[#fff3ef]"
                  >
                    <span>Tolak Draf</span>
                  </button>
                </div>

                {auditEntries.length > 0 ? (
                  <div className="rounded-[12px] border border-[var(--hq-line)] p-3.5">
                    <span className="block font-mono text-[11px] font-semibold text-[var(--hq-ink)] uppercase">
                      Audit Log (Append-Only)
                    </span>
                    <ul className="mt-2 space-y-1.5 text-[12px] text-[var(--hq-mute)]">
                      {auditEntries.map((entry, i) => (
                        <li key={i} className="font-mono">
                          • {entry}
                        </li>
                      ))}
                    </ul>
                    {effectiveDraftStatus === "EXECUTED" ? (
                      <p className="mt-2 text-[12px] text-[var(--hq-agent)]">
                        Nomor PO internal diterbitkan. Potret stok gudang tetap tidak berubah
                        sebelum penerimaan barang dicatat.
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Stage 6: Evaluasi Pasca-Promo */}
            {activeStage === 5 ? (
              <div className="mt-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-[12px] bg-[var(--hq-bg)] p-4">
                  <div>
                    <label
                      htmlFor="sim-actual-units"
                      className="block text-[12.5px] font-semibold text-[var(--hq-ink)]"
                    >
                      Realisasi paket terjual (Target {preset.targetQty} paket):
                    </label>
                    <p className="text-[11.5px] text-[var(--hq-mute)]">
                      Ubah angka untuk menguji kalkulasi deterministik pasca-promo.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="Kurangi realisasi terjual"
                      onClick={() => setActualUnits((u) => Math.max(0, u - 5))}
                      className="h-10 w-10 rounded-full border border-[var(--hq-line)] bg-[var(--hq-surface)] font-mono text-[16px] font-semibold hover:bg-[var(--hq-soft)]"
                    >
                      -
                    </button>
                    <input
                      id="sim-actual-units"
                      type="number"
                      min={0}
                      max={preset.targetQty * 2}
                      value={actualUnits}
                      onChange={(e) =>
                        setActualUnits(Math.max(0, Number.parseInt(e.target.value || "0", 10)))
                      }
                      className="hq-tabular h-10 w-20 rounded-[10px] border border-[var(--hq-line)] bg-[var(--hq-surface)] text-center font-mono text-[15px] font-semibold"
                    />
                    <button
                      type="button"
                      aria-label="Tambah realisasi terjual"
                      onClick={() => setActualUnits((u) => u + 5)}
                      className="h-10 w-10 rounded-full border border-[var(--hq-line)] bg-[var(--hq-surface)] font-mono text-[16px] font-semibold hover:bg-[var(--hq-soft)]"
                    >
                      +
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-[12px] bg-[var(--hq-bg)] p-3">
                    <span className="block text-[11px] text-[var(--hq-faint)]">Omzet Riil</span>
                    <strong className="hq-tabular mt-1 block font-mono text-[15px]">
                      {formatRupiah(evalResult.actualRevenueIdr)}
                    </strong>
                  </div>
                  <div className="rounded-[12px] bg-[var(--hq-bg)] p-3">
                    <span className="block text-[11px] text-[var(--hq-faint)]">Selisih Target</span>
                    <strong
                      className={[
                        "hq-tabular mt-1 block font-mono text-[15px]",
                        evalResult.revenueVarianceIdr < 0
                          ? "text-[var(--hq-accent)]"
                          : "text-[var(--hq-agent)]",
                      ].join(" ")}
                    >
                      {formatRupiah(evalResult.revenueVarianceIdr)}
                    </strong>
                  </div>
                  <div className="rounded-[12px] bg-[var(--hq-bg)] p-3">
                    <span className="block text-[11px] text-[var(--hq-faint)]">HPP Riil</span>
                    <strong className="hq-tabular mt-1 block font-mono text-[15px]">
                      {formatRupiah(evalResult.actualCogsIdr)}
                    </strong>
                  </div>
                  <div className="rounded-[12px] bg-[#eef4fd] p-3">
                    <span className="block text-[11px] text-[#1e40af]">Laba Kotor Riil</span>
                    <strong className="hq-tabular mt-1 block font-mono text-[15px] text-[var(--hq-agent)]">
                      {formatRupiah(evalResult.actualGrossProfitIdr)}
                    </strong>
                  </div>
                </div>

                <div className="rounded-[12px] border border-[var(--hq-line)] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold text-[var(--hq-ink)] uppercase">
                      Rekomendasi Siklus Berikutnya
                    </span>
                    <span className="hq-tabular font-mono text-[12px] font-semibold text-[var(--hq-agent)]">
                      Pencapaian {Math.round(evalResult.achievementPct)}%
                    </span>
                  </div>
                  <ul className="mt-2.5 space-y-1.5 text-[13px] leading-relaxed text-[var(--hq-mute)]">
                    {preset.evalAdvice(evalResult.achievementPct).map((tip, i) => (
                      <li key={i}>• {tip}</li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : null}

            {/* Stage Footer Navigation */}
            <div className="mt-6 flex items-center justify-between border-t border-[var(--hq-line)] pt-4">
              <button
                type="button"
                disabled={activeStage === 0}
                onClick={() => setActiveStage((s) => Math.max(0, s - 1) as StageId)}
                className="h-9 rounded-full border border-[var(--hq-line)] px-4 text-[12.5px] font-medium text-[var(--hq-ink)] transition-colors hover:bg-[var(--hq-soft)] disabled:opacity-40"
              >
                Tahap sebelumnya
              </button>
              <span className="font-mono text-[11px] text-[var(--hq-faint)]">
                Tahap {activeStage + 1} dari 6
              </span>
              <button
                type="button"
                disabled={activeStage === 5}
                onClick={() => setActiveStage((s) => Math.min(5, s + 1) as StageId)}
                className="h-9 rounded-full bg-[var(--hq-ink)] px-4 text-[12.5px] font-semibold text-[var(--hq-bg)] transition-colors hover:bg-[#2a2c29] disabled:opacity-40"
              >
                Tahap berikutnya
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
