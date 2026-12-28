// Data asli Kedai Kopi Senja dan Kedai Kopi Pagi, disalin dari kode utama: src/db/presets.ts dan src/server/demo-history.ts.
// Hanya data dan polanya yang diambil.
import { calculateOfferHpp, type CatalogOffer, type InventoryItem, type SupplierQuote } from "./mesin/umkm-engine";
import { createCustomWorkspace, type Penjualan, type Workspace } from "./mesin/workspace-model";
import { pantauStok, type MutasiStok } from "./operasional";
import { HARI, WIB, pakaiBahan } from "./penjualan";

const bahan = (id: string, name: string, kind: InventoryItem["kind"], baseUnit: InventoryItem["baseUnit"], unitCostIdr: number | null, stock: number, isPerishable = false): InventoryItem => ({ id, name, kind, baseUnit, unitCostIdr, stock, isPerishable });
const menu = (id: string, name: string, priceIdr: number, resep: Record<string, number>, isBundle = false): CatalogOffer => ({ id, name, isBundle, priceIdr, components: Object.entries(resep).map(([itemId, qty]) => ({ itemId, qty })) });
const supplier = (itemId: string, supplierName: string, packSize: number, packLabel: string, pricePerPackIdr: number, moqPacks: number, leadTimeDays: number): SupplierQuote => {
  const supplierId = supplierName.toLowerCase().replaceAll(" ", "-");
  return { id: `q-${supplierId}-${itemId}`, supplierId, supplierName, itemId, packSize, packLabel, pricePerPackIdr, moqPacks, leadTimeDays, isActive: true };
};

type Kiriman = [hari: number, jam: number, itemId: string, delta: number, alasan: string];
type Riwayat = { pola: { id: string; kerja: number; pekan: number; terakhir?: number }[]; mutasi: Kiriman[]; buka: number; jam: number; batal: { hari: number; ke: number; alasan: string } };
type Data = { items: InventoryItem[]; offers: CatalogOffer[]; quotes: SupplierQuote[] };

const senja = (): Data => ({
  items: [
    bahan("oat", "Susu Oat", "RAW_MATERIAL", "ml", 24, 5000, true),
    bahan("espresso", "Espresso & Gula Aren", "RAW_MATERIAL", "pcs", 3800, 100),
    bahan("cup", "Cup & Kemasan Paket", "PACKAGING", "pcs", 1500, 100),
    bahan("matcha", "Bubuk Matcha", "RAW_MATERIAL", "g", null, 500),
    bahan("caramel", "Sirup Karamel", "RAW_MATERIAL", "ml", 40, 0),
    bahan("biji", "Biji Kopi House Blend", "RAW_MATERIAL", "g", 160, 3500),
    bahan("susu", "Susu Segar", "RAW_MATERIAL", "ml", 19, 8000, true),
    bahan("gula", "Gula Cair", "RAW_MATERIAL", "ml", 18, 4000),
    bahan("vanila", "Sirup Vanila", "RAW_MATERIAL", "ml", 90, 1100),
    bahan("teh", "Teh Melati", "RAW_MATERIAL", "g", 120, 600),
    bahan("cup-dingin", "Cup Dingin & Tutup", "PACKAGING", "pcs", 800, 180),
  ],
  offers: [
    menu("paket-wisuda", "Paket Wisuda", 22_000, { oat: 300, espresso: 1, cup: 1 }, true),
    menu("matcha-latte", "Matcha Latte", 25_000, { matcha: 15, oat: 200 }),
    menu("kopi-susu-senja", "Kopi Susu Senja", 18_000, { biji: 18, susu: 120, gula: 20, "cup-dingin": 1 }),
    menu("es-americano", "Es Americano", 15_000, { biji: 18, "cup-dingin": 1 }),
    menu("vanilla-latte", "Vanilla Latte", 22_000, { biji: 18, susu: 150, vanila: 15, "cup-dingin": 1 }),
    menu("es-teh-melati", "Es Teh Melati", 8_000, { teh: 5, gula: 25, "cup-dingin": 1 }),
    menu("oat-latte", "Oat Latte Gula Aren", 20_000, { oat: 200, espresso: 1, cup: 1 }),
    menu("es-kopi-aren", "Es Kopi Gula Aren", 15_000, { espresso: 1, cup: 1 }),
    menu("caramel-oat-latte", "Caramel Oat Latte", 24_000, { oat: 200, espresso: 1, caramel: 20, cup: 1 }),
  ],
  quotes: [
    supplier("oat", "FreshDairy", 1000, "Botol 1 L", 24_000, 5, 1),
    supplier("oat", "KopiSupply", 2000, "Jerigen 2 L", 52_000, 3, 1),
    supplier("susu", "FreshDairy", 1000, "Botol 1 L", 19_000, 6, 1),
    supplier("biji", "KopiSupply", 1000, "Kantong 1 kg", 160_000, 1, 2),
    supplier("cup-dingin", "KemasJaya", 50, "Slop 50 pcs", 40_000, 2, 2),
  ],
});
const FD = "Belanja FreshDairy", KS = "Belanja KopiSupply", KJ = "Belanja KemasJaya";
const SENJA: Riwayat = {
  // Karamel berhenti dijual setelah hari ke-30 karena sirupnya habis.
  pola: [
    { id: "kopi-susu-senja", kerja: 7, pekan: 11 }, { id: "es-teh-melati", kerja: 5, pekan: 8 }, { id: "es-americano", kerja: 4, pekan: 5 }, { id: "es-kopi-aren", kerja: 4, pekan: 5 },
    { id: "vanilla-latte", kerja: 3, pekan: 4 }, { id: "oat-latte", kerja: 3, pekan: 4 }, { id: "caramel-oat-latte", kerja: 2, pekan: 2, terakhir: 30 },
  ],
  mutasi: [
    ...[0, 7, 14].flatMap((m): Kiriman[] => [[m + 1, 7.6, "susu", 6000, `${FD}, 6 botol`], [m + 2, 7.5, "cup-dingin", 200, `${KJ}, 4 slop`], [m + 3, 7.5, "oat", 7000, `${FD}, 7 botol`], [m + 4, 7.4, "biji", 2000, `${KS}, 2 kantong`], [m + 5, 7.5, "susu", 5000, `${FD}, 5 botol`]]),
    [22, 7.6, "susu", 6000, `${FD}, 6 botol`], [23, 7.5, "cup-dingin", 150, `${KJ}, 3 slop`], [24, 7.5, "oat", 5000, `${FD}, 5 botol`], [25, 7.4, "biji", 2000, `${KS}, 2 kantong`], [26, 7.5, "susu", 6000, `${FD}, 6 botol`], [29, 7.5, "susu", 6000, `${FD}, 6 botol`],
    [30, 7.5, "biji", 2000, `${KS}, 2 kantong`], [31, 7.6, "oat", 5000, `${FD}, 5 botol`], [32, 7.4, "susu", 6000, `${FD}, 6 botol`], [32, 15.2, "cup-dingin", 100, `${KJ}, 2 slop`], [33, 10.7, "susu", -350, "Susu tumpah saat steaming"], [34, 21, "gula", -60, "Selisih hitung fisik tutup toko"],
  ],
  buka: 8.2, jam: 12, batal: { hari: 31, ke: 4, alasan: "Pelanggan ganti pesanan" },
};

const pagi = (): Data => ({
  items: [
    bahan("biji", "Biji Kopi", "RAW_MATERIAL", "g", 160, 300),
    bahan("air", "Air Mineral", "RAW_MATERIAL", "ml", 1, 30000),
    bahan("es", "Es Batu", "RAW_MATERIAL", "g", 1, 12000, true),
    bahan("cup", "Cup & Kemasan", "PACKAGING", "pcs", 1500, 150),
    bahan("uht", "Susu UHT", "RAW_MATERIAL", "ml", 18, 9000, true),
    bahan("aren", "Gula Aren Cair", "RAW_MATERIAL", "ml", 30, 2500),
    bahan("cokelat", "Bubuk Cokelat", "RAW_MATERIAL", "g", 140, 900),
    bahan("croissant", "Croissant", "SKU_PRODUCT", "pcs", 7000, 24, true),
    bahan("kantong", "Kantong Roti", "PACKAGING", "pcs", 400, 120),
  ],
  offers: [
    menu("americano-regular", "Americano Regular", 20_000, { biji: 18, air: 150, es: 100, cup: 1 }),
    menu("americano-large", "Americano Large", 24_000, { biji: 24, air: 200, es: 130, cup: 1 }),
    menu("kopi-susu-aren", "Kopi Susu Aren", 22_000, { biji: 18, uht: 120, aren: 20, es: 100, cup: 1 }),
    menu("cappuccino", "Cappuccino", 24_000, { biji: 18, uht: 150, cup: 1 }),
    menu("cokelat-susu", "Cokelat Susu", 22_000, { cokelat: 25, uht: 180, es: 100, cup: 1 }),
    menu("croissant-mentega", "Croissant Mentega", 18_000, { croissant: 1, kantong: 1 }),
    menu("paket-sarapan", "Paket Sarapan", 32_000, { biji: 18, air: 150, es: 100, cup: 1, croissant: 1, kantong: 1 }, true),
  ],
  quotes: [
    supplier("biji", "Grosir Biji Nusa", 1000, "Kantong 1 kg", 160_000, 1, 1),
    supplier("croissant", "Dapur Roti Fajar", 12, "Boks 12 pcs", 84_000, 1, 1),
    supplier("uht", "Grosir Biji Nusa", 12000, "Karton 12 L", 210_000, 1, 2),
    supplier("uht", "Susu Lembah", 1000, "Kotak 1 L", 18_000, 6, 1),
    supplier("cup", "Kemas Pagi", 50, "Slop 50 pcs", 75_000, 2, 2),
  ],
});
const PAGI: Riwayat = {
  pola: [
    { id: "americano-regular", kerja: 6, pekan: 3 }, { id: "kopi-susu-aren", kerja: 5, pekan: 4 }, { id: "croissant-mentega", kerja: 4, pekan: 3 }, { id: "cappuccino", kerja: 3, pekan: 2 },
    { id: "americano-large", kerja: 3, pekan: 1 }, { id: "paket-sarapan", kerja: 3, pekan: 1 }, { id: "cokelat-susu", kerja: 2, pekan: 3 },
  ],
  mutasi: [
    ...[0, 7, 14, 21, 28].flatMap((m): Kiriman[] => [[m, 5.8, "biji", 1000, "Belanja Grosir Biji Nusa, 1 kantong"], [m + 2, 5.6, "es", 12000, "Es kristal 12 kg"], [m + 2, 5.8, "biji", 1000, "Belanja Grosir Biji Nusa, 1 kantong"], [m + 3, 5.9, "uht", 6000, "Belanja Susu Lembah, 6 kotak"], [m + 4, 5.7, "croissant", 24, "Belanja Dapur Roti Fajar, 2 boks"], [m + 5, 15.5, "cup", 100, "Belanja Kemas Pagi, 2 slop"]]),
    [29, 5.7, "croissant", 12, "Belanja Dapur Roti Fajar, 1 boks"],
    ...[1, 8, 15, 22].map((h): Kiriman => [h, 5.7, "croissant", 24, "Belanja Dapur Roti Fajar, 2 boks"]), ...[6, 13, 20].map((h): Kiriman => [h, 5.9, "uht", 6000, "Belanja Susu Lembah, 6 kotak"]), ...[1, 14, 27].map((h): Kiriman => [h, 15.4, "air", 19000, "Isi ulang galon 19 L"]),
    [30, 9.4, "croissant", -2, "Croissant penyok, tidak dijual"], [33, 15.6, "uht", -200, "Sisa kotak susu dibuang"],
  ],
  buka: 6.5, jam: 8, batal: { hari: 32, ke: 3, alasan: "Pelanggan salah ukuran cup" },
};

const JUMLAH_HARI = 35, KERANJANG = [1, 2, 1, 3, 1, 2];
/** 35 hari penjualan dan kiriman sampai kemarin, dengan urutan dan jam yang sama seperti riwayat demo di kode utama. */
function isiRiwayat(ws: Workspace, r: Riwayat, now: number): Workspace {
  const hariIni = Math.floor((now + WIB) / HARI) * HARI - WIB;
  const at = (hari: number, jam: number) => hariIni + (hari - JUMLAH_HARI) * HARI + Math.round(jam * 3600) * 1000;
  const sales: Penjualan[] = [];
  for (let hari = 0; hari < JUMLAH_HARI; hari++) {
    const h = new Date(at(hari, 12) + WIB).getUTCDay(), pekan = h === 0 || h === 6;
    const cup = r.pola.flatMap((m, i) => {
      if (m.terakhir !== undefined && hari > m.terakhir) return [];
      const n = (pekan ? m.pekan : m.kerja) + (m.terakhir === undefined ? ((hari * 2 + i + 1) % 3) - 1 : 0);
      return Array.from({ length: n }, (_, k) => ({ id: m.id, slot: (k + (i + 1) / 8) / n }));
    }).sort((a, b) => a.slot - b.slot);
    const keranjang: string[][] = [];
    for (let i = 0; i < cup.length; ) { const besar = KERANJANG[keranjang.length % KERANJANG.length]; keranjang.push(cup.slice(i, i + besar).map((c) => c.id)); i += besar; }
    keranjang.forEach((isi, i) => {
      const t = at(hari, r.buka + (r.jam * i) / keranjang.length + ((i * 7) % 5) / 20);
      const baris = [...new Set(isi)].map((id) => {
        const o = ws.offers.find((x) => x.id === id)!, hpp = calculateOfferHpp(o, ws.items);
        if (!hpp.ok || !o.priceIdr) throw new Error(`${o.name} tidak bisa dijual`);
        return { offerId: id, nama: o.name, qty: isi.filter((x) => x === id).length, hargaIdr: o.priceIdr, modalIdr: hpp.hppIdr };
      });
      sales.push({ id: `lama-${hari}-${i}`, at: t, kasir: "STAFF", baris, bahan: Object.fromEntries(pakaiBahan(ws, Object.fromEntries(baris.map((b) => [b.offerId, b.qty])))), ...(hari === r.batal.hari && i === r.batal.ke ? { batalAt: t + 4 * 60_000, alasanBatal: r.batal.alasan } : {}) });
    });
  }
  const stockMoves = r.mutasi.map(([hari, jam, itemId, delta, alasan], i): MutasiStok => ({ id: `mutasi-lama-${i}`, at: at(hari, jam), jenis: delta > 0 ? "DATANG" : "KOREKSI", itemId, delta, alasan, oleh: "OWNER" })).sort((a, b) => a.at - b.at);
  return { ...ws, sales, stockMoves };
}

export function pakaiDataOri(ws: Workspace, now: number): Workspace {
  const w = isiRiwayat({ ...ws, ...senja() }, SENJA, now);
  const jam = 3_600_000;
  // Satu tugas contoh yang hasil hitungnya berbeda, supaya alur koreksi bisa langsung dilihat.
  w.staffTasks = [{ id: "tugas-contoh", judul: "Hitung sisa Susu Segar", itemId: "susu", dari: "OWNER", dibuatAt: now - 5 * jam, selesaiAt: now - 3 * jam, catatan: "Ada 1 botol sudah dipakai sebagian", hitung: 7600, tercatat: 8000, oleh: "STAFF" }];
  pantauStok(w, now - 2 * jam);
  return w;
}

export function kedaiPagi(now: number): Workspace {
  const kosong = createCustomWorkspace({ name: "Kedai Kopi Pagi", businessType: "FNB", marginThresholdPct: 35, spendingLimitIdr: 300_000 }, "ws-kopi-pagi", now);
  kosong.presetKey = "kedai-kopi-pagi";
  const w = isiRiwayat({ ...kosong, outletName: "Outlet utama", audit: [], ...pagi() }, PAGI, now);
  pantauStok(w, now - 2 * 3_600_000);
  return w;
}
