import { formatQty, type BaseUnit } from "./umkm-engine";

export type AuditEntry = {
  id: string;
  action: string;
  actorRole: "OWNER" | "STAFF" | "SYSTEM";
  entityType: string;
  entityId: string;
  payload: Record<string, unknown> | null;
  createdAt: string;
};

const ACTION_LABEL: Record<string, string> = {
  PLAN_CREATED: "Rencana dibuat",
  PLAN_CREATE_DENIED: "Buat rencana ditolak",
  PLAN_MARGIN_FAILED: "Harga di bawah batas margin",
  PLAN_AWAITING_INPUT: "Rencana menunggu data",
  GUARDRAIL_BLOCKED: "Permintaan ditolak guardrail",
  HQ_CHAT_DENIED: "Chat HQ ditolak",
  PO_APPROVED: "PO disetujui",
  PO_APPROVE_REJECTED: "Persetujuan gagal",
  PO_APPROVE_DENIED: "Setujui PO ditolak",
  PO_REJECTED: "Draf PO ditolak pemilik",
  PO_REJECT_DENIED: "Tolak draf ditolak",
  PO_REVISED: "Draf PO direvisi",
  PO_REVISE_DENIED: "Revisi draf ditolak",
  EVALUATION_RECORDED: "Evaluasi dicatat",
  EVALUATION_RECORD_DENIED: "Catat evaluasi ditolak",
  BUSINESS_CREATED: "Usaha dibuat",
  ITEM_CREATED: "Komponen ditambahkan",
  ITEM_CREATE_DENIED: "Tambah komponen ditolak",
  ITEM_UPDATED: "Komponen diubah",
  ITEM_UPDATE_DENIED: "Ubah komponen ditolak",
  OFFER_CREATED: "Produk ditambahkan",
  OFFER_CREATE_DENIED: "Tambah produk ditolak",
  OFFER_UPDATED: "Produk diubah",
  OFFER_UPDATE_DENIED: "Ubah produk ditolak",
  QUOTE_CREATED: "Penawaran ditambahkan",
  QUOTE_CREATE_DENIED: "Tambah penawaran ditolak",
  QUOTE_UPDATED: "Penawaran diubah",
  QUOTE_UPDATE_DENIED: "Ubah penawaran ditolak",
  POLICY_UPDATED: "Kebijakan diubah",
  POLICY_UPDATE_DENIED: "Ubah kebijakan ditolak",
  AUTOMATION_CREATED: "Otomasi dibuat",
  AUTOMATION_CREATE_DENIED: "Buat otomasi ditolak",
  AUTOMATION_DELETED: "Otomasi dihapus",
  AUTOMATION_DELETE_DENIED: "Hapus otomasi ditolak",
  AUTOMATION_RUN: "Otomasi dijalankan",
  AUTOMATION_UPDATED: "Otomasi diubah",
  AUTOMATION_UPDATE_DENIED: "Ubah otomasi ditolak",
  AUTOMATION_RUN_DENIED: "Jalankan otomasi ditolak",
  REPORT_CREATED: "Laporan dibuat",
  TASK_CREATED: "Tugas staf dibuat",
  TASK_CREATE_DENIED: "Buat tugas ditolak",
  TASK_COMPLETED: "Tugas staf selesai",
  SALE_COMMITTED: "Penjualan",
  SALE_VOIDED: "Penjualan dibatalkan",
  SALE_VOID_DENIED: "Pembatalan ditolak",
  STOCK_RECEIVED: "Barang masuk",
  STOCK_ADJUSTED: "Stok dikoreksi",
  STOCK_ADJUST_DENIED: "Koreksi stok ditolak",
};
const ENTITY_LABEL: Record<string, string> = {
  promo_plan: "Rencana",
  po_draft: "Draf PO",
  purchase_order: "PO",
  sale: "Penjualan",
  stock_operation: "Mutasi stok",
  inventory_item: "Komponen",
  catalog_offer: "Produk",
  supplier_quote: "Penawaran",
  campaign_evaluation: "Evaluasi",
  automation: "Otomasi",
  report: "Laporan",
  staff_task: "Tugas staf",
  outlet: "Outlet",
};
/** Payload fields worth reading, in display order. Ids and flags are left out on purpose. */
const FIELD_LABEL: Record<string, string> = {
  source: "",
  poNumber: "",
  supplier: "",
  name: "",
  changes: "",
  items: "",
  targetQty: "target",
  price: "harga",
  newVersion: "versi",
  drafts: "draf PO",
  total: "total",
  actualUnitsSold: "terjual",
  revenue: "omzet",
  grossProfit: "laba kotor",
  status: "status draf",
  diff: "",
  reason: "alasan:",
  counted: "hasil hitung",
  note: "catatan:",
};

/** Unknown actions (from another builder) still show, by their code. */
export const auditActionLabel = (action: string) => ACTION_LABEL[action] ?? action;

export const auditTarget = (e: AuditEntry) => `${ENTITY_LABEL[e.entityType] ?? e.entityType} ${e.entityId.slice(0, 8)}`;

export function auditOutcome(action: string): "OK" | "DENIED" | "CONFLICT" | "BLOCKED" {
  if (action.endsWith("_DENIED")) return "DENIED";
  if (["GUARDRAIL_BLOCKED", "PLAN_MARGIN_FAILED", "PLAN_AWAITING_INPUT"].includes(action)) return "BLOCKED";
  return action === "PO_APPROVE_REJECTED" ? "CONFLICT" : "OK";
}

function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join(", ");
  if (typeof value === "object" && value !== null) {
    const { name, delta, unit } = value as { name?: string; delta?: number; unit?: BaseUnit };
    if (!name || typeof delta !== "number" || !unit) return "";
    return `${name} ${delta < 0 ? "−" : "+"}${formatQty(Math.abs(delta), unit)}`;
  }
  return value === null || value === undefined || value === "tetap" ? "" : String(value);
}

export function auditDetail(e: AuditEntry): string {
  const payload = e.payload ?? {};
  return Object.entries(FIELD_LABEL)
    .flatMap(([key, label]) => {
      const value = text(payload[key]);
      return value ? [label ? `${label} ${value}` : value] : [];
    })
    .join(" · ");
}
