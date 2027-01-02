import type { DraftStatus } from "./umkm-engine";
import type { PoDraft } from "./workspace-model";

/** One PO draft as GET /api/drafts returns it. */
export type ServerDraft = Pick<PoDraft, "id" | "planId" | "planVersion" | "offerName" | "supplierName" | "totalIdr" | "planTotalIdr" | "spendingLimitIdr" | "blockReasons" | "staleDiff" | "poNumber"> & {
  status: DraftStatus;
  targetQty: number;
  priceIdr: number;
  items: Pick<PoDraft, "items" | "unsourced">;
  reason: string | null;
  expiresAt: string;
  decidedAt: string | null;
  createdAt: string;
};
