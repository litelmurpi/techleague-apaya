import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { createPgliteDb } from "./pglite";
import { insertPreset } from "./presets";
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

  it("deletes a whole workspace in one cascade", async () => {
    const db = await createPgliteDb();
    const preset = await insertPreset(db, "toko-ritel-karya-lokal", { isDemo: true });
    await db.delete(workspaces).where(eq(workspaces.id, preset.workspaceId));
    expect(await db.select().from(outlets).where(eq(outlets.id, preset.outletId))).toHaveLength(0);
  });
});
