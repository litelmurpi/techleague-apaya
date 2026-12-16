export type BusinessPresetKey = "kopi-senja" | "karya-lokal";

export type ComponentBreakdown = {
  name: string;
  usageLabel: string;
  costIdr: number;
  stockLabel: string;
  shortageLabel: string;
  isShort: boolean;
  isPerishable?: boolean;
};

export type SupplierOption = {
  id: string;
  name: string;
  packLabel: string;
  packSizeBase: number;
  unitLabel: string;
  pricePerPackIdr: number;
  moqPacks: number;
  leadTimeDays: number;
  packsNeeded: number;
  totalQtyBase: number;
  excessQtyBase: number;
  totalCostIdr: number;
  isDefault: boolean;
  varianceNote?: string;
};

export type BusinessPreset = {
  key: BusinessPresetKey;
  businessName: string;
  businessTypeLabel: string;
  outletLocation: string;
  promptExample: string;
  offerName: string;
  eventLabel: string;
  targetQty: number;
  marginThresholdPct: number;
  spendingLimitDefault: number;
  spendingLimitBlocked: number;
  hppIdr: number;
  failingPriceIdr: number;
  validPriceIdr: number;
  revisedPriceIdr: number;
  practicalOptions: number[];
  components: ComponentBreakdown[];
  shortageItemName: string;
  shortageQtyLabel: string;
  suppliers: SupplierOption[];
  defaultActualUnits: number;
  copyWa: (priceFormatted: string, offerName: string, businessName: string) => string;
  copyIg: (priceFormatted: string, offerName: string, businessName: string) => string;
  evalAdvice: (achievementPct: number) => string[];
};

export function formatRupiah(amount: number): string {
  const abs = Math.abs(Math.round(amount));
  const formatted = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return amount < 0 ? `−Rp${formatted}` : `Rp${formatted}`;
}

export function formatPctId(value: number): string {
  return `${value.toFixed(2).replace(".", ",")}%`;
}

export function calcGrossMarginPct(priceIdr: number, hppIdr: number): number {
  if (priceIdr <= 0) return 0;
  return ((priceIdr - hppIdr) / priceIdr) * 100;
}

export function calcMinMathPrice(hppIdr: number, thresholdPct: number): number {
  return Math.ceil(hppIdr / (1 - thresholdPct / 100));
}

export function calcEvaluation(
  targetQty: number,
  actualUnitsSold: number,
  approvedPriceIdr: number,
  hppIdr: number
) {
  const safeSold = Math.max(0, Math.round(actualUnitsSold));
  const targetRevenueIdr = targetQty * approvedPriceIdr;
  const actualRevenueIdr = safeSold * approvedPriceIdr;
  const revenueVarianceIdr = actualRevenueIdr - targetRevenueIdr;
  const actualCogsIdr = safeSold * hppIdr;
  const actualGrossProfitIdr = actualRevenueIdr - actualCogsIdr;
  const unitVariance = safeSold - targetQty;
  const achievementPct = targetQty > 0 ? (safeSold / targetQty) * 100 : 0;

  return {
    targetRevenueIdr,
    actualRevenueIdr,
    revenueVarianceIdr,
    actualCogsIdr,
    actualGrossProfitIdr,
    unitVariance,
    achievementPct,
  };
}

export const PRESETS: Record<BusinessPresetKey, BusinessPreset> = {
  "kopi-senja": {
    key: "kopi-senja",
    businessName: "Kedai Kopi Senja",
    businessTypeLabel: "F&B / Resep",
    outletLocation: "Outlet Dramaga",
    promptExample:
      "Siapkan 50 Paket Wisuda Sabtu ini harga Rp18.000, cek stok bahan, buat poster, dan batasi belanja maksimal Rp300.000.",
    offerName: "Paket Wisuda",
    eventLabel: "Promo Wisuda Kampus",
    targetQty: 50,
    marginThresholdPct: 35,
    spendingLimitDefault: 300000,
    spendingLimitBlocked: 200000,
    hppIdr: 12500,
    failingPriceIdr: 18000,
    validPriceIdr: 22000,
    revisedPriceIdr: 25000,
    practicalOptions: [19500, 20000, 22000],
    components: [
      {
        name: "Susu Oat",
        usageLabel: "300 ml / paket (Butuh 15 L)",
        costIdr: 7200,
        stockLabel: "5 L tersedia",
        shortageLabel: "Kurang 10 L",
        isShort: true,
        isPerishable: true,
      },
      {
        name: "Espresso & Gula Aren",
        usageLabel: "1 porsi / paket (Butuh 50 porsi)",
        costIdr: 3800,
        stockLabel: "100 porsi tersedia",
        shortageLabel: "Cukup",
        isShort: false,
      },
      {
        name: "Cup & Kemasan Paket",
        usageLabel: "1 pcs / paket (Butuh 50 pcs)",
        costIdr: 1500,
        stockLabel: "100 pcs tersedia",
        shortageLabel: "Cukup",
        isShort: false,
      },
    ],
    shortageItemName: "Susu Oat",
    shortageQtyLabel: "10 L",
    suppliers: [
      {
        id: "freshdairy",
        name: "FreshDairy",
        packLabel: "Botol 1 L",
        packSizeBase: 1,
        unitLabel: "L",
        pricePerPackIdr: 24000,
        moqPacks: 5,
        leadTimeDays: 1,
        packsNeeded: 10,
        totalQtyBase: 10,
        excessQtyBase: 0,
        totalCostIdr: 240000,
        isDefault: true,
      },
      {
        id: "kopisupply",
        name: "KopiSupply",
        packLabel: "Jerigen 2 L",
        packSizeBase: 2,
        unitLabel: "L",
        pricePerPackIdr: 52000,
        moqPacks: 3,
        leadTimeDays: 1,
        packsNeeded: 5,
        totalQtyBase: 10,
        excessQtyBase: 0,
        totalCostIdr: 260000,
        isDefault: false,
      },
    ],
    defaultActualUnits: 40,
    copyWa: (priceFormatted, offerName, businessName) =>
      `Halo kak! Spesial momen wisuda pekan ini, ${businessName} hadir dengan ${offerName} seharga ${priceFormatted}. Stok terbatas untuk 50 paket, pesan lebih awal lewat balasan WhatsApp ini ya.`,
    copyIg: (priceFormatted, offerName, businessName) =>
      `Rayakan hari kelulusan bareng ${offerName} dari ${businessName}. Cukup ${priceFormatted} per paket, siap diambil langsung di outlet atau pre-order sebelum kehabisan.`,
    evalAdvice: (pct) =>
      pct >= 95
        ? [
            "Realisasi mendekati target penuh. Pertahankan harga jual agar margin di atas 43% tetap aman.",
            "Untuk promo wisuda berikutnya, naikkan target kuota secara bertahap dan cek lead time FreshDairy 2 hari sebelum acara.",
          ]
        : [
            "Realisasi terjual berada di bawah target 50 paket. Sesuaikan target produksi berikutnya ke kisaran 40 paket agar bahan Susu Oat (mudah basi) tidak menumpuk.",
            "Dengan laba kotor riil positif dan margin terjaga, fokuskan promosi 2 hari sebelum hari-H melalui siaran WhatsApp pelanggan lama.",
          ],
  },
  "karya-lokal": {
    key: "karya-lokal",
    businessName: "Toko Ritel Karya Lokal",
    businessTypeLabel: "Ritel / SKU Barang Jadi",
    outletLocation: "Outlet Pusat",
    promptExample:
      // Nilai uji gagal Rp85.000 hanya untuk simulasi cepat di UI (di luar fixture wajib PRD §8).
      "Siapkan 20 Paket Bundling Kampus harga Rp85.000, cek stok SKU, buat poster, dan batasi belanja maksimal Rp500.000.",
    offerName: "Paket Bundling Kampus",
    eventLabel: "Bundling Mahasiswa Baru",
    targetQty: 20,
    marginThresholdPct: 35,
    spendingLimitDefault: 500000,
    // Simulator-only convenience defaults outside PRD §8 (Preset B PRD §8: target 20, Rp100.000, limit Rp500.000).
    spendingLimitBlocked: 350000,
    hppIdr: 61500,
    failingPriceIdr: 85000, // Simulator-only failing price probe outside PRD §8.
    validPriceIdr: 100000,
    revisedPriceIdr: 110000,
    practicalOptions: [95000, 100000, 110000],
    components: [
      {
        name: "Kaos Polos",
        usageLabel: "1 pcs / paket (Butuh 20 pcs)",
        costIdr: 45000,
        stockLabel: "12 pcs tersedia",
        shortageLabel: "Kurang 8 pcs",
        isShort: true,
      },
      {
        name: "Tote Bag Kanvas",
        usageLabel: "1 pcs / paket (Butuh 20 pcs)",
        costIdr: 15000,
        stockLabel: "20 pcs tersedia",
        shortageLabel: "Cukup",
        isShort: false,
      },
      {
        name: "Polymailer",
        usageLabel: "1 pcs / paket (Butuh 20 pcs)",
        costIdr: 1500,
        stockLabel: "100 pcs tersedia",
        shortageLabel: "Cukup",
        isShort: false,
      },
    ],
    shortageItemName: "Kaos Polos",
    shortageQtyLabel: "8 pcs",
    suppliers: [
      {
        id: "konveksi-nusantara",
        name: "Konveksi Nusantara",
        packLabel: "Pack 5 pcs",
        packSizeBase: 5,
        unitLabel: "pcs",
        pricePerPackIdr: 220000,
        moqPacks: 2,
        leadTimeDays: 2,
        packsNeeded: 2,
        totalQtyBase: 10,
        excessQtyBase: 2,
        totalCostIdr: 440000,
        isDefault: true,
        varianceNote:
          "Harga PO setara Rp44.000/pcs, lebih hemat Rp1.000/pcs dibanding modal master Rp45.000/pcs.",
      },
    ],
    // Simulator-only convenience default outside PRD §8 (Preset B PRD §8 ends at PO & approval AT-15).
    defaultActualUnits: 18,
    copyWa: (priceFormatted, offerName, businessName) =>
      `Siap masuk kampus lebih rapi bareng ${offerName} dari ${businessName}! Sudah dapat Kaos Polos + Tote Bag Kanvas hanya ${priceFormatted}. Stok awal 20 paket, balas pesan ini untuk amankan ukuranmu.`,
    copyIg: (priceFormatted, offerName, businessName) =>
      `Bundling ringkas untuk aktivitas kampus dari ${businessName}: ${offerName} seharga ${priceFormatted}. Bahan nyaman, langsung siap kirim.`,
    evalAdvice: (pct) =>
      pct >= 90
        ? [
            "Penjualan bundling mencapai target tinggi. Sisa lebih beli 2 pcs Kaos Polos dari MOQ supplier dapat dipakai untuk stok reguler etalase.",
            "Harga PO Rp44.000/pcs dari Konveksi Nusantara lebih rendah dari modal master; pertimbangkan pembaruan biaya master SKU pada siklus berikutnya.",
          ]
        : [
            "Penjualan belum menyentuh target penuh. Evaluasi varian ukuran Kaos Polos yang paling lambat terjual sebelum menerbitkan PO ulang.",
            "Pertahankan batas margin 35% agar potongan bundling tetap memberi laba kotor sehat di atas Rp600.000.",
          ],
  },
};
