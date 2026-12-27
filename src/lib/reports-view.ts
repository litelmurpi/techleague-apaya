import { periodLabel, type ProductSales, type SalesTotals } from "./analytics-view";
import type { BaseUnit } from "./umkm-engine";

/** Shapes of /api/automations and /api/reports, shared by the server and the pages. */
export type ReportType = "DAILY_REPORT" | "MONTHLY_REPORT";
export const REPORT_LABEL: Record<ReportType, string> = { DAILY_REPORT: "Laporan harian", MONTHLY_REPORT: "Laporan bulanan" };

export type Automation = {
  id: string;
  jobType: ReportType;
  /** HH:MM on the clock of the outlet. */
  runAt: string;
  timezone: string;
  enabled: boolean;
  version: number;
  nextDueAt: string | null;
  lastRunAt: string | null;
  lastResult: "REPORTED" | "NO_DATA" | null;
};

export type ReportMetrics = SalesTotals & {
  days: number;
  /** Days of the period on which the outlet was already recording sales. */
  observedDays: number;
  sourceKind: "actual" | "synthetic" | null;
  /** Most sold first. */
  products: ProductSales[];
};

export type Report = {
  id: string;
  jobType: ReportType;
  /** Local dates, the last day included. */
  period: { from: string; to: string };
  revision: number;
  trigger: "SCHEDULE" | "MANUAL" | "CORRECTION";
  metrics: ReportMetrics;
  /** Written by the AI job runner; null until then. */
  aiSummary: string | null;
  createdAt: string;
};

/** An item that ran low, from the event dispatcher. Quantities are those of the moment it was found. */
export type StockFinding = { id: string; name: string; unit: BaseUnit; available: number; requiredQty: number; openedAt: string; closedAt: string | null };

const MONTH = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", month: "long", year: "numeric" });
export const reportPeriodLabel = (jobType: ReportType, period: Report["period"]) =>
  jobType === "MONTHLY_REPORT" ? MONTH.format(Date.parse(period.from)) : periodLabel(period);
