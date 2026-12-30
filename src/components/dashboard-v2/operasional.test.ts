import { describe, expect, it } from "vitest";
import { approveDraft, presetKedaiKopiSenja, runHq, updateOffer, type Workspace } from "./mesin/workspace-model";
import { tanyaAsisten } from "./asisten-staf";
import { kedaiPagi, pakaiDataOri } from "./data-ori";
import { aturLaporan, bukuStok, buatTugas, daftarKabar, daftarLaporan, jadwalBerikut, kabarBaru, koreksiStok, pantauan, pesananTerbuka, polaPekan, selesaikanTugas, terimaBarang, tindakHitung } from "./operasional";
import { batalkan, jual } from "./penjualan";

const now = Date.parse("2026-12-28T10:00:00+07:00");
const O = { role: "OWNER" as const, now }, S = { role: "STAFF" as const, now };
const kedai = () => pakaiDataOri(presetKedaiKopiSenja(now), now);
const stok = (w: Workspace, id: string) => w.items.find((b) => b.id === id)!.stock;

describe("barang datang", () => {
  it("diterima bertahap oleh staf, tidak lebih dari pesanan, dan selesai saat lengkap", () => {
    let w = runHq(kedai(), "Siapkan 50 Paket Wisuda harga Rp22.000", "HQ", O);
    const d = w.drafts.find((x) => x.status === "PENDING")!;
    w = approveDraft(w, d.id, { ...O, idempotencyKey: "a" }).ws;
    const [p] = pesananTerbuka(w);
    expect(p.baris[0]).toMatchObject({ itemId: "oat", dipesan: 10_000, sisa: 10_000 });
    expect(terimaBarang(w, { poId: p.po.id, isi: { oat: 6_500 }, alasan: "" }, S).result.status).toBe(400);
    expect(terimaBarang(w, { poId: p.po.id, isi: { oat: 12_000 }, alasan: "sesuai pesanan" }, S).result.status).toBe(409);
    w = terimaBarang(w, { poId: p.po.id, isi: { oat: 6_500 }, alasan: "sesuai pesanan" }, S).ws;
    expect([stok(w, "oat"), pesananTerbuka(w)[0].baris[0].sisa]).toEqual([11_500, 3_500]);
    w = terimaBarang(w, { poId: p.po.id, isi: { oat: 3_500 }, alasan: "sesuai pesanan" }, S).ws;
    expect([stok(w, "oat"), pesananTerbuka(w).length]).toEqual([15_000, 0]);
    expect(terimaBarang(w, { poId: p.po.id, isi: { oat: 1 }, alasan: "sesuai pesanan" }, S).result.status).toBe(409);
  });
  it("di luar pesanan butuh keterangan dan angka yang masuk akal", () => {
    const w = kedai();
    expect(terimaBarang(w, { isi: { susu: 1000 }, alasan: "" }, S).result.ok).toBe(false);
    expect(terimaBarang(w, { isi: { susu: -5 }, alasan: "pasar" }, S).result.ok).toBe(false);
    expect(terimaBarang(w, { isi: { susu: NaN }, alasan: "pasar" }, S).result.ok).toBe(false);
    expect(stok(terimaBarang(w, { isi: { susu: 1000 }, alasan: "pasar" }, S).ws, "susu")).toBe(9000);
  });
});

describe("buku stok", () => {
  it("sisanya selalu cocok dengan stok sekarang dan tidak pernah minus", () => {
    let w = kedai();
    w = jual(w, { "kopi-susu-senja": 1 }, S).ws;
    w = koreksiStok(w, { itemId: "susu", jadi: 7000, alasan: "hitung fisik" }, { ...O, now: now + 1 }).ws;
    const b = bukuStok(w);
    for (const x of w.items) { const baris = b.find((m) => m.itemId === x.id); if (baris) expect(baris.sisa).toBe(x.stock); }
    expect(Math.min(...b.map((m) => m.sisa))).toBeGreaterThanOrEqual(0);
    expect(b[0]).toMatchObject({ nama: "Susu Segar", jenis: "KOREKSI" });
  });
  it("koreksi hanya untuk Pemilik", () => {
    expect(koreksiStok(kedai(), { itemId: "susu", jadi: 1, alasan: "coba" }, S).result.status).toBe(403);
  });
});

describe("tugas staf", () => {
  it("muncul sendiri sekali saja saat bahan menipis", () => {
    const w = kedai();
    const auto = w.staffTasks!.filter((t) => t.dari === "OPS").map((t) => t.itemId);
    expect(auto).toContain("caramel");
    expect(auto.sort()).toEqual(pantauan(w, now).filter((s) => s.status === "HABIS" || s.status === "MENIPIS").map((s) => s.itemId).sort());
    expect(jual(w, { "es-teh-melati": 1 }, S).ws.staffTasks!.filter((t) => t.itemId === "caramel")).toHaveLength(1);
  });
  it("hasil hitung staf tidak mengubah stok sampai Pemilik menyamakan", () => {
    expect(buatTugas(kedai(), { judul: "Hitung teh" }, S).result.status).toBe(403);
    let w = buatTugas(kedai(), { judul: "Hitung teh", itemId: "teh" }, O).ws;
    expect(buatTugas(w, { judul: "Hitung lagi", itemId: "teh" }, O).result.status).toBe(409);
    const t = w.staffTasks!.at(-1)!;
    expect(selesaikanTugas(w, t.id, { catatan: "" }, S).result.ok).toBe(false);
    w = selesaikanTugas(w, t.id, { catatan: "sudah dihitung", hitung: 550 }, S).ws;
    expect(stok(w, "teh")).toBe(600);
    expect(selesaikanTugas(w, t.id, { catatan: "lagi" }, S).result.status).toBe(409);
    expect(daftarKabar(w, now).find((k) => k.id === t.id)).toMatchObject({ tunggu: true });
    w = koreksiStok(w, { itemId: "teh", jadi: 550, alasan: "hasil staf", tugasId: t.id }, O).ws;
    expect(stok(w, "teh")).toBe(550);
    expect(daftarKabar(w, now).find((k) => k.id === t.id)).toMatchObject({ tunggu: false });
  });
  it("hasil hitung tidak menimpa penjualan yang terjadi sesudahnya", () => {
    let w = buatTugas(kedai(), { judul: "Hitung susu", itemId: "susu" }, O).ws;
    const id = w.staffTasks!.at(-1)!.id, tugas = () => w.staffTasks!.find((t) => t.id === id)!;
    w = selesaikanTugas(w, id, { catatan: "sudah dihitung", hitung: 7000 }, S).ws;
    expect(tindakHitung(w, tugas())).toBe("SAMAKAN");
    w = jual(w, { "kopi-susu-senja": 2 }, S).ws;
    const sisa = stok(w, "susu");
    expect(tindakHitung(w, tugas())).toBe("ULANG");
    const h = koreksiStok(w, { itemId: "susu", jadi: 7000, alasan: "hasil staf", tugasId: id }, O);
    expect([h.result.status, stok(h.ws, "susu")]).toEqual([409, sisa]);
    w = buatTugas(w, { judul: "Hitung ulang Susu Segar", itemId: "susu" }, O).ws;
    expect(tindakHitung(w, tugas())).toBeNull();
  });
  it("koreksi dengan angka yang sama ditolak", () => {
    expect(koreksiStok(kedai(), { itemId: "susu", jadi: stok(kedai(), "susu")!, alasan: "hitung fisik" }, O).result.status).toBe(400);
  });
});

describe("laporan dan kabar", () => {
  it("merangkum hari yang tutup dan bulan lalu, lalu ikut berubah saat ada pembatalan", () => {
    const w = kedai();
    const l = daftarLaporan(w, now);
    expect(l.filter((x) => x.jenis === "harian")).toHaveLength(7);
    expect(l.find((x) => x.jenis === "bulanan")).toMatchObject({ dari: "2026-11-01", sampai: "2026-11-30", hari: 30, hariTercatat: 8 });
    const s = w.sales!.at(-1)!, b = batalkan(w, s.id, "salah input", O).ws, l2 = daftarLaporan(b, now);
    expect(l2[0].omzet).toBe(l[0].omzet - s.baris.reduce((t, x) => t + x.qty * x.hargaIdr, 0));
    expect(l2[0].diulang).toBe(true);
  });
  it("berhenti saat dimatikan dan hanya bisa diatur Pemilik", () => {
    expect(aturLaporan(kedai(), "harian", false, S).result.status).toBe(403);
    const w = aturLaporan(kedai(), "harian", false, { ...O, now: now - 86_400_000 * 3 }).ws;
    expect(daftarLaporan(w, now).filter((x) => x.jenis === "harian")).toHaveLength(4);
    expect(new Date(jadwalBerikut("bulanan", now)).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(new Date(jadwalBerikut("harian", now)).toISOString()).toBe("2026-12-29T00:00:00.000Z");
  });
  it("menghitung yang belum dibaca dan pola akhir pekan", () => {
    const w = kedai();
    expect(kabarBaru(w, now)).toBeGreaterThan(0);
    expect(kabarBaru({ ...w, inboxSeenAt: now }, now)).toBe(0);
    const p = polaPekan(w, now)!;
    expect(p.pekan).toBeGreaterThan(p.kerja);
  });
});

describe("asisten staf", () => {
  const tanya = (w: Workspace, t: string) => tanyaAsisten(w, t, now).chat.at(-1)!;
  it("menjawab dari stok dan tidak membocorkan uang atau supplier", () => {
    const w = kedai();
    expect(tanya(w, "Cukup nggak bahan untuk 10 Kopi Susu Senja?").text).toMatch(/^Cukup.*66 porsi/);
    expect(tanya(w, "bisa bikin 100 Kopi Susu Senja?").text).toMatch(/Belum cukup.*Susu Segar 4 L/);
    expect(tanya(w, "stok susu oat berapa?").text).toMatch(/Susu Oat sisa 5 L/);
    expect(tanya(w, "Bahan apa yang menipis?").text).toContain("Sirup Karamel habis");
    expect(tanya(w, "Tugasku apa saja?").text).toContain("Periksa stok Sirup Karamel");
    for (const t of ["berapa laba hari ini?", "modal kopi susu berapa", "supplier susu siapa"]) expect(tanya(w, t).text).toMatch(/bagian Pemilik/);
    for (const t of ["halo", "stok teh", "promo apa", "Bahan apa yang menipis?"]) expect(JSON.stringify(tanya(w, t))).not.toMatch(/undefined|NaN|FreshDairy|Rp24|HPP/);
  });
});

describe("usaha lain dan menu nonaktif", () => {
  it("Kedai Kopi Pagi punya riwayat dan stok yang masuk akal", () => {
    const w = kedaiPagi(now);
    expect([w.offers.length, w.items.length]).toEqual([7, 9]);
    expect(Math.min(...bukuStok(w).map((m) => m.sisa))).toBeGreaterThanOrEqual(0);
    const p = polaPekan(w, now)!;
    expect(p.kerja).toBeGreaterThan(p.pekan);
  });
  it("menu yang tidak dijual ditolak kasir dan tidak dikenali chat", () => {
    const w0 = kedai(), o = w0.offers.find((x) => x.id === "es-americano")!;
    const w = updateOffer(w0, o.id, { ...o, active: false }, O).ws;
    expect(jual(w, { "es-americano": 1 }, S).result.ok).toBe(false);
    expect(runHq(w, "Siapkan 10 Es Americano harga Rp15.000", "HQ", O).plans).toHaveLength(0);
  });
});

it("pemantau stok menyimpan temuan sampai bahannya aman lagi", () => {
  const a = kedai(), buka = a.temuanStok!.find((t) => t.itemId === "caramel")!;
  expect(buka).toMatchObject({ nama: "Sirup Karamel", stok: 0 });
  expect(buka.selesaiAt).toBeUndefined();
  const b = terimaBarang(a, { isi: { caramel: 5000 }, alasan: "beli langsung" }, S).ws;
  expect(b.temuanStok!.filter((t) => t.itemId === "caramel")).toMatchObject([{ id: buka.id, selesaiAt: now }]);
});
