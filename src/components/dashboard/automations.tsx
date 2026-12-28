"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, CalendarClock, Check, ClipboardCheck, FilePen, History, Inbox, Lock, Minus, Pause, Play, Plus, RefreshCw, X } from "lucide-react";
import { formatWib } from "@/lib/umkm-engine";
import {
  AUTOMATION_AGENT, AUTOMATION_CADENCE, AUTOMATION_DESTINATION, nextAutomationSlot,
  type AutomationInput, type AutomationJob, type AutomationRun,
} from "@/lib/workspace-model";
import { actions } from "@/lib/workspace-store";
import { ReportSchedules } from "./report-schedules";
import { Btn, Field, cx, inputCls, useWorkspace } from "./ui";

const SURFACE = "rounded-[14px] border border-[var(--d-line)] bg-[var(--d-surface)]";
const CHIP = "inline-flex max-w-full items-center gap-1.5 rounded-md border border-[var(--d-line)] bg-[var(--d-soft)] px-2 py-0.5 text-[12px] leading-snug text-[var(--d-ink)]";
const MUTED = "text-[var(--d-mute)]";
const ICON_BTN = "grid size-10 shrink-0 place-items-center rounded-lg text-[var(--d-mute)] transition-colors hover:bg-[var(--d-soft)] hover:text-[var(--d-ink)] focus-visible:outline-2 focus-visible:outline-[var(--d-agent)]";
const DENIED = "Hanya Pemilik yang dapat melakukan tindakan ini";
const NEW_JOB: AutomationInput = { name: "", cadence: "daily", time: "21:00", agent: "OPS", destination: "approval", prompt: "" };

const nextDate = new Intl.DateTimeFormat("id-ID", {
  timeZone: "Asia/Jakarta", weekday: "long", day: "numeric", month: "short",
});

function remaining(next: number, now: number) {
  const minutes = Math.max(1, Math.ceil((next - now) / 60_000));
  if (minutes < 60) return `dalam ${minutes} menit`;
  if (minutes < 1440) return `dalam ${Math.floor(minutes / 60)} jam`;
  return `dalam ${Math.floor(minutes / 1440)} hari`;
}

function JobStatus({ active }: { active: boolean }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-medium", active ? "bg-[var(--d-ok-bg)] text-[var(--d-ok)]" : "bg-[var(--d-soft-2)] text-[var(--d-mute)]")}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {active ? "Aktif" : "Dijeda"}
    </span>
  );
}

function Toggle({ job, locked, iconOnly = false }: { job: AutomationJob; locked: boolean; iconOnly?: boolean }) {
  const label = job.active ? "Jeda" : "Lanjutkan";
  const Icon = locked ? Lock : job.active ? Pause : Play;
  return (
    <button type="button" aria-label={`${label} ${job.name}${locked ? " (khusus Pemilik)" : ""}`} aria-disabled={locked || undefined} title={locked ? DENIED : label}
      onClick={() => actions.toggleAutomationStatus(job.id)}
      className={cx(ICON_BTN, !iconOnly && "inline-flex w-auto gap-1.5 px-2 text-[13px]")}>
      <Icon className="size-4" aria-hidden="true" />{iconOnly ? null : label}
    </button>
  );
}

function JobCard({ job, last, now, selected, locked, select }: {
  job: AutomationJob; last?: AutomationRun; now: number; selected: boolean; locked: boolean; select: () => void;
}) {
  const cadence = AUTOMATION_CADENCE[job.cadence];
  const next = job.active ? nextAutomationSlot(job, now) : null;
  return (
    <li className={cx(SURFACE, "flex min-w-0 overflow-hidden transition-colors", selected && "border-[var(--d-agent)]!")}>
      <button type="button" id={`select-${job.id}`} aria-controls={selected ? "automation-detail" : undefined} aria-expanded={selected}
        onClick={select} className="flex min-w-0 flex-1 items-stretch text-left transition-colors hover:bg-[var(--d-soft)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--d-agent)]">
        <span className="flex w-[92px] shrink-0 flex-col border-r border-[var(--d-line)] bg-[var(--d-soft)] text-center">
          <span className="flex flex-1 flex-col justify-center gap-0.5 p-1">
            <span className={cx("text-[11px] font-medium", MUTED)}>{cadence.days}</span>
            <span className="text-[18px] leading-tight font-semibold tabular-nums">{job.time} <span className={cx("text-[10px] font-medium", MUTED)}>WIB</span></span>
          </span>
          <span className="bg-[var(--d-soft-2)] px-1 py-1.5 text-[11px] font-medium text-[var(--d-ink)]">{cadence.label}</span>
        </span>
        <span className="flex min-w-0 flex-1 flex-col justify-center gap-2 px-3 py-3 sm:px-4">
          <span className="text-[14px] leading-snug font-semibold wrap-anywhere">{job.name}</span>
          <span className="flex flex-wrap items-center gap-1">
            <span className={CHIP}>{AUTOMATION_AGENT[job.agent]}</span>
            <ArrowRight className={cx("size-3 shrink-0", MUTED)} aria-hidden="true" />
            <span className={CHIP}>{AUTOMATION_DESTINATION[job.destination]}</span>
          </span>
          <span className={cx("text-[12px] wrap-anywhere", MUTED)}>{last ? `Terakhir jalan ${formatWib(last.at)}` : "Belum pernah jalan"}</span>
        </span>
        <span className="hidden shrink-0 flex-col items-end justify-center gap-1 py-3 sm:flex">
          <JobStatus active={job.active} />
          {next !== null ? <span className={cx("text-[12px] tabular-nums", MUTED)}>{remaining(next, now)}</span> : null}
        </span>
      </button>
      <div className="flex shrink-0 flex-col items-end justify-center gap-1 pr-2">
        <span className="sm:hidden"><JobStatus active={job.active} /></span>
        <Toggle job={job} locked={locked} iconOnly />
        {next !== null ? <span className={cx("text-[11px] tabular-nums sm:hidden", MUTED)}>{remaining(next, now)}</span> : null}
      </div>
    </li>
  );
}

function RunRow({ run }: { run: AutomationRun }) {
  const [open, setOpen] = useState(false);
  const Icon = run.draftIds.length ? FilePen : Check;
  const status = run.status === "drafted" ? "Draf PO dibuat" : run.status === "linked" ? "Draf PO terkait" : run.destination === "inbox" ? "Terkirim" : "Selesai";
  return (
    <li className="border-t border-[var(--d-line)] first:border-t-0">
      <button type="button" className="flex w-full items-center gap-2 rounded-lg px-3 py-3 text-left transition-colors hover:bg-[var(--d-soft)]"
        aria-expanded={open} aria-controls={`output-${run.id}`} onClick={() => setOpen((value) => !value)}>
        <Icon className="size-4 shrink-0 text-[var(--d-agent)]" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-medium">{status}</span>
          <time dateTime={new Date(run.at).toISOString()} className={cx("block text-[11.5px] tabular-nums", MUTED)}>{formatWib(run.at)}</time>
        </span>
        <span className={CHIP}>{run.slotKey ? "Terjadwal" : "Manual"}</span>
        {open ? <Minus className="size-4 shrink-0" aria-hidden="true" /> : <Plus className="size-4 shrink-0" aria-hidden="true" />}
      </button>
      <div id={`output-${run.id}`} inert={!open} className={cx("grid motion-safe:transition-[grid-template-rows,opacity] motion-safe:duration-200", open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
        <div className="min-h-0 overflow-hidden">
          <p className="px-3 pb-3 text-[13px] leading-relaxed wrap-anywhere text-[var(--d-ink)]">{run.summary}</p>
          {run.draftIds.map((id) => (
            <Link key={id} href={`/dashboard/approvals#${id}`} className="mx-3 mb-3 inline-flex items-center gap-1 text-[13px] font-medium text-[var(--d-agent)] hover:underline">
              <ClipboardCheck className="size-4" aria-hidden="true" /> {id}
            </Link>
          ))}
        </div>
      </div>
    </li>
  );
}

function Detail({ job, runs, now, locked, close, deliver }: {
  job: AutomationJob; runs: AutomationRun[]; now: number; locked: boolean; close: () => void; deliver: (run: AutomationRun) => void;
}) {
  const cadence = AUTOMATION_CADENCE[job.cadence];
  const next = nextAutomationSlot(job, now);
  const rows = [
    { label: "Kapan", value: `${cadence.days} · ${job.time} WIB`, next: job.active && next !== null ? `${nextDate.format(next)}, ${job.time} WIB · ${remaining(next, now)}` : null },
    { label: "Agen", value: AUTOMATION_AGENT[job.agent] },
    { label: "Kirim ke", value: AUTOMATION_DESTINATION[job.destination] },
    { label: "Instruksi", value: job.prompt },
  ];
  return (
    <aside id="automation-detail" tabIndex={-1} aria-labelledby="automation-detail-title"
      className={cx(SURFACE, "d-step-in flex min-w-0 scroll-mt-24 flex-col xl:sticky xl:top-20 xl:max-h-[calc(100dvh-7rem)]")}>
      <header className="flex items-start gap-2.5 border-b border-[var(--d-line)] p-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[var(--d-soft)] text-[var(--d-agent)]">
          <RefreshCw className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id="automation-detail-title" className="text-[15px] leading-snug font-semibold wrap-anywhere">{job.name}</h3>
          <div className="mt-1 flex flex-wrap items-center gap-x-1"><JobStatus active={job.active} /><Toggle job={job} locked={locked} /></div>
        </div>
        <button type="button" aria-label="Tutup detail" onClick={close} className={ICON_BTN}><X className="size-4" aria-hidden="true" /></button>
      </header>
      <div className="min-h-0 space-y-5 p-3 xl:overflow-y-auto">
        <dl className="divide-y divide-[var(--d-line)] rounded-[10px] border border-[var(--d-line)] bg-[var(--d-soft)]">
          {rows.map((row) => (
            <div key={row.label} className="px-3 py-2.5">
              <dt className={cx("text-[12px]", MUTED)}>{row.label}</dt>
              <dd className="mt-0.5 text-[13px] whitespace-pre-wrap wrap-anywhere">{row.value}</dd>
              {row.next ? <dd className={cx("text-[12px] tabular-nums", MUTED)}>{row.next}</dd> : null}
            </div>
          ))}
        </dl>
        <section aria-labelledby="automation-history-title">
          <h4 id="automation-history-title" className="mb-2 flex items-center gap-2 text-[14px] font-semibold">
            <History className={cx("size-4", MUTED)} aria-hidden="true" /> Riwayat eksekusi <span className={CHIP}>{runs.length}</span>
          </h4>
          {runs.length ? (
            <ul className="rounded-[10px] border border-[var(--d-line)]">{runs.map((run) => <RunRow key={run.id} run={run} />)}</ul>
          ) : <p className={cx("py-2 text-[13px]", MUTED)}>Belum ada eksekusi.</p>}
        </section>
      </div>
      <footer className="sticky bottom-0 z-10 rounded-b-[14px] border-t border-[var(--d-line)] bg-[var(--d-surface)] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <Btn variant={locked ? "secondary" : "primary"} className="w-full" icon={locked ? Lock : Play} title={locked ? DENIED : undefined}
          aria-disabled={locked || undefined} aria-label={locked ? "Jalankan Sekarang (khusus Pemilik)" : undefined}
          onClick={() => {
            const result = actions.triggerAutomationNow(job.id);
            if (result?.run) deliver(result.run);
          }}>
          Jalankan Sekarang <span className={cx("text-[12px]", locked ? MUTED : "opacity-75")}>(Trigger Now)</span>
        </Btn>
      </footer>
    </aside>
  );
}

function CreateDialog({ dialogRef }: { dialogRef: React.RefObject<HTMLDialogElement | null> }) {
  const [error, setError] = useState("");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form)) as AutomationInput;
    const result = actions.createAutomation(values);
    if (!result?.ok) {
      setError(result?.message ?? "Otomasi gagal disimpan.");
      return;
    }
    form.reset();
    dialogRef.current?.close();
  }

  return (
    <dialog ref={dialogRef} aria-labelledby="create-automation-title" onClose={() => setError("")}
      className="d-dialog max-h-[calc(100dvh-32px)] w-[min(480px,calc(100vw-32px))] overflow-y-auto rounded-[16px] border border-[var(--d-line)] bg-[var(--d-surface)] p-0 text-[var(--d-ink)]">
      <form onSubmit={submit} className="grid gap-4 p-4 sm:p-5">
        <h3 id="create-automation-title" className="flex items-center gap-2 text-[17px] font-semibold">
          <CalendarClock className="size-4" aria-hidden="true" /> Tambah otomasi
        </h3>
        <Field label="Nama otomasi">
          <input className={inputCls} name="name" required minLength={3} maxLength={100} placeholder="Cek stok susu oat jam 21.00" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Frekuensi"><select className={inputCls} name="cadence" defaultValue={NEW_JOB.cadence}>
            {Object.entries(AUTOMATION_CADENCE).map(([key, value]) => <option key={key} value={key}>{key === "weekdays" ? "Hari kerja (Sen–Jum)" : value.label}</option>)}
          </select></Field>
          <Field label="Jam WIB"><input className={inputCls} type="time" name="time" required min="07:00" max="23:00" defaultValue={NEW_JOB.time} /></Field>
        </div>
        <Field label="Agen divisi"><select className={inputCls} name="agent" defaultValue={NEW_JOB.agent}>
          {Object.entries(AUTOMATION_AGENT).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
        </select></Field>
        <Field label="Tujuan / kanal"><select className={inputCls} name="destination" defaultValue={NEW_JOB.destination}>
          {Object.entries(AUTOMATION_DESTINATION).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
        </select></Field>
        <Field label="Instruksi tugas">
          <textarea className={cx(inputCls, "h-auto py-2")} name="prompt" rows={3} maxLength={1000} required placeholder="Periksa stok untuk 50 Paket Wisuda harga Rp22.000." />
        </Field>
        {error ? <p role="alert" className="text-[13px] text-[var(--d-danger)]">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Btn onClick={() => dialogRef.current?.close()}>Batal</Btn>
          <Btn type="submit" variant="primary" icon={Plus}>Simpan otomasi</Btn>
        </div>
      </form>
    </dialog>
  );
}

function DeliveryToast({ run, close }: { run: AutomationRun; close: () => void }) {
  const draftId = run.draftIds[0];
  const inbox = run.destination === "inbox";
  const Icon = draftId ? ClipboardCheck : inbox ? Inbox : Check;
  const href = draftId ? `/dashboard/approvals#${draftId}` : inbox ? "/dashboard/chat" : null;
  const title = draftId ? AUTOMATION_DESTINATION.approval : inbox ? AUTOMATION_DESTINATION.inbox : "Otomasi selesai";
  return (
    <div className={cx(SURFACE, "d-step-in fixed inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 flex gap-3 p-3 shadow-xl shadow-black/30 sm:right-6 sm:left-auto sm:w-[370px]")}>
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[var(--d-soft)] text-[var(--d-agent)]"><Icon className="size-4" aria-hidden="true" /></span>
      <div className="min-w-0 flex-1">
        <div role="status" aria-live="polite">
          <p className="text-[14px] font-semibold">{title}</p>
          <p className={cx("mt-0.5 text-[12px] leading-relaxed wrap-anywhere", MUTED)}>{run.summary}</p>
        </div>
        {href ? <Link href={href} className="mt-1 inline-flex min-h-8 items-center gap-1 text-[13px] font-medium text-[var(--d-agent)] hover:underline">
          {draftId ? "Lihat draf PO" : "Buka Chat HQ"} <ArrowRight className="size-3.5" aria-hidden="true" />
        </Link> : null}
      </div>
      <button type="button" aria-label="Tutup pratinjau pengiriman" onClick={close} className={ICON_BTN}><X className="size-4" aria-hidden="true" /></button>
    </div>
  );
}

export function Automations() {
  const { ws, role } = useWorkspace();
  const simulation = <AutomationWorkspace key={ws.id + ws.createdAt} ws={ws} locked={role !== "OWNER"} />;
  return ws.presetKey === "custom" ? simulation : <ReportSchedules key={ws.id} simulation={simulation} />;
}

function AutomationWorkspace({ ws, locked }: { ws: ReturnType<typeof useWorkspace>["ws"]; locked: boolean }) {
  const [selected, setSelected] = useState<string | null>(ws.automations[0]?.id ?? null);
  const [toast, setToast] = useState<AutomationRun | null>(null);
  const [now, setNow] = useState(Date.now);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(interval);
  }, []);
  const job = ws.automations.find((item) => item.id === selected);
  const runs = [...ws.automationRuns].reverse();

  function select(id: string) {
    setSelected(id);
    requestAnimationFrame(() => {
      const detail = document.getElementById("automation-detail");
      detail?.focus({ preventScroll: true });
      if (!window.matchMedia("(min-width: 1280px)").matches) {
        detail?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
      }
    });
  }

  return (
    <div className="mx-auto min-w-0 max-w-[1320px] rounded-[18px] border border-transparent p-3 sm:p-5">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-[25px] font-semibold tracking-tight"><CalendarClock className="size-5 text-[var(--d-agent)]" aria-hidden="true" /> Otomasi (P1)</h2>
          <p className={cx("mt-1 max-w-[650px] text-[13.5px] leading-relaxed", MUTED)}>
            Jadwal cek stok, rekap margin, dan pengingat draf PO otomatis (WIB) — seluruh pembelian tetap lewat persetujuan HITL.
          </p>
          <p className={cx("mt-1 text-[12px] leading-relaxed", MUTED)}>Simulasi: jadwal berjalan hanya untuk usaha aktif saat dashboard terbuka dan Anda masuk sebagai Pemilik.</p>
        </div>
        <Btn variant={locked ? "secondary" : "primary"} icon={locked ? Lock : Plus} title={locked ? DENIED : undefined}
          aria-disabled={locked || undefined} aria-label={locked ? "Tambah otomasi (khusus Pemilik)" : undefined} onClick={() => {
          if (locked) actions.createAutomation(NEW_JOB);
          else dialog.current?.showModal();
        }}>Tambah otomasi</Btn>
      </header>
      {locked ? <p className="mb-3 flex items-center gap-2 text-[13px] text-[var(--d-warn)]"><Lock className="size-4 shrink-0" aria-hidden="true" /> {DENIED}.</p> : null}
      <div className={cx("grid items-start gap-4", job && "xl:grid-cols-[minmax(0,1fr)_minmax(330px,0.65fr)]")}>
        <section className="min-w-0" aria-label="Daftar otomasi">
          {ws.automations.length ? <ul className="grid gap-2.5">
            {ws.automations.map((item) => (
              <JobCard key={item.id} job={item} last={runs.find((run) => run.jobId === item.id)}
                now={now} selected={selected === item.id} locked={locked} select={() => select(item.id)} />
            ))}
          </ul> : <p className={cx(SURFACE, MUTED, "flex items-center gap-2 px-4 py-6 text-[14px]")}><CalendarClock className="size-4" aria-hidden="true" /> Belum ada otomasi.</p>}
        </section>
        {job ? <Detail key={job.id} job={job} runs={runs.filter((run) => run.jobId === job.id)} now={now} locked={locked}
          deliver={setToast} close={() => {
            setSelected(null);
            document.getElementById(`select-${job.id}`)?.focus();
          }} /> : null}
      </div>
      <CreateDialog dialogRef={dialog} />
      {toast ? <DeliveryToast key={toast.id} run={toast} close={() => setToast(null)} /> : null}
    </div>
  );
}
