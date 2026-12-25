"use client";

import Link from "next/link";
import { useCallback, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { api } from "@/lib/api";
import {
  MIN_PATTERN_DAYS,
  RANGES,
  activeHours,
  axisTicks,
  changeOf,
  compactRupiah,
  longDate,
  periodLabel,
  rangeDates,
  revenueShares,
  shortDate,
  type Change,
  type Insight,
  type ProductSales,
  type RangeKey,
  type SalesAmounts,
  type SalesAnalytics,
  type SalesPoint,
  type StockOutlook,
} from "@/lib/analytics-view";
import { formatNumber, formatPct, formatQty, formatRupiah, formatWib } from "@/lib/umkm-engine";
import { OwnerOnly, ServerGate, useServerData, type Session } from "./server-data";
import { Btn, Panel, StatusBadge, cx, inputCls, numCls, tdCls, thCls } from "./ui";

type Range = { key: RangeKey } | { from: string; to: string };

const MAX_DAYS = 366;
const TOOLTIP_WIDTH = 200;
const PRODUCT_ROWS = 6;
const STOCK_CELLS = 8;
/** A stock bar is full at two weeks. */
const STOCK_BAR_DAYS = 14;
const SLICE_COLORS = ["var(--d-chart-1)", "var(--d-chart-2)", "var(--d-chart-3)", "var(--d-chart-4)", "var(--d-chart-context)"];
const linkCls = "font-medium underline decoration-[var(--d-line-strong)] underline-offset-4 hover:text-[var(--d-ink)]";
const marginOf = (s: SalesAmounts) => (s.revenueIdr ? (s.grossProfitIdr / s.revenueIdr) * 100 : null);
const slotShort = (at: string) => (at.length > 10 ? `${at.slice(11)}.00` : shortDate(at));
const slotLong = (at: string) => (at.length > 10 ? `Pukul ${at.slice(11)}.00–${at.slice(11)}.59` : longDate(at));

/** Sales, gross profit and stock outlook for the owner, read from the server. */
export function SalesAnalyticsSection() {
  const [range, setRange] = useState<Range>({ key: "7d" });
  // null = the session is STAFF, which the server refuses to show these figures.
  const fetcher = useCallback(
    async (session: Session) => {
      if (session.actor.role !== "OWNER") return null;
      const { from, to } = "key" in range ? rangeDates(range.key, Date.now()) : range;
      return { range, data: await api<SalesAnalytics>(`/api/dashboard/analytics?from=${from}&to=${to}`) };
    },
    [range]
  );
  const source = useServerData(fetcher);

  return (
    <ServerGate source={source} label="performa penjualan" signedOut="Omzet, laba, dan stok dihitung server dari transaksi POS. Mulai sesi demo untuk membuat outlet contoh milikmu sendiri.">
      {(loaded) =>
        loaded ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
              <div>
                <h2 className="text-[24px] font-semibold tracking-[-0.02em]">Performa penjualan</h2>
                <DataNote data={loaded.data} refresh={source.refresh} />
              </div>
              <RangePicker range={range} today={loaded.data.today} onChange={setRange} />
            </div>
            <div className={cx("flex flex-col gap-4 transition-opacity", loaded.range !== range && "opacity-50")} aria-busy={loaded.range !== range}>
              <Report data={loaded.data} />
            </div>
            <DemandPatternCard insight={loaded.data.insights.find((i) => i.kind === "WEEKDAY_WEEKEND_DEMAND")} />
          </div>
        ) : (
          <OwnerOnly>Hanya Pemilik yang dapat melihat omzet dan laba.</OwnerOnly>
        )
      }
    </ServerGate>
  );
}

function DataNote({ data, refresh }: { data: SalesAnalytics; refresh: () => Promise<void> }) {
  const { period, observedDays, coverage, sourceKind } = data.actual;
  const notes = [
    periodLabel(period),
    period.to === data.today ? `sampai ${formatWib(Date.parse(data.asOf)).split(", ")[1].slice(0, 5)} WIB` : null,
    coverage < 1 ? `cakupan pencatatan POS ${observedDays} dari ${(Date.parse(period.to) - Date.parse(period.from)) / 86_400_000 + 1} hari` : null,
    sourceKind === "synthetic" ? "data contoh" : null,
  ];
  return (
    <p className="mt-0.5 text-[13.5px] text-[var(--d-mute)]">
      {notes.filter(Boolean).join(" · ")} ·{" "}
      <button type="button" onClick={refresh} className={linkCls}>
        Muat ulang
      </button>
    </p>
  );
}

function RangePicker({ range, today, onChange }: { range: Range; today: string; onChange: (range: Range) => void }) {
  const popover = useRef<HTMLDetailsElement>(null);
  const custom = "key" in range ? null : range;

  function apply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const [from, to] = new FormData(e.currentTarget).getAll("date").map(String).sort();
    const first = e.currentTarget.querySelector("input")!;
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_DAYS) {
      first.setCustomValidity(`Maksimal ${MAX_DAYS} hari.`);
      first.reportValidity();
      return;
    }
    onChange({ from, to });
    popover.current!.open = false;
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Periode" className="flex rounded-[11px] border border-[var(--d-line-strong)] p-[3px]">
        {RANGES.map((r) => {
          const active = "key" in range && range.key === r.key;
          return (
            <button
              key={r.key}
              type="button"
              aria-pressed={active}
              onClick={() => onChange({ key: r.key })}
              className={cx(
                "h-8 whitespace-nowrap rounded-[8px] border px-3 text-[13.5px] font-medium max-sm:px-2.5",
                active ? "border-[var(--d-line-strong)] bg-[var(--d-soft)] text-[var(--d-ink)]" : "border-transparent text-[var(--d-mute)] hover:text-[var(--d-ink)]"
              )}
            >
              {r.label}
            </button>
          );
        })}
      </div>
      <details ref={popover} className="relative" onKeyDown={(e) => e.key === "Escape" && (popover.current!.open = false)}>
        <summary
          className={cx(
            "flex h-10 cursor-pointer list-none items-center gap-1.5 rounded-[11px] border border-[var(--d-line-strong)] px-3 text-[13.5px] font-medium [&::-webkit-details-marker]:hidden",
            custom ? "bg-[var(--d-soft)] text-[var(--d-ink)]" : "text-[var(--d-mute)] hover:text-[var(--d-ink)]"
          )}
        >
          {custom ? periodLabel(custom) : "Rentang"}
          <ChevronDown className="size-4" aria-hidden="true" />
        </summary>
        <form
          onSubmit={apply}
          onInput={(e) => e.currentTarget.querySelector("input")!.setCustomValidity("")}
          className="absolute left-0 z-20 mt-2 flex w-60 flex-col gap-3 rounded-[12px] border border-[var(--d-line-strong)] bg-[var(--d-surface)] p-3 shadow-lg sm:left-auto sm:right-0"
        >
          {(["Dari", "Sampai"] as const).map((label, i) => (
            <label key={label} className="flex flex-col gap-1.5 text-[13px] font-medium">
              {label}
              <input type="date" name="date" required max={today} defaultValue={custom ? [custom.from, custom.to][i] : today} className={inputCls} />
            </label>
          ))}
          <Btn type="submit" variant="primary">
            Terapkan
          </Btn>
        </form>
      </details>
    </div>
  );
}

function Report({ data }: { data: SalesAnalytics }) {
  const { actual, previous, today } = data;
  const series = data.granularity === "hour" ? activeHours(data.series) : data.series;
  // A day that has only just started would make every trend look like a crash.
  const finished = series.flatMap((p) => (p.sales && p.at !== today ? [p.sales] : []));
  const trend = (f: (s: SalesAmounts) => number | null) => finished.map(f).filter((v) => v !== null);
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Stat
          label="Omzet"
          value={formatRupiah(actual.revenueIdr)}
          change={changeOf(actual.revenueIdr, previous?.revenueIdr)}
          before={previous ? compactRupiah(previous.revenueIdr) : null}
          trend={trend((s) => s.revenueIdr)}
        />
        <Stat
          label="Laba kotor"
          aside={`HPP ${compactRupiah(actual.cogsIdr)}`}
          value={formatRupiah(actual.grossProfitIdr)}
          change={changeOf(actual.grossProfitIdr, previous?.grossProfitIdr)}
          before={previous ? compactRupiah(previous.grossProfitIdr) : null}
          trend={trend((s) => s.grossProfitIdr)}
        />
        <Stat
          label="Margin kotor"
          value={actual.grossMarginPct === null ? "–" : formatPct(actual.grossMarginPct, 1)}
          change={changeOf(actual.grossMarginPct, previous?.grossMarginPct, "poin")}
          before={previous && previous.grossMarginPct !== null ? formatPct(previous.grossMarginPct, 1) : null}
          trend={trend(marginOf)}
        />
        <Stat
          label="Unit terjual"
          aside={`${formatNumber(actual.transactions)} transaksi`}
          value={formatNumber(actual.units)}
          change={changeOf(actual.units, previous?.units)}
          before={previous ? formatNumber(previous.units) : null}
          trend={trend((s) => s.units)}
        />
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)_minmax(0,1.1fr)]">
        <Card
          title={data.granularity === "hour" ? "Omzet per jam" : "Omzet per hari"}
          className="md:col-span-2 xl:col-span-1"
          action={previous && series.length ? <TrendLegend /> : null}
        >
          {series.length && actual.observedDays ? (
            <TrendChart points={series} today={today} compared={previous !== null} />
          ) : (
            <Nothing>{actual.observedDays ? "Belum ada penjualan pada periode ini." : "Belum ada penjualan tercatat di POS."}</Nothing>
          )}
        </Card>
        <Card title="Komposisi omzet">
          <RevenueMix products={data.products} total={actual.revenueIdr} />
        </Card>
        <Card title="Laba kotor per menu">
          <ProductBars products={data.products} />
        </Card>
      </div>
      <Card
        title="Perkiraan stok habis"
        action={
          <Link href="/dashboard/pos" className={cx(linkCls, "text-[13px] text-[var(--d-mute)]")}>
            Buka stok
          </Link>
        }
      >
        <StockForecast stock={data.stock} />
      </Card>
    </>
  );
}

function Card({ title, action, className, children }: { title: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <Panel className={cx("flex min-w-0 flex-col p-4 sm:p-5", className)}>
      <header className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h3 className="text-[15.5px] font-semibold tracking-[-0.01em]">{title}</h3>
        {action}
      </header>
      {children}
    </Panel>
  );
}

const Nothing = ({ children }: { children: ReactNode }) => <p className="my-auto py-10 text-center text-[13.5px] text-[var(--d-mute)]">{children}</p>;

// ---------------------------------------------------------------------------
// What the sales taught
// ---------------------------------------------------------------------------

/** One stored result, so it stays the same whatever period the figures above cover. */
function DemandPatternCard({ insight }: { insight: Insight | undefined }) {
  if (!insight) return null;
  const { value, period, sampleCount, sourceKind } = insight;
  const lastDay = new Date(Date.parse(period.endExclusive) - 86_400_000).toISOString().slice(0, 10);
  const days = value && [
    { label: "Akhir pekan", mean: value.weekendMeanUnits, note: `${value.weekendDays} hari` },
    { label: "Hari kerja", mean: value.weekdayMeanUnits, note: `${value.weekdayDays} hari` },
  ];
  const lift = value?.relativeLiftPct ?? null;
  return (
    <Card title="Pola akhir pekan dan hari kerja">
      {days ? (
        <div className="grid items-center gap-x-10 gap-y-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <p className="text-[18px] font-semibold leading-snug tracking-[-0.02em] text-balance">
            {lift === null
              ? "Belum ada penjualan di hari kerja, jadi belum bisa dibandingkan."
              : Math.abs(lift) < 0.5
                ? "Akhir pekan sama ramainya dengan hari kerja."
                : `Akhir pekan ${formatPct(Math.abs(lift), 0)} lebih ${lift > 0 ? "ramai" : "sepi"} daripada hari kerja.`}
          </p>
          <ul className="flex flex-col gap-3">
            {days.map((d) => (
              <li key={d.label}>
                <p className="flex items-baseline justify-between gap-3 text-[13.5px]">
                  <span>
                    {d.label} <span className="text-[12px] text-[var(--d-mute)]">{d.note}</span>
                  </span>
                  <span className="font-semibold tabular-nums">{d.mean.toFixed(1).replace(".", ",")} unit per hari</span>
                </p>
                <Bar share={d.mean / Math.max(...days.map((x) => x.mean), 1)} color="var(--d-chart-1)" />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-[14px]">
          Belum cukup data: baru {sampleCount} dari {MIN_PATTERN_DAYS} hari penjualan yang dibutuhkan untuk membandingkan.
        </p>
      )}
      <p className="mt-4 text-[12px] text-[var(--d-mute)]">
        {[`Dihitung dari ${sampleCount} hari yang ada transaksinya`, periodLabel({ from: period.start, to: lastDay }), sourceKind === "synthetic" ? "data contoh" : null].filter(Boolean).join(" · ")}
      </p>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Headline figures
// ---------------------------------------------------------------------------

const TONE: Record<Change["direction"], { arrow: string; word: string; cls: string; line: string }> = {
  up: { arrow: "▲", word: "naik", cls: "bg-[var(--d-ok-bg)] text-[var(--d-ok)]", line: "var(--d-ok)" },
  down: { arrow: "▼", word: "turun", cls: "bg-[var(--d-danger-bg)] text-[var(--d-danger)]", line: "var(--d-danger)" },
  flat: { arrow: "=", word: "tetap", cls: "bg-[var(--d-soft)] text-[var(--d-mute)]", line: "var(--d-faint)" },
};

function Stat({ label, aside, value, change, before, trend }: { label: string; aside?: string; value: string; change: Change | null; before: string | null; trend: number[] }) {
  const tone = change ? TONE[change.direction] : null;
  return (
    <Panel className="flex min-w-0 flex-col p-3.5 sm:p-5">
      <p className="flex flex-wrap items-baseline justify-between gap-x-2 text-[14px] font-medium">
        {label}
        {aside ? <span className="text-[12.5px] font-normal text-[var(--d-mute)]">{aside}</span> : null}
      </p>
      <p className="mt-1.5 text-[20px] font-semibold leading-tight tracking-[-0.03em] [overflow-wrap:anywhere] sm:text-[30px]">{value}</p>
      <p className="mb-3 mt-2 flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-[var(--d-mute)]">
        {change && tone ? (
          <span className={cx("inline-flex h-6 items-center gap-1 rounded-md px-1.5 font-medium tabular-nums", tone.cls)}>
            <span aria-hidden="true" className="text-[10px]">
              {tone.arrow}
            </span>
            <span className="sr-only">{tone.word}</span>
            {change.text}
          </span>
        ) : null}
        {before === null ? (
          "Belum ada pembanding"
        ) : (
          <span>
            vs <span className="font-medium text-[var(--d-ink)]">{before}</span>
          </span>
        )}
      </p>
      <Sparkline values={trend} color={tone?.line ?? "var(--d-faint)"} />
    </Panel>
  );
}

/** Shape only: the figures it follows are in the chart and its table. */
function Sparkline({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2) return <div className="mt-auto h-9" />;
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  const at = (v: number, i: number) => ({ x: (i / (values.length - 1)) * 100, y: 100 - ((v - low) / span) * 100 });
  const end = at(values[values.length - 1], values.length - 1);
  return (
    <div className="relative mr-1 mt-auto h-9" aria-hidden="true">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
        <polyline points={values.map((v, i) => `${at(v, i).x},${at(v, i).y}`).join(" ")} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <Dot x={end.x} y={end.y} color={color} />
    </div>
  );
}

const Dot = ({ x, y, color }: { x: number; y: number; color: string }) => (
  <span className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-[var(--d-surface)]" style={{ left: `${x}%`, top: `${y}%`, background: color }} />
);

// ---------------------------------------------------------------------------
// Trend
// ---------------------------------------------------------------------------

function TrendLegend() {
  return (
    <ul className="flex gap-4 text-[13px] text-[var(--d-mute)]">
      <li className="flex items-center gap-2">
        <span className="w-4 border-t-2 border-[var(--d-chart-1)]" aria-hidden="true" />
        Periode ini
      </li>
      <li className="flex items-center gap-2">
        <span className="w-4 border-t-2 border-dashed border-[var(--d-faint)]" aria-hidden="true" />
        Sebelumnya
      </li>
    </ul>
  );
}

type XY = { x: number; y: number };

/** Unbroken stretches of a line; a gap in the data stays a gap. */
function runs(values: (XY | null)[]): XY[][] {
  const out: XY[][] = [[]];
  for (const v of values) {
    if (v) out[out.length - 1].push(v);
    else if (out[out.length - 1].length) out.push([]);
  }
  return out.filter((r) => r.length);
}
const linePath = (values: (XY | null)[]) => runs(values).map((r) => `M${r.map((p) => `${p.x} ${p.y}`).join("L")}`).join("");
const areaPath = (values: (XY | null)[]) =>
  runs(values)
    .map((r) => `M${r[0].x} 100L${r.map((p) => `${p.x} ${p.y}`).join("L")}L${r[r.length - 1].x} 100Z`)
    .join("");

function TrendChart({ points, today, compared }: { points: SalesPoint[]; today: string; compared: boolean }) {
  const [active, setActive] = useState<number | null>(null);
  const last = points.length - 1;
  const ticks = axisTicks(Math.max(...points.map((p) => Math.max(p.sales?.revenueIdr ?? 0, p.previous?.revenueIdr ?? 0))));
  const top = ticks[ticks.length - 1] || 1;
  const xOf = (i: number) => (last ? (i / last) * 100 : 50);
  const place = (s: SalesAmounts | null, i: number) => (s ? { x: xOf(i), y: 100 - (s.revenueIdr / top) * 100 } : null);
  const now = points.map((p, i) => place(p.sales, i));
  const before = points.map((p, i) => place(p.previous, i));
  const running = points[last].at === today && last > 0; // today is not over yet, so its stretch is drawn faint
  const every = Math.ceil(points.length / 7); // room for about seven labels
  const shown = active === null ? null : points[active];
  const share = active === null ? 0 : xOf(active);

  function onPointer(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    setActive(Math.min(last, Math.max(0, Math.round(((e.clientX - box.left) / box.width) * last))));
  }
  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") return setActive(null);
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setActive((i) => Math.min(last, Math.max(0, (i ?? last) + step)));
  }

  const stroke = { fill: "none", strokeWidth: 2, strokeLinejoin: "round", strokeLinecap: "round", vectorEffect: "non-scaling-stroke" } as const;
  return (
    <>
      <div className="flex flex-1 gap-3">
        <div className="relative min-h-56 w-14 shrink-0 text-right text-[12px] tabular-nums text-[var(--d-mute)]" aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 translate-y-1/2" style={{ bottom: `${(t / top) * 100}%` }}>
              {compactRupiah(t)}
            </span>
          ))}
        </div>
        <div
          role="group"
          tabIndex={0}
          aria-label="Grafik omzet. Panah kiri dan kanan untuk berpindah titik."
          className="relative mr-4 min-w-0 flex-1 rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--d-agent)] focus-visible:ring-offset-4 focus-visible:ring-offset-[var(--d-surface)]"
          onPointerMove={onPointer}
          onPointerDown={onPointer}
          onPointerLeave={() => setActive(null)}
          onKeyDown={onKeyDown}
          onBlur={() => setActive(null)}
        >
          {ticks.map((t) => (
            <span key={t} className="absolute inset-x-0 h-px bg-[var(--d-line)]" style={{ bottom: `${(t / top) * 100}%` }} aria-hidden="true" />
          ))}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" aria-hidden="true">
            <path d={areaPath(running ? now.slice(0, last) : now)} fill="var(--d-chart-1)" opacity={0.1} />
            <path d={linePath(before)} {...stroke} stroke="var(--d-faint)" strokeDasharray="5 5" />
            <path d={linePath(running ? now.slice(0, last) : now)} {...stroke} stroke="var(--d-chart-1)" />
            {running ? <path d={linePath(now.slice(last - 1))} {...stroke} stroke="var(--d-chart-1)" opacity={0.4} /> : null}
          </svg>
          {shown ? <span className="absolute inset-y-0 w-px bg-[var(--d-line-strong)]" style={{ left: `${share}%` }} aria-hidden="true" /> : null}
          {now.map((p, i) => (p && (points.length <= 16 || i === active) ? <Dot key={points[i].at} x={p.x} y={p.y} color="var(--d-chart-1)" /> : null))}
          {shown ? (
            <div
              role="status"
              className="pointer-events-none absolute top-0 z-10 rounded-[10px] border border-[var(--d-line-strong)] bg-[var(--d-surface)] px-3 py-2 text-[12.5px] shadow-lg"
              style={{
                width: TOOLTIP_WIDTH,
                // Beside the point where there is room, otherwise pushed back inside the plot.
                left: share > 50 ? `max(0px, ${share}% - ${TOOLTIP_WIDTH + 14}px)` : `min(100% - ${TOOLTIP_WIDTH}px, ${share}% + 14px)`,
              }}
            >
              <p className="font-medium">
                {slotLong(shown.at)}
                {shown.at === today ? " (berjalan)" : ""}
              </p>
              <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-[var(--d-mute)]">
                <Row k="Omzet" v={shown.sales ? formatRupiah(shown.sales.revenueIdr) : "Belum ada data"} mark="border-[var(--d-chart-1)]" />
                {shown.previous ? <Row k="Sebelumnya" v={formatRupiah(shown.previous.revenueIdr)} mark="border-dashed border-[var(--d-faint)]" /> : null}
                {shown.sales ? (
                  <>
                    <Row k="HPP" v={formatRupiah(shown.sales.cogsIdr)} />
                    <Row k="Laba kotor" v={formatRupiah(shown.sales.grossProfitIdr)} />
                    <Row k="Unit" v={formatNumber(shown.sales.units)} />
                  </>
                ) : null}
              </dl>
            </div>
          ) : null}
        </div>
      </div>
      <div className="relative ml-[68px] mr-4 mt-2 h-4 text-[12px] text-[var(--d-mute)]" aria-hidden="true">
        {points.map(({ at }, i) =>
          (last - i) % every === 0 ? (
            <span key={at} className={cx("absolute -translate-x-1/2 whitespace-nowrap", (last - i) % (every * 2) !== 0 && "max-sm:hidden")} style={{ left: `${xOf(i)}%` }}>
              {at === today ? "Hari ini" : slotShort(at)}
            </span>
          ) : null
        )}
      </div>
      <TrendTable points={points} compared={compared} />
    </>
  );
}

function Row({ k, v, mark }: { k: string; v: string; mark?: string }) {
  return (
    <>
      <dt className="flex items-center gap-1.5">
        {mark ? <span className={cx("w-3 border-t-2", mark)} aria-hidden="true" /> : null}
        {k}
      </dt>
      <dd className="text-right font-semibold tabular-nums text-[var(--d-ink)]">{v}</dd>
    </>
  );
}

function TrendTable({ points, compared }: { points: SalesPoint[]; compared: boolean }) {
  return (
    <details className="mt-3 text-[13px]">
      <summary className="w-fit cursor-pointer font-medium text-[var(--d-mute)] hover:text-[var(--d-ink)]">Lihat sebagai tabel</summary>
      <div className="d-scroll mt-2 max-h-72 overflow-auto">
        <table className="w-full min-w-[480px] border-collapse">
          <thead>
            <tr>
              <th className={thCls}>Waktu</th>
              {["Omzet", "HPP", "Laba kotor", "Unit", ...(compared ? ["Omzet sebelumnya"] : [])].map((h) => (
                <th key={h} className={cx(thCls, "text-right")}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...points].reverse().map(({ at, sales, previous }) => (
              <tr key={at} className="border-t border-[var(--d-line)]">
                <td className={cx(tdCls, "whitespace-nowrap text-[13px]")}>{slotLong(at)}</td>
                {[
                  ...(sales ? [formatRupiah(sales.revenueIdr), formatRupiah(sales.cogsIdr), formatRupiah(sales.grossProfitIdr), formatNumber(sales.units)] : ["–", "–", "–", "–"]),
                  ...(compared ? [previous ? formatRupiah(previous.revenueIdr) : "–"] : []),
                ].map((v, i) => (
                  <td key={i} className={cx(tdCls, numCls, "text-[13px]")}>
                    {v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

function RevenueMix({ products, total }: { products: ProductSales[]; total: number }) {
  const [active, setActive] = useState<number | null>(null);
  const parts = revenueShares(products, SLICE_COLORS.length - 1);
  if (!parts.length) return <Nothing>Belum ada penjualan pada periode ini.</Nothing>;
  const gap = parts.length > 1 ? 0.8 : 0; // of a ring 100 long
  const starts = parts.map((_, i) => parts.slice(0, i).reduce((s, p) => s + p.share * 100, 0));
  const shown = active === null ? null : parts[active];
  return (
    <div className="flex flex-1 flex-col gap-4" onPointerLeave={() => setActive(null)}>
      <div className="relative mx-auto aspect-square w-full max-w-[190px]">
        <svg viewBox="0 0 100 100" className="size-full -rotate-90" aria-hidden="true">
          {parts.map((p, i) => (
            <circle
              key={p.name}
              cx={50}
              cy={50}
              r={41}
              pathLength={100}
              fill="none"
              stroke={SLICE_COLORS[i]}
              strokeWidth={16}
              strokeDasharray={`${Math.max(0.2, p.share * 100 - gap)} 100`}
              strokeDashoffset={-starts[i]}
              opacity={active === null || active === i ? 1 : 0.35}
              onPointerEnter={() => setActive(i)}
              onPointerDown={() => setActive(i)}
            />
          ))}
        </svg>
        <p className="pointer-events-none absolute inset-[22%] flex flex-col items-center justify-center text-center">
          <span className="text-[15px] font-semibold">{compactRupiah(shown?.revenueIdr ?? total)}</span>
          <span className="line-clamp-2 text-[11.5px] leading-tight text-[var(--d-mute)]">{shown?.name ?? "omzet"}</span>
        </p>
      </div>
      <ul className="mt-auto flex flex-col gap-1.5 text-[13.5px]">
        {parts.map((p, i) => (
          <li key={p.name} className="flex items-center gap-2.5" onPointerEnter={() => setActive(i)}>
            <span className="size-2.5 shrink-0 rounded-full" style={{ background: SLICE_COLORS[i] }} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate" title={p.name}>
              {p.name}
            </span>
            <span className="font-semibold tabular-nums">{formatPct(p.share * 100, 0)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ProductBars({ products }: { products: ProductSales[] }) {
  const rows = [...products].sort((a, b) => b.grossProfitIdr - a.grossProfitIdr);
  const most = Math.max(1, rows[0]?.grossProfitIdr ?? 0);
  if (!rows.length) return <Nothing>Belum ada penjualan pada periode ini.</Nothing>;
  return (
    <ol className="flex flex-1 flex-col justify-between gap-3">
      {rows.slice(0, PRODUCT_ROWS).map((p) => {
        const margin = marginOf(p);
        return (
          <li key={p.offerId ?? p.name}>
            <p className="flex items-baseline justify-between gap-3 text-[13.5px]">
              <span className="min-w-0 truncate" title={p.name}>
                {p.name}
              </span>
              <span className="shrink-0 font-semibold tabular-nums">{formatRupiah(p.grossProfitIdr)}</span>
            </p>
            <Bar share={p.grossProfitIdr / most} color="var(--d-chart-2)" />
            <p className="text-[12px] tabular-nums text-[var(--d-mute)]">
              {formatNumber(p.units)} terjual{margin === null ? "" : ` · margin ${formatPct(margin, 0)}`}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

const Bar = ({ share, color }: { share: number; color: string }) => (
  <div className="my-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--d-soft-2)]" aria-hidden="true">
    <div className="h-full rounded-full" style={{ width: `${Math.min(1, Math.max(0, share)) * 100}%`, background: color }} />
  </div>
);

// ---------------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------------

const STOCK_BADGE: Record<Exclude<StockOutlook["status"], "OK">, { status: string; label: string }> = {
  OUT: { status: "BLOCKED", label: "HABIS" },
  LOW: { status: "PENDING", label: "MENIPIS" },
  UNKNOWN: { status: "UNKNOWN", label: "BELUM DICATAT" },
};
const BAR_COLOR: Record<StockOutlook["status"], string> = { OUT: "var(--d-danger)", LOW: "var(--d-warn)", UNKNOWN: "var(--d-faint)", OK: "var(--d-chart-2)" };

/** From the server, most urgent first. Items that are fine and not in use have nothing to forecast. */
function StockForecast({ stock }: { stock: StockOutlook[] }) {
  const cells = stock.filter((s) => s.status !== "OK" || s.daysLeft !== null).slice(0, STOCK_CELLS);
  if (!cells.length) return <Nothing>Perkiraan muncul setelah ada satu hari penuh penjualan.</Nothing>;
  return (
    <>
      <ul className="grid gap-x-8 gap-y-5 sm:grid-cols-2 xl:grid-cols-4">
        {cells.map((s) => (
          <li key={s.itemId} className="min-w-0">
            <p className="flex min-h-6 items-center justify-between gap-2 text-[13.5px]">
              <span className="min-w-0 truncate" title={s.name}>
                {s.name}
              </span>
              {s.status === "OK" ? <span className="shrink-0 font-semibold tabular-nums">± {formatNumber(Math.floor(s.daysLeft!))} hari</span> : <StatusBadge {...STOCK_BADGE[s.status]} />}
            </p>
            <Bar share={(s.daysLeft ?? 0) / STOCK_BAR_DAYS} color={BAR_COLOR[s.status]} />
            <p className="text-[12px] tabular-nums text-[var(--d-mute)]">
              {[
                s.available === null ? null : `sisa ${formatQty(s.available, s.unit)}`,
                s.status === "LOW" ? `± ${formatNumber(s.daysLeft!)} hari` : null,
                s.leadTimeDays === null ? "waktu kirim belum diketahui" : `kirim ${s.leadTimeDays} hari`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-[12px] text-[var(--d-mute)]">Dari rata-rata pemakaian resep 7 hari terakhir. Menipis = tersisa paling lama selama waktu kirim supplier tercepat ditambah satu hari.</p>
    </>
  );
}
