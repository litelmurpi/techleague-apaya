import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { presetKedaiKopiPagi } from "@/lib/workspace-model";
import { createPgliteDb } from "./pglite";
import { PRESETS, insertPreset } from "./presets";
import { inventoryItems, inventorySnapshots, outlets, workspaces } from "./schema";

describe("embedded Postgres + migrations", () => {
  it("applies the committed migrations and loads the Kedai Kopi Senja preset", async () => {
    const db = await createPgliteDb();
    const preset = await insertPreset(db, "kedai-kopi-senja", { isDemo: true });

    const [outlet] = await db.select().from(outlets).where(eq(outlets.id, preset.outletId));
    expect(outlet.spendingLimitIdr).toBe(300_000);
    expect(Number(outlet.marginThresholdPct)).toBe(35);

    const [oat] = await db.select().from(inventoryItems).where(eq(inventoryItems.id, preset.itemIds["Susu Oat"]));
    const [oatStock] = await db
      .select()
      .from(inventorySnapshots)
      .where(eq(inventorySnapshots.inventoryItemId, oat.id));
    expect(Number(oatStock.stockBaseUnit)).toBe(5000); // 5 L
  });

  it("the browser simulation of Kedai Kopi Pagi has the figures of the server preset", () => {
    const ws = presetKedaiKopiPagi(0);
    const server = PRESETS["kedai-kopi-pagi"];
    const name = (id: string) => ws.items.find((i) => i.id === id)!.name;
    for (const i of ws.items) {
      const s = server.items.find((x) => x.name === i.name)!;
      expect([Number(s.cost), Number(s.stock), s.unit, s.kind, !!s.perishable]).toEqual([i.unitCostIdr, i.stock, i.baseUnit, i.kind, i.isPerishable]);
    }
    for (const o of ws.offers) {
      expect(server.offers.find((x) => x.name === o.name)!.components.map((c) => [c.item, Number(c.qty)])).toEqual(o.components.map((c) => [name(c.itemId), c.qty]));
    }
    for (const q of ws.quotes) {
      expect(server.quotes.find((x) => x.supplier === q.supplierName && x.item === name(q.itemId))).toMatchObject({ pack: String(q.packSize), price: q.pricePerPackIdr, moq: q.moqPacks, lead: q.leadTimeDays });
    }
  });

  it("deletes a whole workspace in one cascade", async () => {
    const db = await createPgliteDb();
    const preset = await insertPreset(db, "toko-ritel-karya-lokal", { isDemo: true });
    await db.delete(workspaces).where(eq(workspaces.id, preset.workspaceId));
    expect(await db.select().from(outlets).where(eq(outlets.id, preset.outletId))).toHaveLength(0);
  });
});
