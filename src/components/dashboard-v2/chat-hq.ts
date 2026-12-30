// Aturan rencana di Chat HQ, sama dengan src/server/hq-chat.ts: rencana yang masih terbuka hanya diganti kalau Pemilik memilihnya.
import { formatRupiah } from "./mesin/umkm-engine";
import { priceChoiceText, runHq, runPlanFromChat, type AgentKey, type OpenPlan, type Role, type Workspace } from "./mesin/workspace-model";
import { tanyaData } from "./tanya-pemilik";

type Aktor = { role: Role; now: number };
export type PilihanHarga = { offerId: string; offerName: string; targetQty: number; priceIdr: number; budgetIdr: number | null; replaces?: OpenPlan | null };

/** Rencana terbaru untuk menu ini yang masih bisa diputuskan. */
export function rencanaTerbuka(ws: Workspace, offerId: string): OpenPlan | null {
  const p = ws.plans.filter((x) => x.offerId === offerId && !x.automationId && !["EXECUTED", "SUPERSEDED", "REJECTED"].includes(x.status) && !ws.evaluations.some((e) => e.planId === x.id)).at(-1);
  return p ? { planId: p.id, version: p.version, targetQty: p.targetQty, priceIdr: p.priceIdr } : null;
}

/** Hasil promo terakhir untuk menu yang sama, supaya Pemilik tahu dasar sarannya. */
export function denganIngatan(awal: Workspace, akhir: Workspace): Workspace {
  const m = akhir.chat.at(-1);
  if (akhir === awal || m?.role !== "agent") return akhir;
  const baru = akhir.plans.length > awal.plans.length ? akhir.plans.at(-1) : undefined, kartu = m.cards?.find((c) => c.type === "pricing" || c.type === "replace");
  const minta = baru ?? kartu, ev = minta && awal.evaluations.findLast((e) => awal.plans.find((p) => p.id === e.planId)?.offerId === minta.offerId);
  if (!minta || !ev) return akhir;
  const saranQty = ev.achievementPct < 80 && ev.actualUnitsSold > 0 && minta.targetQty > ev.actualUnitsSold ? ev.actualUnitsSold : null;
  return { ...akhir, chat: [...akhir.chat.slice(0, -1), { ...m, cards: [{ type: "ingatan", terjual: ev.actualUnitsSold, target: ev.targetQty, saranQty }, ...(m.cards ?? [])] }] };
}

/** Rencana baru hanya disimpan bila lolos dan tidak menimpa yang lama; selain itu yang bertambah hanya percakapannya. */
export const tanyaHq = (ws: Workspace, teks: string, route: AgentKey, aktor: Aktor): Workspace => (aktor.role === "OWNER" ? tanyaData(ws, teks, route, aktor.now) : null) ?? denganIngatan(ws, jawabHq(ws, teks, route, aktor));
function jawabHq(ws: Workspace, teks: string, route: AgentKey, aktor: Aktor): Workspace {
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
