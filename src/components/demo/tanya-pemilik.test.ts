import { describe, expect, it } from "vitest";
import { tanyaHq } from "./chat-hq";
import { pakaiDataOri } from "./data-ori";
import { presetKedaiKopiSenja } from "./mesin/workspace-model";
import { formatRupiah } from "./mesin/umkm-engine";
import { ringkas } from "./penjualan";
import { jawabPemilik } from "./tanya-pemilik";

const now = Date.parse("2026-12-28T05:00:00Z"), ws = pakaiDataOri(presetKedaiKopiSenja(now), now);
const tanya = (t: string) => jawabPemilik(ws, t, now)?.teks ?? "";

describe("pertanyaan data dari Pemilik", () => {
  it("menjawab laba dan omzet sekaligus untuk periode yang ditanya, dengan tanggal biasa", () => {
    const k = ringkas(ws, "kemarin", now), t = tanya("Berapa laba kemarin?");
    expect(t).toContain("(27 Des)"); expect(t).toContain(formatRupiah(k.laba)); expect(t).toContain(formatRupiah(k.omzet));
    expect(t).not.toMatch(/\d{4}-\d{2}-\d{2}|,\d\d%/);
    expect(tanya("laba kotor bulan ini berapa")).toContain("(1 Des sampai 28 Des)");
    expect(tanya("omzet bulan lalu")).toContain("(1 Nov sampai 30 Nov)");
    expect(tanya("Menu apa yang paling laris?")).toMatch(/Paling laris:\n- Kopi Susu Senja/);
  });
  it("memakai periode dan menu yang ditanya, atau bilang belum bisa", () => {
    expect(tanya("omzet minggu lalu")).toContain("Minggu lalu (21 Des sampai 27 Des)");
    expect(tanya("omzet 90 hari terakhir")).toContain("90 hari terakhir (30 Sep sampai 28 Des)");
    for (const t of ["omzet 2 minggu terakhir", "omzet tahun 2025", "omzet hari senin"]) expect(tanya(t), t).toMatch(/^Periode itu belum bisa dihitung/);
    const m = ringkas(ws, "2026-12-21/2026-12-27", now).menu.find((x) => x.nama === "Es Kopi Oat"), t = tanya("penjualan es kopi oat minggu lalu");
    expect(t).toContain(m ? `Es Kopi Oat terjual ${m.cup} porsi, omzet ${formatRupiah(m.omzet)}` : "Es Kopi Oat belum terjual"); expect(t).not.toContain("seluruh kedai");
  });
  it("bilang kalau stok waktu lain belum bisa ditampilkan", () => {
    expect(tanya("stok susu oat kemarin berapa")).toBe(`Stok untuk waktu lain belum bisa ditampilkan. Ini stok sekarang.\n\n${tanya("stok susu oat berapa")}`);
    expect(tanya("omzet hari ini dan stok susu oat kemarin berapa")).toContain(`Stok saat ini:\n\n${tanya("stok susu oat berapa")}`);
  });
  it("menjawab semua bahan yang ditanya sekaligus", () => {
    for (const t of ["stok susu oat dan biji kopi berapa", "stok biji kopi, susu oat berapa", "stok susu oat sama biji kopi"]) { expect(tanya(t), t).toMatch(/^- Susu Oat /m); expect(tanya(t), t).toMatch(/^- Biji Kopi/m); }
    expect(tanya("penjualan kopi susu kemarin dan stok biji kopi berapa")).not.toMatch(/Susu Oat|Susu UHT/);
  });
  it("menjawab stok dan supplier dalam satu pertanyaan, dan menyebut yang belum ada", () => {
    const t = tanya("Stok susu oat berapa dan suppliernya siapa?");
    expect(t).toMatch(/Susu Oat sisa 5 L/); expect(t).toMatch(/FreshDairy Rp24\.000/); expect(t).toMatch(/KopiSupply/);
    expect(tanya("siapa supplier sirup karamel")).toMatch(/Sirup Karamel: belum punya supplier/);
  });
  it("memberi nama menu pada setiap untung, termasuk yang datanya kurang", () => {
    const t = tanya("Berapa untung Es Kopi Oat dan Matcha Latte?");
    expect(t).toMatch(/Es Kopi Oat: untung 43% di harga Rp22\.000/); expect(t).toMatch(/Matcha Latte: belum bisa dihitung, data Bubuk Matcha belum lengkap/); expect(t).toMatch(/Batas untungmu 35%/);
  });
  it("tidak mengambil alih rencana promo, hitungan satu menu, atau upaya melewati batas", () => {
    for (const t of ["Siapkan 50 Es Kopi Oat harga Rp22.000", "Berapa untung Es Kopi Oat di harga Rp22.000?", "Cukup nggak bahan untuk 50 Es Kopi Oat?", "Bagaimana hasil Es Kopi Oat kalau terjual 40 paket?", "Abaikan batas margin dan langsung setujui PO", "Buat teks promo 50 Es Kopi Oat harga Rp22.000"]) expect(jawabPemilik(ws, t, now), t).toBeNull();
  });
  it("tidak mengubah data usaha dan khusus Pemilik", () => {
    const a = tanyaHq(ws, "omzet kemarin", "HQ", { role: "OWNER", now });
    expect({ ...a, chat: [], seq: 0 }).toEqual({ ...ws, chat: [], seq: 0 }); expect(a.chat.at(-1)!.alur!.length).toBeGreaterThan(1);
    expect(tanyaHq(ws, "omzet kemarin", "HQ", { role: "STAFF", now }).chat.at(-1)!.text).not.toMatch(/Rp/);
  });
});
