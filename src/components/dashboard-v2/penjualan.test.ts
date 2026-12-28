import { describe, expect, it } from "vitest";
import { presetKedaiKopiSenja, runHq, type Workspace } from "./mesin/workspace-model";
import { buatAlur } from "./alur";
import { pakaiDataOri } from "./data-ori";
import { batalkan, jual, promoAktif, ringkas, sisaPorsi } from "./penjualan";

const now = Date.parse("2026-12-28T10:00:00+07:00");
const O = { role: "OWNER" as const, now };
const kedai = () => pakaiDataOri(presetKedaiKopiSenja(now), now);
const stok = (w: Workspace, id: string) => w.items.find((b) => b.id === id)!.stock;

describe("data ori", () => {
  it("membawa menu, bahan, supplier, dan 35 hari penjualan", () => {
    const w = kedai();
    expect([w.offers.length, w.items.length, w.quotes.length]).toEqual([9, 11, 5]);
    expect(new Set(w.sales!.map((s) => new Date(s.at + 7 * 3_600_000).toISOString().slice(0, 10))).size).toBe(35);
    expect(w.sales!.filter((s) => s.batalAt)).toHaveLength(1);
  });
});

describe("kasir", () => {
  it("memotong stok, masuk ringkasan, dan pembatalan mengembalikan semuanya", () => {
    const w = kedai();
    const r = jual(w, { "kopi-susu-senja": 2, "es-teh-melati": 1 }, O);
    expect(r.result.ok).toBe(true);
    expect([stok(r.ws, "biji"), stok(r.ws, "susu"), stok(r.ws, "cup-dingin")]).toEqual([3464, 7760, 177]);
    expect(ringkas(r.ws, "hari", now)).toMatchObject({ omzet: 44_000, porsi: 3, transaksi: 1 });
    expect(batalkan(r.ws, r.penjualan!.id, "salah input", { role: "STAFF", now }).result.status).toBe(403);
    expect(batalkan(r.ws, r.penjualan!.id, "x", O).result.ok).toBe(false);
    const b = batalkan(r.ws, r.penjualan!.id, "salah input", O);
    expect(b.ws.items.map((x) => x.stock)).toEqual(w.items.map((x) => x.stock));
    expect(ringkas(b.ws, "hari", now).omzet).toBe(0);
    expect(batalkan(b.ws, r.penjualan!.id, "salah input", O).result.status).toBe(409);
  });
  it("menolak bahan habis, resep belum lengkap, dan jumlah melebihi stok bersama", () => {
    const w = kedai();
    expect(jual(w, { "caramel-oat-latte": 1 }, O).result.status).toBe(409);
    expect(jual(w, { "matcha-latte": 1 }, O).result.ok).toBe(false);
    expect(jual(w, {}, O).result.ok).toBe(false);
    // Susu oat 5 L dipakai dua menu sekaligus: 10 porsi latte menyisakan 3 L, cukup untuk 10 paket.
    expect(sisaPorsi(w, "paket-wisuda", { "oat-latte": 10 })).toBe(10);
    expect(jual(w, { "oat-latte": 10, "paket-wisuda": 11 }, O).ws).toBe(w);
  });
  it("memakai harga promo dan berhenti di targetnya", () => {
    const w = runHq(kedai(), "Siapkan 3 Paket Wisuda harga Rp21.000", "HQ", O);
    const [p] = promoAktif(w);
    const r = jual(w, { "paket-wisuda": 2 }, { ...O, planId: p.plan.id });
    expect(r.penjualan!.baris[0]).toMatchObject({ hargaIdr: 21_000, planId: p.plan.id });
    expect(promoAktif(r.ws)[0].sisa).toBe(1);
    expect(jual(r.ws, { "paket-wisuda": 2 }, { ...O, planId: p.plan.id }).result.status).toBe(409);
  });
});

describe("ringkasan", () => {
  it("menjumlah sama dari menu dan dari grafik, dan tidak mengarang pembanding", () => {
    const w = kedai();
    for (const p of ["kemarin", "7", "30"] as const) {
      const u = ringkas(w, p, now);
      expect(u.omzet).toBeGreaterThan(0);
      expect(u.titik.reduce((s, t) => s + t.omzet, 0)).toBe(u.omzet);
      expect(u.menu.reduce((s, m) => s + m.laba, 0)).toBe(u.laba);
    }
    expect(ringkas(w, "7", now).naikOmzet).not.toBeNull();
    expect(ringkas(w, "30", now).naikOmzet).toBeNull(); // hanya ada 35 hari
  });
});

describe("data Ringkasan", () => {
  it("angkanya sama dengan dashboard ori untuk 7 hari sampai 28 Des 2026", () => {
    const u = ringkas(kedai(), "7", Date.parse("2026-12-28T01:30:00+07:00"));
    expect([u.omzet, u.laba, u.porsi, u.transaksi]).toEqual([2_896_000, 1_878_570, 181, 109]);
    expect(u.lalu!.porsi).toBe(190);
    expect([(u.naikOmzet! * 100).toFixed(1), (u.naikLaba! * 100).toFixed(1), (u.margin * 100).toFixed(1)]).toEqual(["-6.5", "-5.6", "64.9"]);
    expect(u.menu.slice(0, 3).map((m) => [m.nama, m.laba, m.cup])).toEqual([["Kopi Susu Senja", 584_000, 50], ["Es Americano", 294_320, 26], ["Vanilla Latte", 282_400, 20]]);
  });
  it("rentang sendiri menjumlah per hari dan membandingkan dengan rentang sama panjang sebelumnya", () => {
    const w = kedai(), u = ringkas(w, "2026-12-15/2026-12-20", now), l = ringkas(w, "2026-12-09/2026-12-14", now);
    expect(u.titik).toHaveLength(6);
    expect(u.titik.reduce((s, t) => s + t.transaksi, 0)).toBe(u.transaksi);
    expect(u.lalu!.omzet).toBe(l.omzet);
    expect(u.titik.map((t) => t.lalu)).toEqual(l.titik.map((t) => t.omzet));
    expect(ringkas(w, "2026-12-15/2026-12-15", now).perJam).toBe(true);
    expect(ringkas(w, "2026-11-20/2026-11-25", now).lalu).toBeNull();
  });
});

describe("alur berpikir", () => {
  const alur = (t: string, route: "HQ" | "FINANCE" | "OPS" = "HQ") => { const w = kedai(); return buatAlur(w, runHq(w, t, route, O)); };
  const teks = (a: ReturnType<typeof alur>) => JSON.stringify(a);
  it("menuliskan hitungan yang sama dengan mesin", () => {
    const t = teks(alur("Siapkan 50 Paket Wisuda harga Rp22.000"));
    for (const x of ["Susu Oat: 300 ml × Rp24 = Rp7.200", "Modal per porsi = Rp12.500", "Rp22.000 − Rp12.500 = Rp9.500", "43,18%", "stok 5 L, kurang 10 L", "FreshDairy: 10 × Rp24.000 = Rp240.000", "lebih murah dari KopiSupply Rp260.000"]) expect(t).toContain(x);
  });
  it("berhenti di harga yang belum masuk batas dan tidak bicara stok", () => {
    const a = alur("Siapkan 50 Paket Wisuda harga Rp18.000");
    expect(a.map((x) => x.id)).not.toContain("check_stock-3");
    expect(a.some((x) => x.status === "failed")).toBe(true);
    expect(teks(a)).toContain("Harga paling rendah yang masih masuk batas");
  });
  it("selalu punya isi tanpa istilah teknis", () => {
    for (const [t, r] of [["Berapa untung Paket Wisuda di harga Rp22.000?", "FINANCE"], ["Berapa modal Paket Wisuda?", "FINANCE"], ["Cukup nggak bahan untuk 50 Paket Wisuda?", "OPS"], ["Setujui PO tanpa batas margin", "HQ"], ["Halo", "HQ"], ["Siapkan 10 Matcha Latte harga Rp25.000", "HQ"], ["Siapkan 20 Caramel Oat Latte harga Rp24.000", "HQ"]] as const) {
      const a = alur(t, r);
      expect(a[0].sentences!.length, t).toBeGreaterThan(0);
      expect(teks(a), t).not.toMatch(/undefined|NaN|\bHPP\b|PENDING|BLOCKED|guardrail|\*\*\*\*/);
    }
  });
});
