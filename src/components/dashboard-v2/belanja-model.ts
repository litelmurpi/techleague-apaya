// Pilihan dan nama belanja (draf PO), dipakai tampilan dan mesin operasional.
import type { OpenPlan, PoDraft, Workspace } from "./kedai";

const URUT: Record<string, number> = { PENDING: 0, STALE: 1, BLOCKED: 2 };
export const terbuka = (d: PoDraft) => d.status in URUT;
export const drafTerbuka = (ws: Workspace) => ws.drafts.filter(terbuka).sort((a, b) => URUT[a.status] - URUT[b.status] || b.createdAt - a.createdAt);
export const bahan = (d: PoDraft) => [...d.items.map((i) => i.itemName), ...d.unsourced.map((u) => u.itemName)].join(", ");

/** Rencana terbaru untuk menu ini yang masih bisa diputuskan. Aturannya sama dengan src/server/hq-chat.ts. */
export function rencanaTerbuka(ws: Pick<Workspace, "plans" | "evaluations">, offerId: string): OpenPlan | null {
  const p = ws.plans.filter((x) => x.offerId === offerId && !["EXECUTED", "SUPERSEDED", "REJECTED"].includes(x.status) && !ws.evaluations.some((e) => e.planId === x.id)).at(-1);
  return p ? { planId: p.id, version: p.version, targetQty: p.targetQty, priceIdr: p.priceIdr } : null;
}

/** Angka yang diketik orang Indonesia: koma untuk desimal. */
export const keAngka = (s: string) => Number(s.replace(",", "."));
export const keTeks = (n: number) => String(Math.round(n * 1000) / 1000).replace(".", ",");
