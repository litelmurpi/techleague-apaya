import { describe, expect, it } from "vitest";
import { denganIngatan } from "./chat-hq";
import { pakaiDataOri } from "./data-ori";
import { approveDraft, presetKedaiKopiSenja, recordEvaluation, runPlanFromChat, type Penjualan, type Workspace } from "./mesin/workspace-model";
import { HARI } from "./penjualan";
import { ID_PRAKIRAAN, prakiraan, siapkanBelanja } from "./prakiraan";

const now = Date.parse("2026-12-28T05:00:00Z"), pemilik = { role: "OWNER" as const, now };
const kosong = () => ({ ...pakaiDataOri(presetKedaiKopiSenja(now), now), sales: [] as Penjualan[], drafts: [], plans: [], purchaseOrders: [] }) as Workspace;
const jual = (hari: number, qty: number, batal = false): Penjualan => ({ id: `j${hari}-${qty}`, at: now - hari * HARI, kasir: "STAFF", baris: [{ offerId: "kopi-susu-senja", nama: "Kopi Susu Senja", qty, hargaIdr: 18000, modalIdr: 6000 }], ...(batal ? { batalAt: now } : {}) });

describe("prakiraan", () => {
  it("menunggu 7 hari penjualan yang sudah tutup, tanpa menghitung hari ini dan transaksi batal", () => {
    const ws = kosong(); ws.sales = [0, 1, 2, 3, 4, 5, 6].map((h) => jual(h, 5)); ws.sales.push(jual(7, 5, true));
    expect(prakiraan(ws, now)).toMatchObject({ siap: false, hariData: 6, menu: [] });
    ws.sales.push(jual(7, 5));
    expect(prakiraan(ws, now)).toMatchObject({ siap: true, porsi: 35, dari: "2026-12-28", sampai: "2027-01-03" });
  });
  it("memakai rata-rata hari yang sama dan mengurangi yang sudah terjual hari ini", () => {
    const ws = kosong(); ws.sales = Array.from({ length: 14 }, (_, i) => jual(i + 1, (i + 1) % 7 === 0 ? 12 : 2));
    const p = prakiraan(ws, now);
    expect(p.harian.map((h) => h.porsi)).toEqual([12, 2, 2, 2, 2, 2, 2]);
    ws.items.find((b) => b.id === "susu")!.stock = 0;
    const perlu = () => prakiraan(ws, now).kurang.find((k) => k.itemId === "susu")!.perlu;
    expect(perlu()).toBe(24 * 120);
    ws.sales.push(jual(0, 12));
    expect(perlu()).toBe(12 * 120);
  });
  it("menyiapkan belanja yang tetap menunggu Pemilik, dan tidak menggandakannya", () => {
    const ws = kosong(); ws.sales = Array.from({ length: 14 }, (_, i) => jual(i + 1, 10)); ws.items.find((b) => b.id === "susu")!.stock = 1000;
    ws.policy = { ...ws.policy, spendingLimitIdr: null };
    expect(siapkanBelanja(ws, { role: "STAFF", now }).result.status).toBe(403);
    const a = siapkanBelanja(ws, pemilik).ws, draf = a.drafts.filter((d) => d.status === "PENDING");
    expect(draf.flatMap((d) => d.items).find((i) => i.itemId === "susu")!.shortage).toBe(7400);
    expect(a.purchaseOrders).toHaveLength(0);
    expect(prakiraan(a, now).kurang.every((k) => k.draftId || !k.supplier)).toBe(true);
    const b = siapkanBelanja(a, pemilik).ws;
    expect(b.drafts.filter((d) => d.status === "PENDING")).toHaveLength(draf.length);
    let c = b;
    for (const d of b.drafts.filter((x) => x.status === "PENDING")) { const r = approveDraft(c, d.id, { role: "OWNER", idempotencyKey: d.id, now }); expect(r.result.status).toBe(201); c = r.ws; }
    // Barang yang sedang dikirim ikut dihitung, jadi tidak dipesan lagi.
    expect(prakiraan(c, now).kurang.filter((k) => k.supplier)).toEqual([]);
    expect(c.plans.every((p) => p.offerId === ID_PRAKIRAAN && p.automationId)).toBe(true);
  });
  it("menandai drafnya perlu dihitung ulang saat stoknya berubah", () => {
    const ws = kosong(); ws.sales = Array.from({ length: 14 }, (_, i) => jual(i + 1, 10)); ws.items.find((b) => b.id === "susu")!.stock = 1000; ws.policy = { ...ws.policy, spendingLimitIdr: null };
    const a = siapkanBelanja(ws, pemilik).ws; a.items.find((b) => b.id === "susu")!.stock = 500;
    const d = a.drafts.find((x) => x.items.some((i) => i.itemId === "susu"))!;
    expect(approveDraft(a, d.id, { role: "OWNER", idempotencyKey: "x", now }).result.status).toBe(409);
  });
});

describe("hasil promo lama di jawaban HQ", () => {
  const minta = (ws: Workspace, targetQty: number, t = now) => denganIngatan(ws, runPlanFromChat(ws, { offerId: "paket-wisuda", targetQty, priceIdr: 22000, budgetIdr: null }, "x", { role: "OWNER", now: t }));
  const ingatan = (ws: Workspace) => ws.chat.at(-1)!.cards?.find((c) => c.type === "ingatan");
  it("muncul hanya kalau menu itu pernah punya hasil", () => {
    const a = minta(kosong(), 10); expect(ingatan(a)).toBeUndefined();
    const b = recordEvaluation(a, a.plans[0].id, 4, pemilik); expect(b.result.ok).toBe(true);
    expect(ingatan(minta(b.ws, 20, now + 1000))).toMatchObject({ terjual: 4, target: 10, saranQty: 4 });
    expect(ingatan(minta(recordEvaluation(a, a.plans[0].id, 9, pemilik).ws, 20, now + 1000))).toMatchObject({ terjual: 9, target: 10, saranQty: null });
  });
});
