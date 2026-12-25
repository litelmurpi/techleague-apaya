import type { BaseUnit } from "./umkm-engine";

/** What GET /api/tasks returns. Quantities only: STAFF reads it too, so no cost or supplier belongs here. */
export type StaffTask = {
  id: string;
  title: string;
  status: "OPEN" | "DONE";
  version: number;
  /** Always null for now: a task is for everyone who works at the outlet. */
  assignedActorId: string | null;
  /** OPS = made by the stock watch, OWNER = written by the owner. */
  createdFrom: "OPS" | "OWNER";
  sourceRef: { entityType: "stock_episode"; id: string } | null;
  /** The item to check, with the stock on record now. */
  item: { itemId: string; name: string; unit: BaseUnit; available: number | null } | null;
  createdAt: string;
  note: string | null;
  /** What the staff member counted, and the stock on record at that moment, in the unit of the item. */
  observedQty: number | null;
  recordedQty: number | null;
  completedAt: string | null;
  completedBy: string | null;
};
