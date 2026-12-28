// Aturan rencana di Chat HQ, sama dengan src/server/hq-chat.ts: rencana yang masih terbuka hanya diganti kalau Pemilik memilihnya.
import { formatRupiah } from "./mesin/umkm-engine";
import { priceChoiceText, runHq, runPlanFromChat, type AgentKey, type OpenPlan, type Role, type Workspace } from "./mesin/workspace-model";

type Aktor = { role: Role; now: number };
export type PilihanHarga = { offerId: string; offerName: string; targetQty: number; priceIdr: number; budgetIdr: number | null; replaces?: OpenPlan | null };

/** Rencana terbaru untuk menu ini yang masih bisa diputuskan. */
export function rencanaTerbuka(ws: Workspace, offerId: string): OpenPlan | null {
  const p = ws.plans.filter((x) => x.offerId === offerId && !x.automationId && !["EXECUTED", "SUPERSEDED", "REJECTED"].includes(x.status) && !ws.evaluations.some((e) => e.planId === x.id)).at(-1);
  return p ? { planId: p.id, version: p.version, targetQty: p.targetQty, priceIdr: p.priceIdr } : null;
}

/** Rencana baru hanya disimpan bila lolos dan tidak menimpa yang lama; selain itu yang bertambah hanya percakapannya. */
export function tanyaHq(ws: Workspace, teks: string, route: AgentKey, aktor: Aktor): Workspace {
  const h = runHq(ws, teks, route, aktor);
  const usul = h.plans.length > ws.plans.length ? h.plans.at(-1) : undefined;
  if (!usul) return h;
  const lama = rencanaTerbuka(ws, usul.offerId), balasan = h.chat.at(-1)!;
  if (usul.posterId && !lama) return h;
  const { offerId, offerName, targetQty, priceIdr, budgetIdr } = usul;
  const pesan = usul.posterId && lama ? {
    ...balasan,
    status: "AWAITING_INPUT" as const,
    text: `${targetQty} ${offerName} di harga ${formatRupiah(priceIdr)} aman, tetapi belum kusimpan. Masih ada rencana ${lama.targetQty} ${offerName} di harga ${formatRupiah(lama.priceIdr)}. Mau diganti?`,
    steps: balasan.steps?.filter((s) => s.tool !== "prepare_po_draft" && s.tool !== "generate_promo_poster"),
    cards: [...(balasan.cards ?? []).filter((c) => c.type !== "approval" && c.type !== "poster"), { type: "replace" as const, offerId, offerName, targetQty, priceIdr, budgetIdr, replaces: lama }],
  } : { ...balasan, cards: balasan.cards?.map((c) => (c.type === "pricing" ? { ...c, replaces: lama } : c)) };
  return { ...ws, seq: h.seq, audit: h.audit, chat: [...h.chat.slice(0, -1), pesan] };
}

export const pilihHargaHq = (ws: Workspace, p: PilihanHarga, aktor: Aktor): Workspace =>
  runPlanFromChat(ws, { offerId: p.offerId, targetQty: p.targetQty, priceIdr: p.priceIdr, budgetIdr: p.budgetIdr }, priceChoiceText(p.priceIdr, p.targetQty, p.offerName, p.replaces), aktor);
