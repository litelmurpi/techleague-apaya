"use client";

import type { ComponentProps, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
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
