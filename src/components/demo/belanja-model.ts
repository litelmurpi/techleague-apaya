// Pilihan dan nama belanja (draf PO), dipakai tampilan dan mesin operasional.
import type { PoDraft, Workspace } from "./mesin/workspace-model";

const URUT: Record<string, number> = { PENDING: 0, STALE: 1, BLOCKED: 2 };
export const terbuka = (d: PoDraft) => d.status in URUT;
export const drafTerbuka = (ws: Workspace) => ws.drafts.filter(terbuka).sort((a, b) => URUT[a.status] - URUT[b.status] || b.createdAt - a.createdAt);
export const bahan = (d: PoDraft) => [...d.items.map((i) => i.itemName), ...d.unsourced.map((u) => u.itemName)].join(", ");
