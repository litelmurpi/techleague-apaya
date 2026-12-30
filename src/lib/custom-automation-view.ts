/** Shapes of /api/custom-automations: the recurring tasks an owner makes, next to the fixed report schedules. */
export const AUTOMATION_KINDS = ["REPORT", "STOCK", "MARGIN", "DRAFTS", "NOTE"] as const;
/** REPORT = sales, STOCK = stock check that prepares PO drafts, MARGIN = margin of a menu, DRAFTS = undecided drafts, NOTE = a reminder. */
export type AutomationKind = (typeof AUTOMATION_KINDS)[number];

/** Every day, Monday to Friday, on Monday, or on the 1st. */
export const CADENCES = ["daily", "weekdays", "weekly", "monthly"] as const;
export type Cadence = (typeof CADENCES)[number];

export type CustomAutomation = {
  id: string;
  kind: AutomationKind;
  name: string;
  cadence: Cadence;
  /** 0 = Sunday to 6. When set, these days replace those of the cadence. */
  days: number[] | null;
  /** HH:MM on the clock of the outlet, 07:00 to 23:00. */
  time: string;
  timezone: string;
  /** STOCK and MARGIN. null when the menu was removed. */
  offerId: string | null;
  /** STOCK only. */
  targetQty: number | null;
  /** STOCK and MARGIN. */
  priceIdr: number | null;
  /** NOTE only. */
  note: string | null;
  enabled: boolean;
  version: number;
  nextDueAt: string | null;
  createdAt: string;
};

export type AutomationRun = {
  id: string;
  automationId: string;
  trigger: "SCHEDULE" | "MANUAL";
  /** The scheduled moment; null for a run by hand. */
  slotAt: string | null;
  /** DRAFTED = made PO drafts, LINKED = the goods are already in a draft or on order, SENT = anything else. */
  status: "SENT" | "DRAFTED" | "LINKED";
  summary: string;
  draftIds: string[];
  createdAt: string;
};
