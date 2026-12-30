/** What GET /api/inbox returns, newest first. OWNER only: it holds revenue and purchase totals. */
export type InboxItem = {
  id: string;
  kind: "STOCK" | "PO_DRAFT" | "REPORT" | "TASK" | "AUTOMATION";
  title: string;
  detail: string;
  /** OPEN = waits for the owner, INFO = good to know. */
  status: "OPEN" | "INFO";
  createdAt: string;
  /** Arrived after the owner last opened the inbox. */
  isNew: boolean;
  /** Written by the AI job runner; null until then. */
  aiSummary: string | null;
  resultRefs: { entityType: "stock_episode" | "po_draft" | "report" | "staff_task" | "custom_automation_run"; id: string }[];
};
