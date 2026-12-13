import { describe, it, expect } from "vitest";
import * as schema from "./schema";

describe("Database schema", () => {
  it("exports all core UMKM and HITL tables", () => {
    expect(schema.workspaces).toBeDefined();
    expect(schema.outlets).toBeDefined();
    expect(schema.inventoryItems).toBeDefined();
    expect(schema.catalogOffers).toBeDefined();
    expect(schema.poDrafts).toBeDefined();
    expect(schema.purchaseOrders).toBeDefined();
    expect(schema.campaignEvaluations).toBeDefined();
    expect(schema.auditEvents).toBeDefined();
  });
});
