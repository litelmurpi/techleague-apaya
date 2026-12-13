import "dotenv/config";
import { db } from "./index";
import {
  workspaces,
  outlets,
  inventoryItems,
  inventorySnapshots,
  catalogOffers,
  offerComponents,
  supplierQuotes,
} from "./schema";

export async function seedPresets() {
  // Preset A: Kedai Kopi Senja (F&B)
  const [wsA] = await db
    .insert(workspaces)
    .values({
      name: "Kedai Kopi Senja (Demo)",
      isDemo: true,
      presetKey: "kedai-kopi-senja",
    })
    .returning();

  const [outletA] = await db
    .insert(outlets)
    .values({
      workspaceId: wsA.id,
      name: "Kedai Kopi Senja",
      businessType: "FNB",
      marginThresholdPct: "35.00",
      spendingLimitIdr: 300000,
    })
    .returning();

  const [oatMilk, espressoBase, packagingCup, matchaPowder, caramelSyrup] = await db
    .insert(inventoryItems)
    .values([
      {
        outletId: outletA.id,
        name: "Susu Oat",
        itemKind: "RAW_MATERIAL",
        baseUnit: "ml",
        unitCostIdr: "24.0000", // 300 ml = Rp7.200
        isPerishable: true,
      },
      {
        outletId: outletA.id,
        name: "Espresso & Gula Aren",
        itemKind: "RAW_MATERIAL",
        baseUnit: "pcs",
        unitCostIdr: "3800.0000",
        isPerishable: false,
      },
      {
        outletId: outletA.id,
        name: "Cup & Kemasan Paket",
        itemKind: "PACKAGING",
        baseUnit: "pcs",
        unitCostIdr: "1500.0000",
        isPerishable: false,
      },
      {
        outletId: outletA.id,
        name: "Bubuk Matcha",
        itemKind: "RAW_MATERIAL",
        baseUnit: "g",
        unitCostIdr: null, // AT-02: missing cost
        isPerishable: false,
      },
      {
        outletId: outletA.id,
        name: "Sirup Karamel",
        itemKind: "RAW_MATERIAL",
        baseUnit: "ml",
        unitCostIdr: "40.0000",
        isPerishable: false,
      },
    ])
    .returning();

  await db.insert(inventorySnapshots).values([
    { inventoryItemId: oatMilk.id, stockBaseUnit: "5000" }, // 5 L
    { inventoryItemId: espressoBase.id, stockBaseUnit: "100" },
    { inventoryItemId: packagingCup.id, stockBaseUnit: "100" },
    { inventoryItemId: matchaPowder.id, stockBaseUnit: "500" },
    { inventoryItemId: caramelSyrup.id, stockBaseUnit: "0" }, // AT-05: 0 stock, no supplier
  ]);

  await db.insert(supplierQuotes).values([
    {
      outletId: outletA.id,
      inventoryItemId: oatMilk.id,
      supplierName: "FreshDairy",
      packSizeBaseUnit: "1000", // 1 L
      packUnitLabel: "Botol 1L",
      pricePerPackIdr: 24000,
      moqPacks: 5,
      leadTimeDays: 1,
      isActive: true,
    },
    {
      outletId: outletA.id,
      inventoryItemId: oatMilk.id,
      supplierName: "KopiSupply",
      packSizeBaseUnit: "2000", // 2 L
      packUnitLabel: "Jerigen 2L",
      pricePerPackIdr: 52000,
      moqPacks: 3,
      leadTimeDays: 1,
      isActive: true,
    },
  ]);

  const [paketWisuda, matchaLatte] = await db
    .insert(catalogOffers)
    .values([
      { outletId: outletA.id, name: "Paket Wisuda", isBundle: true },
      { outletId: outletA.id, name: "Matcha Latte", isBundle: false },
    ])
    .returning();

  await db.insert(offerComponents).values([
    // Paket Wisuda: 7200 + 3800 + 1500 = Rp12.500 HPP
    { offerId: paketWisuda.id, inventoryItemId: oatMilk.id, qtyBaseUnit: "300" },
    { offerId: paketWisuda.id, inventoryItemId: espressoBase.id, qtyBaseUnit: "1" },
    { offerId: paketWisuda.id, inventoryItemId: packagingCup.id, qtyBaseUnit: "1" },
    // Matcha Latte (AT-02)
    { offerId: matchaLatte.id, inventoryItemId: matchaPowder.id, qtyBaseUnit: "15" },
    { offerId: matchaLatte.id, inventoryItemId: oatMilk.id, qtyBaseUnit: "200" },
  ]);

  // Preset B: Toko Ritel Karya Lokal (Retail)
  const [wsB] = await db
    .insert(workspaces)
    .values({
      name: "Toko Ritel Karya Lokal (Demo)",
      isDemo: true,
      presetKey: "toko-ritel-karya-lokal",
    })
    .returning();

  const [outletB] = await db
    .insert(outlets)
    .values({
      workspaceId: wsB.id,
      name: "Toko Ritel Karya Lokal",
      businessType: "RETAIL",
      marginThresholdPct: "35.00",
      spendingLimitIdr: 500000,
    })
    .returning();

  const [kaosPolos, toteBag, polymailer] = await db
    .insert(inventoryItems)
    .values([
      {
        outletId: outletB.id,
        name: "Kaos Polos",
        itemKind: "SKU_PRODUCT",
        baseUnit: "pcs",
        unitCostIdr: "45000.0000",
        isPerishable: false,
      },
      {
        outletId: outletB.id,
        name: "Tote Bag Kanvas",
        itemKind: "SKU_PRODUCT",
        baseUnit: "pcs",
        unitCostIdr: "15000.0000",
        isPerishable: false,
      },
      {
        outletId: outletB.id,
        name: "Polymailer",
        itemKind: "PACKAGING",
        baseUnit: "pcs",
        unitCostIdr: "1500.0000",
        isPerishable: false,
      },
    ])
    .returning();

  await db.insert(inventorySnapshots).values([
    { inventoryItemId: kaosPolos.id, stockBaseUnit: "12" },
    { inventoryItemId: toteBag.id, stockBaseUnit: "20" },
    { inventoryItemId: polymailer.id, stockBaseUnit: "100" },
  ]);

  await db.insert(supplierQuotes).values([
    {
      outletId: outletB.id,
      inventoryItemId: kaosPolos.id,
      supplierName: "Konveksi Nusantara",
      packSizeBaseUnit: "5",
      packUnitLabel: "Pack 5 pcs",
      pricePerPackIdr: 220000,
      moqPacks: 2,
      leadTimeDays: 2,
      isActive: true,
    },
  ]);

  const [bundlingKampus] = await db
    .insert(catalogOffers)
    .values([{ outletId: outletB.id, name: "Paket Bundling Kampus", isBundle: true }])
    .returning();

  await db.insert(offerComponents).values([
    { offerId: bundlingKampus.id, inventoryItemId: kaosPolos.id, qtyBaseUnit: "1" },
    { offerId: bundlingKampus.id, inventoryItemId: toteBag.id, qtyBaseUnit: "1" },
    { offerId: bundlingKampus.id, inventoryItemId: polymailer.id, qtyBaseUnit: "1" },
  ]);

  return { outletA, outletB };
}

if (require.main === module) {
  seedPresets()
    .then((res) => {
      console.log("Seeded presets:", res.outletA.name, "&", res.outletB.name);
      process.exit(0);
    })
    .catch((err) => {
      console.error("Seed failed:", err);
      process.exit(1);
    });
}
