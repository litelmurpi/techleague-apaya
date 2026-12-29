import { describe, expect, it } from "vitest";
import type { SalesAnalytics } from "@/lib/analytics-view";
import { arah } from "./grafik";
import { hasilHitung, keRingkas, stokStaf, susun, type BarisMutasi, type Mentah, type Sesi } from "./kedai";
import { rentang, sisaPorsi } from "./penjualan";
import { deret, kartuAngka } from "./ringkasan-data";

const sesi = (role: "OWNER" | "STAFF"): Sesi => ({
  actor: { role, userId: "u" }, isDemo: true, account: null, workspace: { name: "Kedai", presetKey: "kedai-kopi-senja", expiresAt: null }, ownBusiness: null, outlet: { id: "o", name: "Pusat", businessType: "FNB" },
});
const menu = [{ id: "m1", name: "Kopi", isBundle: false, priceIdr: 20000, active: true, version: 3, components: [{ itemId: "b1", qty: 200, unit: "ml" }], maxQty: 5, unavailableReason: null }] as unknown as Mentah["menu"]["items"];
const mutasi = (at: string, kind = "ADJUSTMENT") => ({ movementId: at, itemId: "b1", name: "Susu", unit: "ml", kind, delta: -5, balanceAfter: 995, reason: null, createdAt: at }) as Mentah["mutasi"]["items"][number];

describe("susun", () => {
  it("untuk Staf tidak mengarang biaya, batas, atau supplier", () => {
    const ws = susun(sesi("STAFF"), { stok: { items: [{ itemId: "b1", name: "Susu", unit: "ml", available: 1000, version: 2 }] }, menu: { items: menu } });
    expect(ws.items).toMatchObject([{ id: "b1", unitCostIdr: null, stock: 1000, stockVersion: 2 }]);
    expect(ws.quotes).toEqual([]);
    expect(ws.drafts).toEqual([]);
    expect(stokStaf(ws)).toMatchObject([{ stok: 1000, status: "AMAN", hariLagi: null, kirim: null }]);
    expect(sisaPorsi(ws, "m1", {})).toBe(5);
    expect(sisaPorsi(ws, "m1", { m1: 2 })).toBe(3);
  });

  it("status PO mengikuti barang yang belum datang", () => {
    const po = (id: string) => ({ id, poNumber: id, draftId: id, supplierName: "S", totalIdr: 1, createdAt: "2026-12-28T00:00:00Z" });
    const baris = (received: number) => [{ itemId: "b1", name: "Susu", unit: "ml" as const, ordered: 10, received, remaining: 10 - received }];
    const ws = susun(sesi("OWNER"), { po: { items: [po("c"), po("b"), po("a")] }, pesanan: { items: [{ poRef: "a", poNumber: "a", orderedAt: "2026-12-28T00:00:00Z", lines: baris(0) }, { poRef: "b", poNumber: "b", orderedAt: "2026-12-28T00:00:00Z", lines: baris(4) }] } });
    expect(ws.purchaseOrders.map((p) => [p.id, p.datang])).toEqual([["a", "BELUM"], ["b", "SEBAGIAN"], ["c", "LENGKAP"]]);
  });

  it("menampilkan temuan pemantau stok beserta riwayatnya", () => {
    const temuan = (id: string, closedAt: string | null) => ({ id, name: "Susu Oat", unit: "ml" as const, available: 1500, requiredQty: 7714, openedAt: "2026-12-28T00:00:00Z", closedAt });
    const ws = susun(sesi("OWNER"), { jadwal: { items: [], stockFindings: [temuan("buka", null), temuan("tutup", "2026-12-29T00:00:00Z")] } });
    expect(ws.temuanStok).toMatchObject([{ id: "buka", nama: "Susu Oat", stok: 1500, butuh: 7714, selesaiAt: null }, { id: "tutup", selesaiAt: Date.parse("2026-12-29T00:00:00Z") }]);
  });
});

describe("hasil hitung stok", () => {
  const tugas = { item: { itemId: "b1", name: "Susu", unit: "ml" }, observedQty: 900, recordedQty: 1000, completedAt: "2026-12-28T03:00:00Z" } as Parameters<typeof hasilHitung>[0];
  const baris = (at: string): BarisMutasi => ({ id: at, at: Date.parse(at), jenis: "KOREKSI", itemId: "b1", nama: "Susu", unit: "ml", delta: -100, sisa: 900 });
  it("beres hanya kalau dikoreksi sesudah hitungannya", () => {
    expect(hasilHitung(tugas, [])).toBe("BEDA");
    expect(hasilHitung(tugas, [baris("2026-12-28T02:00:00Z")])).toBe("BEDA");
    expect(hasilHitung(tugas, [baris("2026-12-28T04:00:00Z")])).toBe("BERES");
    expect(hasilHitung({ ...tugas, observedQty: 1000 }, [])).toBe("SAMA");
  });
  it("tidak menebak saat buku stok yang terbaca tidak sampai ke waktu itu", () => {
    const penuh = Array.from({ length: 200 }, () => ({ ...baris("2026-12-28T05:00:00Z"), itemId: "lain" }));
    expect(hasilHitung(tugas, penuh)).toBe("LAMA");
  });
  it("koreksi dari server terbaca sebagai koreksi", () => {
    expect(susun(sesi("STAFF"), { mutasi: { items: [mutasi("2026-12-28T04:00:00Z")] } }).mutasi[0].jenis).toBe("KOREKSI");
  });
});

describe("angka untuk grafik", () => {
  const jual = (revenueIdr: number, transactions = 2) => ({ units: 4, revenueIdr, cogsIdr: revenueIdr / 2, grossProfitIdr: revenueIdr / 2, transactions });
  const data = {
    asOf: "2026-12-28T05:00:00Z", today: "2026-12-28", granularity: "day", insights: [], stock: [], products: [],
    actual: { ...jual(300, 6), grossMarginPct: 50, period: { from: "2026-12-26", to: "2026-12-28", timezone: "Asia/Jakarta" }, observedDays: 3, coverage: 1, sourceKind: "synthetic" },
    previous: { ...jual(400, 4), grossMarginPct: 50, period: { from: "2026-12-23", to: "2026-12-25", timezone: "Asia/Jakarta" } },
    series: [{ at: "2026-12-26", sales: jual(120), previous: jual(100) }, { at: "2026-12-27", sales: null, previous: jual(100) }, { at: "2026-12-28", sales: jual(180), previous: jual(200) }],
  } as unknown as SalesAnalytics;
  const u = keRingkas(data);

  it("membedakan hari kosong dan hari yang belum selesai", () => {
    expect(u.titik.map((t) => [t.kosong, t.berjalan])).toEqual([[false, false], [true, false], [false, true]]);
    expect(u.naikOmzet).toBeCloseTo(-0.25);
    expect(u.contoh).toBe(true);
  });
  it("garis tren membawa angka periode sebelumnya dan tidak memuat hari yang belum selesai", () => {
    expect(deret(u, (t) => t.omzet)).toEqual([{ at: "2026-12-26", n: 120, lalu: 100 }]);
    expect(deret(u, () => null)).toEqual([]);
  });
  it("kartu menyebut naik atau turun hanya kalau ada pembandingnya", () => {
    expect(kartuAngka(u).map((k) => [k.judul, k.beda === null ? null : Math.sign(k.beda)])).toEqual([["Untung", 0], ["Porsi terjual", 0], ["Transaksi", 1], ["Rata-rata belanja", -1]]);
    expect(kartuAngka(keRingkas({ ...data, previous: null })).every((k) => k.beda === null)).toBe(true);
  });
  it("arah tidak dikarang dari pembanding kosong", () => {
    expect([arah(5, null), arah(5, 0), arah(5, 5), arah(6, 5), arah(4, 5), arah(-4, -5)]).toEqual([null, null, "sama", "naik", "turun", "naik"]);
  });
  it("rentang tanggal mengikuti WIB, juga tepat setelah tengah malam", () => {
    const n = Date.parse("2026-12-24T17:30:00Z"); // 00.30 WIB tanggal 25
    expect([rentang("hari", n), rentang("kemarin", n), rentang("7", n), rentang("2026-12-01/2026-12-05", n)].map((r) => `${r.dari}/${r.sampai}`)).toEqual(["2026-12-25/2026-12-25", "2026-12-24/2026-12-24", "2026-12-19/2026-12-25", "2026-12-01/2026-12-05"]);
  });
});
