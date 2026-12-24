"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, CalendarClock, ChevronDown, FileText, PackageSearch, Pause, Play } from "lucide-react";
import { api } from "@/lib/api";
import { REPORT_LABEL, reportPeriodLabel, type Automation, type Report, type StockFinding } from "@/lib/reports-view";
import { formatPct, formatQty, formatRupiah, formatWib } from "@/lib/umkm-engine";
import { ErrorText, OwnerOnly, ServerGate, messageOf, useServerData, type Session } from "./server-data";
import { Btn, Empty, Panel, PanelHead, cx, inputCls, numCls, tdCls, thCls, useWorkspace } from "./ui";

type Data = { session: Session; schedules: Automation[]; findings: StockFinding[]; reports: Report[] };

/** The server writes the reports that are due before it answers, so this also works without a scheduler. */
async function fetchSchedules(session: Session): Promise<Data> {
  if (session.actor.role !== "OWNER") return { session, schedules: [], findings: [], reports: [] };
  const { items, stockFindings } = await api<{ items: Automation[]; stockFindings: StockFinding[] }>("/api/automations");
  const reports = await api<{ items: Report[] }>("/api/reports");
  return { session, schedules: items, findings: stockFindings, reports: reports.items };
}

/** `simulation`: shown when the business on screen is not the one of the server session. */
export function ReportSchedules({ simulation }: { simulation: React.ReactNode }) {
  const { ws } = useWorkspace();
  const source = useServerData(fetchSchedules);
  const { poll } = source;
  const ready = source.load.state === "ready";

  useEffect(() => {
    if (!ready) return;
    const t = setInterval(poll, 30_000);
    return () => clearInterval(t);
  }, [ready, poll]);

  return (
    <ServerGate source={source} label="otomasi" signedOut="Jadwal dan laporan disimpan di server. Mulai sesi demo untuk membuat outlet contoh milikmu sendiri.">
      {({ session, schedules, findings, reports }) =>
        session.workspace.presetKey !== ws.presetKey ? (
          simulation
        ) : session.actor.role !== "OWNER" ? (
          <OwnerOnly>Laporan berisi omzet dan laba, jadi hanya untuk Pemilik.</OwnerOnly>
        ) : (
          <div className="mx-auto grid max-w-[1320px] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
            <div className="flex min-w-0 flex-col gap-5">
              <Panel>
                <PanelHead icon={CalendarClock} title="Jadwal laporan" />
                {schedules.map((s) => (
                  // A new version means the settings changed: the form starts again from what is stored.
                  <Schedule key={`${s.id}:${s.version}`} schedule={s} poll={poll} />
                ))}
                <p className="border-t border-[var(--d-line)] px-4 py-3 text-[12.5px] text-[var(--d-mute)]">
                  Angka laporan dihitung server dari transaksi POS yang sah. Jadwal yang terlewat dikejar, paling banyak 7 laporan.
                </p>
              </Panel>
              <StockWatch findings={findings} />
            </div>
            <Panel className="min-w-0">
              <PanelHead icon={FileText} title="Laporan" meta={reports.length ? `${reports.length} laporan` : undefined} />
              {reports.length ? (
                <ul className="divide-y divide-[var(--d-line)]">
                  {reports.map((r) => (
                    <ReportRow key={r.id} report={r} />
                  ))}
                </ul>
              ) : (
                <Empty icon={FileText} title="Belum ada laporan. Tunggu jadwal berikutnya, atau tekan Jalankan sekarang untuk laporan kemarin." />
              )}
            </Panel>
          </div>
        )
      }
    </ServerGate>
  );
}

function Schedule({ schedule: s, poll }: { schedule: Automation; poll: () => Promise<void> }) {
  const [runAt, setRunAt] = useState(s.runAt);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const label = REPORT_LABEL[s.jobType];

  async function run(task: () => Promise<string | null>) {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const text = await task();
      if (text) setMessage({ ok: true, text });
    } catch (e) {
      setMessage({ ok: false, text: messageOf(e) });
    }
    await poll();
    setBusy(false);
  }
  const update = (change: { enabled?: boolean; runAt?: string }) =>
    run(async () => {
      await api(`/api/automations/${s.id}`, { method: "PATCH", body: { version: s.version, ...change } });
      return null;
    });
  const trigger = () =>
    run(async () => {
      const report = await api<Report & { created: boolean }>(`/api/automations/${s.id}/trigger`, { body: {} });
      const name = `${label} ${reportPeriodLabel(report.jobType, report.period)}`;
      return report.created ? `${name} sudah dibuat.` : `${name} sudah ada dan angkanya tidak berubah.`;
    });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (runAt && runAt !== s.runAt) void update({ runAt });
  }

  return (
    <article aria-label={label} className="flex flex-col gap-3 border-b border-[var(--d-line)] p-4 last-of-type:border-b-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold">{label}</h3>
          <p className="text-[13px] text-[var(--d-mute)]">{s.jobType === "DAILY_REPORT" ? "Setiap hari, merangkum kemarin" : "Setiap tanggal 1, merangkum bulan lalu"}</p>
        </div>
        <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-medium", s.enabled ? "bg-[var(--d-ok-bg)] text-[var(--d-ok)]" : "bg-[var(--d-soft-2)] text-[var(--d-mute)]")}>
          <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
          {s.enabled ? "Aktif" : "Dijeda"}
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-[13px]">
        <div>
          <dt className="text-[var(--d-mute)]">Berikutnya</dt>
          <dd className="font-medium tabular-nums">{s.nextDueAt ? formatWib(Date.parse(s.nextDueAt)) : "Tidak terjadwal"}</dd>
        </div>
        <div>
          <dt className="text-[var(--d-mute)]">Terakhir jalan</dt>
          <dd className="font-medium tabular-nums">{s.lastRunAt ? formatWib(Date.parse(s.lastRunAt)) : "Belum pernah"}</dd>
          {s.lastResult === "NO_DATA" ? <dd className="text-[12.5px] text-[var(--d-warn)]">Belum ada penjualan pada periode itu</dd> : null}
        </div>
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <form onSubmit={submit} className="flex items-center gap-2">
          <input type="time" required aria-label={`Jam ${label.toLowerCase()} (WIB)`} value={runAt} onChange={(e) => setRunAt(e.target.value)} className={cx(inputCls, "w-[118px]!")} />
          {runAt !== s.runAt ? (
            <Btn type="submit" disabled={busy || !runAt}>
              Simpan jam
            </Btn>
          ) : null}
        </form>
        <Btn icon={s.enabled ? Pause : Play} disabled={busy} onClick={() => update({ enabled: !s.enabled })}>
          {s.enabled ? "Jeda" : "Aktifkan"}
        </Btn>
        <Btn variant="primary" disabled={busy} onClick={trigger}>
          Jalankan sekarang
        </Btn>
      </div>
      {message?.ok ? <p role="status" className="text-[13px] text-[var(--d-ok)]">{message.text}</p> : message ? <ErrorText>{message.text}</ErrorText> : null}
    </article>
  );
}

function StockWatch({ findings }: { findings: StockFinding[] }) {
  const open = findings.filter((f) => !f.closedAt).length;
  return (
    <Panel>
      <PanelHead icon={PackageSearch} title="Pantauan stok" meta={open ? `${open} perlu dibeli` : undefined} />
      <p className="px-4 pt-3 text-[13px] text-[var(--d-mute)]">Berjalan setiap ada transaksi atau perubahan stok, tanpa jadwal. PO tetap lewat Persetujuan.</p>
      {findings.length ? (
        <ul className="divide-y divide-[var(--d-line)] px-4 pb-1">
          {findings.map((f) => (
            <li key={f.id} className="py-3 text-[13.5px]">
              <p className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{f.name}</span>
                <span className={cx("text-[12.5px] font-medium", f.closedAt ? "text-[var(--d-ok)]" : "text-[var(--d-warn)]")}>{f.closedAt ? "Sudah aman" : "Perlu dibeli"}</span>
              </p>
              <p className="text-[12.5px] text-[var(--d-mute)] tabular-nums">
                Tersisa {formatQty(f.available, f.unit)} dari kebutuhan {formatQty(f.requiredQty, f.unit)} · {formatWib(Date.parse(f.openedAt))}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 pt-2 pb-4 text-[13.5px]">Belum ada bahan yang menipis sejak pemantauan dimulai.</p>
      )}
    </Panel>
  );
}

const TRIGGER: Record<Report["trigger"], string> = { SCHEDULE: "Terjadwal", MANUAL: "Dijalankan manual", CORRECTION: "Dihitung ulang" };

function ReportRow({ report: r }: { report: Report }) {
  const m = r.metrics;
  return (
    <li>
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-[var(--d-soft)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--d-agent)] [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-semibold">
              {REPORT_LABEL[r.jobType]} · {reportPeriodLabel(r.jobType, r.period)}
            </span>
            <span className="block text-[12.5px] text-[var(--d-mute)]">
              {TRIGGER[r.trigger]} · {formatWib(Date.parse(r.createdAt))}
              {m.observedDays < m.days ? ` · data ${m.observedDays} dari ${m.days} hari` : ""}
            </span>
          </span>
          <span className="text-right text-[14px] font-semibold tabular-nums">{formatRupiah(m.revenueIdr)}</span>
          <ChevronDown className="size-4 shrink-0 text-[var(--d-mute)] transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="flex flex-col gap-4 px-4 pt-1 pb-4">
          {r.revision > 1 ? <p className="text-[13px] text-[var(--d-warn)]">Revisi {r.revision}: dihitung ulang karena ada transaksi periode ini yang dibatalkan.</p> : null}
          {m.observedDays < m.days ? (
            <p className="text-[13px] text-[var(--d-warn)]">
              Outlet baru mencatat penjualan pada {m.observedDays} dari {m.days} hari, jadi totalnya belum mewakili satu periode penuh.
            </p>
          ) : null}
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {[
              ["Omzet", formatRupiah(m.revenueIdr)],
              ["HPP", formatRupiah(m.cogsIdr)],
              ["Laba kotor", formatRupiah(m.grossProfitIdr)],
              ["Margin", m.grossMarginPct === null ? "–" : formatPct(m.grossMarginPct)],
              ["Unit terjual", String(m.units)],
              ["Transaksi", String(m.transactions)],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-[12.5px] text-[var(--d-mute)]">{k}</dt>
                <dd className="text-[16px] font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          {m.products.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[380px] border-collapse">
                <thead className="bg-[var(--d-canvas)]">
                  <tr>
                    <th className={thCls}>Menu</th>
                    <th className={cx(thCls, "text-right!")}>Unit</th>
                    <th className={cx(thCls, "text-right!")}>Omzet</th>
                    <th className={cx(thCls, "text-right!")}>Laba kotor</th>
                  </tr>
                </thead>
                <tbody>
                  {m.products.map((p) => (
                    <tr key={p.offerId ?? p.name} className="border-t border-[var(--d-line)]">
                      <td className={tdCls}>{p.name}</td>
                      <td className={cx(tdCls, numCls)}>{p.units}</td>
                      <td className={cx(tdCls, numCls)}>{formatRupiah(p.revenueIdr)}</td>
                      <td className={cx(tdCls, numCls)}>{formatRupiah(p.grossProfitIdr)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-[13.5px]">Tidak ada penjualan pada periode ini.</p>
          )}
          <p className="text-[13px] text-[var(--d-mute)]">
            {r.aiSummary ? <span className="text-[var(--d-ink)]">Ringkasan AI: {r.aiSummary}</span> : "Ringkasan AI belum tersedia. Angka di atas tidak bergantung padanya."}
            {m.sourceKind === "synthetic" ? " Data uji sintetis." : ""}
          </p>
        </div>
      </details>
    </li>
  );
}

const fetchLatest = async (session: Session) =>
  session.actor.role === "OWNER" ? ((await api<{ items: Report[] }>("/api/reports?limit=1")).items[0] ?? null) : null;

/** One line in Ringkasan; nothing while there is no report to show. */
export function LatestReport() {
  const { load } = useServerData(fetchLatest);
  if (load.state !== "ready" || !load.data) return null;
  const { jobType, period, metrics } = load.data;
  return (
    <Link href="/dashboard/automations" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[14px] border border-[var(--d-line)] bg-[var(--d-surface)] px-4 py-3 text-[13.5px] hover:bg-[var(--d-soft)]">
      <FileText className="size-4 text-[var(--d-mute)]" aria-hidden="true" />
      <span className="font-semibold">
        {REPORT_LABEL[jobType]} {reportPeriodLabel(jobType, period)}
      </span>
      <span className="text-[var(--d-mute)] tabular-nums">
        Omzet {formatRupiah(metrics.revenueIdr)} · laba kotor {formatRupiah(metrics.grossProfitIdr)}
      </span>
      <span className="ml-auto inline-flex items-center gap-1 font-medium">
        Lihat laporan <ArrowRight className="size-4" aria-hidden="true" />
      </span>
    </Link>
  );
}
