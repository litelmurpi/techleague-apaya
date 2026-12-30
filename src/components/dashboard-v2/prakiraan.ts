// Prakiraan penjualan 7 hari dan belanja yang mengikutinya. Fungsi murni di atas Workspace.
// Di server angkanya datang dari createForecastRunner (src/lib/ai/forecast.ts): mulai sehari setelah hari terakhir yang sudah tutup,
// minimal 7 hari data. Di sini memakai rata-rata per nama hari dari 28 hari terakhir.
import { buildSourceSnapshot, calculateStockAndPoDrafts, evaluateMargin, type BaseUnit, type CatalogOffer } from "./mesin/umkm-engine";
import { appendPoDrafts, effectivePolicy, supersedeOpenPlans, type ActionResult, type PromoPlan, type Role, type Workspace } from "./mesin/workspace-model";
import { drafTerbuka } from "./belanja-model";
import { pesananTerbuka } from "./operasional";
import { HARI, gagal, pakaiBahan, tgl } from "./penjualan";

export const MIN_HARI = 7;
const DASAR_HARI = 28, KE_DEPAN = 7;
export const ID_PRAKIRAAN = "prakiraan-7";

export type BahanKurang = { itemId: string; nama: string; unit: BaseUnit; perlu: number; kurang: number; supplier: boolean; draftId?: string };
export type Prakiraan = {
  dari: string; sampai: string;
  /** Hari yang punya penjualan dan sudah tutup, paling banyak 28 hari ke belakang. */
  hariData: number; siap: boolean;
  porsi: number; omzet: number;
  harian: { at: string; porsi: number }[];
  menu: { id: string; nama: string; porsi: number; lalu: number }[];
  kurang: BahanKurang[];
};

export function prakiraan(ws: Workspace, now: number): Prakiraan {
  const ini = tgl(now), mulai = tgl(now - DASAR_HARI * HARI), pekanLalu = tgl(now - 7 * HARI);
  const hariKe = Array.from({ length: KE_DEPAN }, (_, i) => tgl(now + i * HARI));
  const nomorHari = (t: string) => new Date(t).getUTCDay();
  const perHari = new Map<string, Map<string, number>>(), terjualIni: Record<string, number> = {};
  for (const s of ws.sales ?? []) {
    const t = tgl(s.at);
    if (s.batalAt || t < mulai || t > ini) continue;
    for (const b of s.baris) {
      if (t === ini) { terjualIni[b.offerId] = (terjualIni[b.offerId] ?? 0) + b.qty; continue; }
      const h = perHari.get(t) ?? new Map<string, number>();
      h.set(b.offerId, (h.get(b.offerId) ?? 0) + b.qty); perHari.set(t, h);
    }
  }
  const data = [...perHari], hariData = data.length, siap = hariData >= MIN_HARI;
  const kosong: Prakiraan = { dari: hariKe[0], sampai: hariKe.at(-1)!, hariData, siap, porsi: 0, omzet: 0, harian: [], menu: [], kurang: [] };
  if (!siap) return kosong;

  const rata = (hari: typeof data, id: string) => hari.reduce((n, [, h]) => n + (h.get(id) ?? 0), 0) / hari.length;
  // Hari yang belum pernah tercatat: dianggap libur bila catatannya sudah dua pekan, selain itu memakai rata-rata semua hari.
  const duga = (id: string, t: string) => { const sama = data.filter(([d]) => nomorHari(d) === nomorHari(t)); return sama.length ? rata(sama, id) : hariData >= 12 ? 0 : rata(data, id); };
  const aktif = ws.offers.filter((o) => o.active !== false).map((o) => ({ o, hari: hariKe.map((t) => duga(o.id, t)) }));
  const jumlah = (n: number[]) => n.reduce((a, b) => a + b, 0);
  const menu = aktif.map(({ o, hari }) => ({ id: o.id, nama: o.name, porsi: Math.round(jumlah(hari)), lalu: data.filter(([t]) => t >= pekanLalu).reduce((n, [, h]) => n + (h.get(o.id) ?? 0), 0) })).filter((m) => m.porsi > 0).sort((a, b) => b.porsi - a.porsi);

  // Yang sudah terjual hari ini sudah memotong stok, jadi tidak dihitung lagi.
  const butuh = pakaiBahan(ws, Object.fromEntries(aktif.map(({ o, hari }) => [o.id, Math.max(0, hari[0] - (terjualIni[o.id] ?? 0)) + jumlah(hari.slice(1))])));
  const datang = new Map<string, number>();
  for (const b of pesananTerbuka(ws).flatMap((p) => p.baris)) datang.set(b.itemId, (datang.get(b.itemId) ?? 0) + b.sisa);
  const draf = drafTerbuka(ws);
  const kurang = ws.items.flatMap((b): BahanKurang[] => {
    const perlu = Math.ceil((butuh.get(b.id) ?? 0) - (datang.get(b.id) ?? 0) - 1e-6);
    if (b.stock === null || perlu <= b.stock) return [];
    return [{ itemId: b.id, nama: b.name, unit: b.baseUnit, perlu, kurang: Math.ceil(perlu - b.stock), supplier: ws.quotes.some((q) => q.itemId === b.id && q.isActive), draftId: draf.find((d) => [...d.items, ...d.unsourced].some((i) => i.itemId === b.id))?.id }];
  });
  return {
    ...kosong, menu, kurang,
    porsi: Math.round(jumlah(aktif.flatMap((x) => x.hari))),
    omzet: Math.round(jumlah(aktif.map(({ o, hari }) => jumlah(hari) * (o.priceIdr ?? 0)))),
    harian: hariKe.map((at, i) => ({ at, porsi: Math.round(jumlah(aktif.map((x) => x.hari[i]))) })),
  };
}

/** Satu draf per supplier untuk bahan yang bakal kurang. Tetap menunggu keputusan Pemilik; tidak ada yang langsung dibeli. */
export function siapkanBelanja(input: Workspace, { role, now }: { role: Role; now: number }): { ws: Workspace; result: ActionResult } {
  if (role !== "OWNER") return gagal(input, "Hanya Pemilik yang bisa menyiapkan belanja.", 403);
  const ws = structuredClone(input), id = `plan-${++ws.seq}`;
  // Draf prakiraan yang lama ditutup dulu, supaya bahannya tidak dibeli dua kali.
  supersedeOpenPlans(ws, ID_PRAKIRAAN, id, now);
  const beli = prakiraan(ws, now).kurang.filter((k) => k.supplier && !k.draftId);
  if (!beli.length) return { ws, result: { ok: true, status: 200, message: "Tidak ada bahan yang perlu dibeli." } };
  const daftar: CatalogOffer = { id: ID_PRAKIRAAN, name: "stok 7 hari", priceIdr: null, isBundle: false, components: beli.map((k) => ({ itemId: k.itemId, qty: k.perlu })) };
  const policy = effectivePolicy(ws, null);
  const stock = calculateStockAndPoDrafts({ offer: daftar, items: ws.items, quotes: ws.quotes, targetQty: 1, policy });
  const plan: PromoPlan = {
    id, automationId: ID_PRAKIRAAN, prakiraan: daftar, version: ws.plans.filter((p) => p.offerId === ID_PRAKIRAAN).length + 1, offerId: ID_PRAKIRAAN, offerName: daftar.name,
    targetQty: 1, priceIdr: 0, hppIdr: 0, hppLines: [], margin: evaluateMargin(1, 0, 0), stock, budgetIdr: null,
    status: stock.drafts.some((d) => d.status === "BLOCKED") ? "BLOCKED" : "AWAITING_APPROVAL", draftIds: [], posterId: null, createdAt: now,
  };
  ws.plans.push(plan);
  appendPoDrafts(ws, plan, stock, buildSourceSnapshot(daftar, ws.items, ws.quotes, policy), now);
  return { ws, result: { ok: true, status: 201, message: "Belanja disiapkan." } };
}
