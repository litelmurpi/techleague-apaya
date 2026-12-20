"use client";

import type { ComponentProps, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import type { DraftStatus } from "@/lib/umkm-engine";
import type { AgentKey } from "@/lib/workspace-model";
import { useActiveWorkspace } from "@/lib/workspace-store";

/** The shell renders pages only after the session loaded, so this is never null inside /dashboard. */
export function useWorkspace() {
  const v = useActiveWorkspace();
  if (!v) throw new Error("Workspace belum dimuat");
  return v;
}

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

export function Panel({ className, children, ...rest }: ComponentProps<"section">) {
  return (
    <section className={cx("rounded-[var(--hq-radius-panel)] border border-[var(--d-line)] bg-[var(--d-surface)]", className)} {...rest}>
      {children}
    </section>
  );
}

export function PanelHead({ icon: Icon, title, meta, action }: { icon: LucideIcon; title: string; meta?: ReactNode; action?: ReactNode }) {
  return (
    <header className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--d-line)] px-4 py-2.5">
      <h2 className="flex items-center gap-2 text-[14px] font-semibold">
        <Icon className="size-4 text-[var(--d-mute)]" aria-hidden="true" />
        {title}
      </h2>
      {meta ? <span className="text-[13px] text-[var(--d-mute)]">{meta}</span> : null}
      {action ? <div className="ml-auto flex items-center gap-2">{action}</div> : null}
    </header>
  );
}

type BtnVariant = "primary" | "secondary" | "ghost" | "danger" | "agent";
const BTN: Record<BtnVariant, string> = {
  primary: "bg-[var(--d-ink)] text-[var(--d-on-ink)] hover:bg-[var(--d-ink-hover)] disabled:bg-[var(--d-ink-disabled)]",
  secondary: "border border-[var(--d-line-strong)] bg-[var(--d-surface)] text-[var(--d-ink)] hover:bg-[var(--d-soft)] disabled:text-[var(--d-faint)]",
  ghost: "text-[var(--d-ink)] hover:bg-[var(--d-soft)] disabled:text-[var(--d-faint)]",
  danger: "border border-[var(--d-danger-line)] bg-[var(--d-surface)] text-[var(--d-danger)] hover:bg-[var(--d-danger-bg)] disabled:text-[var(--d-faint)]",
  agent: "bg-[var(--d-agent-solid)] text-white hover:bg-[var(--d-agent-solid-hover)] disabled:opacity-50",
};

export function Btn({
  variant = "secondary",
  size = "md",
  icon: Icon,
  className,
  children,
  ...rest
}: ComponentProps<"button"> & { variant?: BtnVariant; size?: "sm" | "md"; icon?: LucideIcon }) {
  return (
    <button
      type="button"
      className={cx(
        "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[var(--hq-radius-control)] font-medium transition-[background-color,color,transform] duration-150 active:translate-y-px disabled:cursor-not-allowed disabled:active:translate-y-0",
        size === "sm" ? "h-[var(--hq-control-height-sm)] px-2.5 text-[13px]" : "h-[var(--hq-control-height)] px-3.5 text-[14px]",
        BTN[variant],
        className
      )}
      {...rest}
    >
      {Icon ? <Icon className="size-4" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

const STATUS_STYLE: Record<string, string> = {
  PENDING: "bg-[var(--d-warn-bg)] text-[var(--d-warn)]",
  BLOCKED: "bg-[var(--d-danger-bg)] text-[var(--d-danger)]",
  STALE: "bg-[var(--d-stale-bg)] text-[var(--d-stale)]",
  REJECTED: "bg-[var(--d-soft)] text-[var(--d-danger)]",
  SUPERSEDED: "bg-[var(--d-soft)] text-[var(--d-mute)]",
  EXECUTED: "bg-[var(--d-ok-bg)] text-[var(--d-ok)]",
  CURRENT: "bg-[var(--d-ok-bg)] text-[var(--d-ok)]",
  OUTDATED: "bg-[var(--d-soft)] text-[var(--d-mute)]",
  READY: "bg-[var(--d-ok-bg)] text-[var(--d-ok)]",
  AWAITING_PRICE: "bg-[var(--d-warn-bg)] text-[var(--d-warn)]",
  AWAITING_APPROVAL: "bg-[var(--d-warn-bg)] text-[var(--d-warn)]",
  OK: "bg-[var(--d-ok-bg)] text-[var(--d-ok)]",
  DENIED: "bg-[var(--d-danger-bg)] text-[var(--d-danger)]",
  CONFLICT: "bg-[var(--d-stale-bg)] text-[var(--d-stale)]",
};

export const PLAN_STATUS_LABEL: Record<string, string> = {
  AWAITING_PRICE: "Menunggu harga",
  READY: "Siap jalan",
  AWAITING_APPROVAL: "Menunggu persetujuan",
  BLOCKED: "BLOCKED",
  EXECUTED: "EXECUTED",
  SUPERSEDED: "SUPERSEDED",
};

export function StatusBadge({ status, label }: { status: DraftStatus | string; label?: string }) {
  return (
    <span className={cx("inline-flex h-6 items-center rounded-md px-2 font-mono text-[11.5px] font-medium tracking-wide", STATUS_STYLE[status] ?? "bg-[var(--d-soft)] text-[var(--d-mute)]")}>
      {label ?? status}
    </span>
  );
}

export const AGENT_META: Record<AgentKey, { label: string; color: string }> = {
  HQ: { label: "HQ", color: "var(--d-agent-hq)" },
  FINANCE: { label: "Finance", color: "var(--d-agent-finance)" },
  OPS: { label: "Ops", color: "var(--d-agent-ops)" },
  CREATIVE: { label: "Creative", color: "var(--d-agent-creative)" },
};

export function AgentChip({ agent }: { agent: AgentKey }) {
  const m = AGENT_META[agent];
  return (
    <span className="inline-flex h-6 items-center gap-1.5 rounded-md border border-[var(--d-line)] bg-[var(--d-surface)] px-2 text-[12px] font-medium">
      <span className="size-1.5 rounded-full" style={{ background: m.color }} aria-hidden="true" />
      {m.label}
    </span>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-[13px] font-medium">
      <span>{label}</span>
      {children}
      {hint ? <span className="text-[12px] font-normal text-[var(--d-mute)]">{hint}</span> : null}
    </label>
  );
}

export const inputCls =
  "h-[var(--hq-control-height)] w-full min-w-0 rounded-[var(--hq-radius-control)] border border-[var(--d-line-strong)] bg-[var(--d-surface)] px-3 text-[15px] tabular-nums text-[var(--d-ink)] outline-none transition-[border-color,box-shadow] placeholder:text-[var(--d-faint)] focus:border-[var(--d-agent)] focus:shadow-[0_0_0_3px_var(--d-focus-ring)] disabled:bg-[var(--d-soft)] disabled:text-[var(--d-mute)]";

export function Empty({ icon: Icon, title, action }: { icon: LucideIcon; title: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
      <span className="grid size-10 place-items-center rounded-full bg-[var(--d-soft)]">
        <Icon className="size-5 text-[var(--d-mute)]" aria-hidden="true" />
      </span>
      <p className="max-w-sm text-[14px] text-[var(--d-mute)]">{title}</p>
      {action}
    </div>
  );
}

export function Meter({ value, max, tone = "ink", label }: { value: number; max: number; tone?: "ink" | "warn" | "danger" | "ok"; label: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  const color = { ink: "var(--d-ink)", warn: "var(--d-warn)", danger: "var(--d-danger)", ok: "var(--d-ok)" }[tone];
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--d-soft-2)]">
      <div className="h-full rounded-full transition-[width] duration-500 ease-out" style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

export const thCls = "px-3 py-2 text-left text-[12px] font-medium text-[var(--d-mute)] whitespace-nowrap";
export const tdCls = "px-3 py-2.5 align-top text-[14px]";
export const numCls = "text-right tabular-nums whitespace-nowrap";
