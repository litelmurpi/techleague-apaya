import { describe, expect, it } from "vitest";
import { auditActionLabel, auditDetail, auditOutcome, auditTarget, type AuditEntry } from "./audit-view";

const entry = (over: Partial<AuditEntry>): AuditEntry => ({
  id: "1",
  action: "PO_APPROVED",
  actorRole: "OWNER",
  entityType: "purchase_order",
  entityId: "00b34b6f-1111-4222-8333-444455556666",
  payload: null,
  createdAt: "2026-12-24T00:00:00.000Z",
  ...over,
});

describe("audit view", () => {
  it("reads like a sentence and leaves ids and flags out", () => {
    const e = entry({ payload: { poNumber: "PO-1", draftId: "x", supplier: "FreshDairy", total: "Rp240.000", stockChanged: false } });
    expect(auditDetail(e)).toBe("PO-1 · FreshDairy · total Rp240.000");
    expect(auditTarget(e)).toBe("PO 00b34b6f");
  });

  it("shows stock changes with sign and unit, and skips unchanged revision fields", () => {
    expect(auditDetail(entry({ payload: { reason: "Tumpah", items: [{ name: "Susu Oat", delta: -300, unit: "ml" }] } }))).toBe(
      "Susu Oat −300 ml · alasan: Tumpah"
    );
    expect(auditDetail(entry({ payload: { price: "tetap", targetQty: "50 → 40", newVersion: 2 } }))).toBe("target 50 → 40 · versi 2");
  });

  it("classifies outcomes and falls back to the raw code for unknown actions", () => {
    expect(auditOutcome("SALE_VOID_DENIED")).toBe("DENIED");
    expect(auditOutcome("PO_APPROVE_REJECTED")).toBe("CONFLICT");
    expect(auditOutcome("PO_REJECTED")).toBe("OK");
    expect(auditOutcome("PLAN_MARGIN_FAILED")).toBe("BLOCKED");
    expect(auditOutcome("GUARDRAIL_BLOCKED")).toBe("BLOCKED");
    expect(auditActionLabel("SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(auditDetail(entry({ payload: null }))).toBe("");
  });
});
