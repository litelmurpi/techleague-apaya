// Bentuk data yang dibaca semua halaman, disusun dari jawaban server. Fungsi murni: tidak ada angka usaha yang dikarang di sini.
import { activeHours, type SalesAnalytics, type StockOutlook } from "@/lib/analytics-view";
import { auditDetail, auditOutcome, type AuditEntry } from "@/lib/audit-view";
import { toBusinessData, type ItemRow, type OfferDto, type OfferRow, type PolicyDto, type QuoteDto, type QuoteRow, type StockDto } from "@/lib/business-data";
import type { InboxItem } from "@/lib/inbox-view";
import type { Automation, Report, ReportType, StockFinding } from "@/lib/reports-view";
import type { ServerDraft } from "@/lib/server-drafts";
import { mergeServerPlans, type ServerPlan } from "@/lib/server-plans";
import type { ReportRecipients } from "@/lib/report-email-view";
import type { StaffList } from "@/lib/staff-view";
import type { StaffTask } from "@/lib/staff-task-view";
import { calculateOfferHpp, calculateStockAndPoDrafts, type BaseUnit, type Policy } from "@/lib/umkm-engine";
import type { AuditEvent, BusinessType, ChatMessage, PoDraft, PresetKey, PurchaseOrder as Po, Role, Workspace as Dasar } from "@/lib/workspace-model";

export type { Actor, AgentKey, AuditEvent, BusinessType, Card, ChatMessage, OpenPlan, PlanStatus, PoDraft, PromoPlan, Role, Route, TraceStep } from "@/lib/workspace-model";

/* ── jawaban server ── */
export type Sesi = {
  actor: { role: Role; userId: string };
  isDemo: boolean;
  workspace: { name: string; presetKey: PresetKey | null; expiresAt: string | null };
  ownBusiness: { id: string; name: string; businessType: BusinessType } | null;
  outlet: { id: string; name: string; businessType: BusinessType };
};
type StokDto = Pick<StockDto, "itemId" | "name" | "unit" | "available" | "version"> & Partial<StockDto>;
type MenuDto = OfferDto & { maxQty: number | null; unavailableReason: "NO_PRICE" | "DATA_INCOMPLETE" | "OUT_OF_STOCK" | null };
type MutasiDto = { movementId: string; itemId: string; name: string; unit: BaseUnit; kind: "SALE" | "VOID" | "RECEIPT" | "ADJUSTMENT"; delta: number; balanceAfter: number; reason: string | null; createdAt: string };
type PesananDto = { poRef: string; poNumber: string; orderedAt: string; lines: { itemId: string; name: string; unit: BaseUnit; ordered: number; received: number; remaining: number }[] };
type JualDto = { saleId: string; status: "COMMITTED" | "VOIDED"; version: number; lines: { offerId: string | null; name: string; qty: number; priceIdr: number }[]; totalIdr: number; promoRef: string | null; voidReason: string | null; createdAt: string };
type PromoDto = { planId: string; offerId: string; offerName: string; priceIdr: number; targetQty: number; maxQty: number | null };
type PoDto = { id: string; poNumber: string; draftId: string; supplierName: string; totalIdr: number; createdAt: string };
type Daftar<T> = { items: T[] };

/** Jawaban mentah per sumber. Yang khusus Pemilik tidak pernah diminta oleh akun Staf. */
export type Mentah = {
  stok: Daftar<StokDto>;
  menu: Daftar<MenuDto>;
  mutasi: Daftar<MutasiDto>;
  pesanan: Daftar<PesananDto>;
  jual: Daftar<JualDto>;
  promo: Daftar<PromoDto>;
  tugas: Daftar<StaffTask>;
  supplier: Daftar<QuoteDto>;
  batas: PolicyDto;
  chat: Daftar<ChatMessage> & { ai: boolean };
  draf: Daftar<ServerDraft>;
  rencana: Daftar<ServerPlan>;
  po: Daftar<PoDto>;
  kabar: Daftar<InboxItem>;
  laporan: Daftar<Report>;
  jadwal: Daftar<Automation> & { stockFindings: StockFinding[] };
  email: ReportRecipients;
  staf: StaffList;
  audit: Daftar<AuditEntry>;
};

/* ── bentuk di layar ── */
export type Bahan = ItemRow;
export type Menu = OfferRow & { maxQty: number | null; halangan: MenuDto["unavailableReason"] };
export type Penjualan = { id: string; version: number; at: number; baris: { offerId: string | null; nama: string; qty: number; hargaIdr: number }[]; totalIdr: number; promo: boolean; promoId: string | null; batal: boolean; alasanBatal?: string };
export type PromoKasir = { planId: string; offerId: string; offerName: string; priceIdr: number; targetQty: number; maks: number | null };
export type Pesanan = { id: string; poNumber: string; at: number; baris: { itemId: string; nama: string; unit: BaseUnit; dipesan: number; datang: number; sisa: number }[] };
export type BarisMutasi = { id: string; at: number; jenis: "TERJUAL" | "BATAL" | "DATANG" | "KOREKSI"; itemId: string; nama: string; unit: BaseUnit; delta: number; sisa: number; alasan?: string };
export type StokBahan = { itemId: string; nama: string; unit: BaseUnit; stok: number | null; status: "HABIS" | "MENIPIS" | "KOSONG" | "AMAN"; pakai: number | null; hariLagi: number | null; kirim: number | null };
export type TugasStaf = { id: string; version: number; judul: string; itemId?: string; dari: "OPS" | "OWNER"; dibuatAt: number; selesaiAt?: number; catatan?: string; hitung?: number; tercatat?: number | null; hasil: HasilHitung };
/** SAMA = cocok atau tanpa hitungan, BEDA = perlu diputuskan, BERES = stok sudah dikoreksi sesudahnya, LAMA = terlalu lama untuk dipastikan. */
export type HasilHitung = "SAMA" | "BEDA" | "BERES" | "LAMA";
export type JenisLaporan = "harian" | "bulanan";
export type Rangkum = { omzet: number; modal: number; laba: number; porsi: number; transaksi: number; menu: { nama: string; cup: number; omzet: number; laba: number; margin: number }[] };
export type Laporan = Rangkum & { id: string; jenis: JenisLaporan; dari: string; sampai: string; at: number; hari: number; hariTercatat: number; diulang: boolean; catatanAi: string | null };
export type Jadwal = { id: string; version: number; jenis: JenisLaporan; jam: string; nyala: boolean; berikut: number | null };
/** Bahan yang ditemukan menipis oleh pemantau stok, dengan angka saat ditemukan. `selesaiAt` terisi setelah stoknya aman lagi. */
export type TemuanStok = { id: string; nama: string; unit: BaseUnit; stok: number; butuh: number; at: number; selesaiAt: number | null };
export type Kabar = { id: string; jenis: "STOK" | "BELANJA" | "LAPORAN" | "TUGAS"; judul: string; isi: string; tunggu: boolean; baru: boolean; at: number; draftId?: string };
export type PurchaseOrder = Po & { datang: "BELUM" | "SEBAGIAN" | "LENGKAP" };

export type Workspace = Omit<Dasar, "items" | "offers" | "quotes" | "policy" | "purchaseOrders" | "automations" | "automationRuns" | "seq" | "draftTtlMs" | "createdAt"> & {
  items: Bahan[];
  offers: Menu[];
  quotes: QuoteRow[];
  /** Batas usaha hanya dibaca Pemilik; di akun Staf isinya kosong dan tidak ditampilkan. */
  policy: Policy & { version?: number };
  purchaseOrders: PurchaseOrder[];
  isDemo: boolean;
  aiAktif: boolean;
  sales: Penjualan[];
  promoKasir: PromoKasir[];
  pesanan: Pesanan[];
  mutasi: BarisMutasi[];
  staffTasks: TugasStaf[];
  kabar: Kabar[];
  laporan: Laporan[];
  jadwal: Jadwal[];
  temuanStok: TemuanStok[];
  emailLaporan: ReportRecipients;
  staf: StaffList;
};

const ms = (iso: string) => Date.parse(iso);
const JENIS_LAPORAN: Record<ReportType, JenisLaporan> = { DAILY_REPORT: "harian", MONTHLY_REPORT: "bulanan" };
const JENIS_MUTASI = { SALE: "TERJUAL", VOID: "BATAL", RECEIPT: "DATANG", ADJUSTMENT: "KOREKSI" } as const;
const JENIS_KABAR = { STOCK: "STOK", PO_DRAFT: "BELANJA", REPORT: "LAPORAN", TASK: "TUGAS" } as const;
export const MAKS_MUTASI = 200;

function keDraf(d: ServerDraft, rencana: ServerPlan[]): PoDraft {
  return {
    id: d.id, planId: d.planId, planVersion: d.planVersion, offerName: d.offerName, supplierId: d.items.items[0]?.supplierId ?? null, supplierName: d.supplierName,
    items: d.items.items, unsourced: d.items.unsourced, totalIdr: d.totalIdr, planTotalIdr: d.planTotalIdr, spendingLimitIdr: d.spendingLimitIdr, status: d.status,
    blockReasons: d.blockReasons, staleDiff: d.staleDiff, sourceDataHash: "", snapshot: {} as PoDraft["snapshot"], // cap sumber tetap di server
    createdAt: ms(d.createdAt), expiresAt: ms(d.expiresAt), decidedAt: d.decidedAt ? ms(d.decidedAt) : null, rejectReason: d.reason, poNumber: d.poNumber,
    supersededBy: rencana.find((p) => p.supersedesPlanId === d.planId)?.id ?? null,
  };
}

export function hasilHitung(t: Pick<StaffTask, "item" | "observedQty" | "recordedQty" | "completedAt">, mutasi: Pick<BarisMutasi, "itemId" | "jenis" | "at">[]): HasilHitung {
  if (!t.item || !t.completedAt || t.observedQty === null || t.observedQty === t.recordedQty) return "SAMA";
  const selesai = ms(t.completedAt);
  if (mutasi.some((m) => m.itemId === t.item!.itemId && m.jenis === "KOREKSI" && m.at >= selesai)) return "BERES";
  // Buku stok yang terbaca hanya yang terbaru. Kalau tidak sampai ke waktu hitungnya, koreksi lama bisa terlewat.
  return mutasi.length >= MAKS_MUTASI && mutasi.at(-1)!.at > selesai ? "LAMA" : "BEDA";
}

/** Rencana dari server tanpa rincian resep dan bahan; dihitung lagi dari data usaha yang sekarang dengan mesin yang sama. */
function lengkapiRencana(ws: Dasar): Dasar["plans"] {
  return ws.plans.map((p) => {
    const offer = ws.offers.find((o) => o.id === p.offerId);
    const hpp = offer ? calculateOfferHpp(offer, ws.items) : null;
    // Resep yang sudah berubah tidak lagi menjelaskan modal rencana ini.
    const hppLines = hpp?.ok && hpp.hppIdr === p.hppIdr ? hpp.lines : [];
    const berjalan = ["AWAITING_APPROVAL", "BLOCKED", "STALE", "READY", "EXECUTED"].includes(p.status) && !ws.evaluations.some((e) => e.planId === p.id);
    return { ...p, hppLines, stock: offer && berjalan ? calculateStockAndPoDrafts({ offer, items: ws.items, quotes: ws.quotes, targetQty: p.targetQty, policy: ws.policy }) : null };
  });
}

export function susun(sesi: Sesi, m: Partial<Mentah>): Workspace {
  const stok = m.stok ?? { items: [] }, menu = m.menu ?? { items: [] };
  // Yang diterima Pemilik lengkap dengan biaya dan jenisnya; baris Staf tidak punya kolom itu.
  const usaha = sesi.actor.role === "OWNER" && m.supplier && m.batas ? toBusinessData(stok as { items: StockDto[] }, menu, m.supplier, m.batas) : null;
  const items: Bahan[] = usaha?.items ?? stok.items.map((i) => ({ id: i.itemId, name: i.name, kind: "RAW_MATERIAL", baseUnit: i.unit, unitCostIdr: null, stock: i.available, isPerishable: false, stockVersion: i.version }));
  const offers: Menu[] = menu.items.map(({ id, name, isBundle, priceIdr, active, version, components, maxQty, unavailableReason }) => ({ id, name, isBundle, priceIdr, active, version, components: components.map(({ itemId, qty, unit }) => ({ itemId, qty, unit })), maxQty, halangan: unavailableReason }));
  const policy = usaha?.policy ?? { marginThresholdPct: 0, spendingLimitIdr: null };
  const rencana = m.rencana?.items ?? [];
  const mutasi = (m.mutasi?.items ?? []).map((x): BarisMutasi => ({ id: x.movementId, at: ms(x.createdAt), jenis: JENIS_MUTASI[x.kind], itemId: x.itemId, nama: x.name, unit: x.unit, delta: x.delta, sisa: x.balanceAfter, alasan: x.reason ?? undefined }));
  const pesanan = (m.pesanan?.items ?? []).map((p): Pesanan => ({ id: p.poRef, poNumber: p.poNumber, at: ms(p.orderedAt), baris: p.lines.map((l) => ({ itemId: l.itemId, nama: l.name, unit: l.unit, dipesan: l.ordered, datang: l.received, sisa: l.remaining })) }));

  const dasar = mergeServerPlans({
    id: sesi.outlet.id, presetKey: sesi.workspace.presetKey ?? "custom", name: sesi.workspace.name.replace(/ \(Demo\)$/, ""), outletName: sesi.outlet.name, businessType: sesi.outlet.businessType,
    policy, items, offers, quotes: usaha?.quotes ?? [], plans: [], drafts: (m.draf?.items ?? []).map((d) => keDraf(d, rencana)), purchaseOrders: [], posters: [], evaluations: [],
    audit: (m.audit?.items ?? []).map((e): AuditEvent => ({ id: e.id, at: ms(e.createdAt), actor: e.actorRole, action: e.action, target: "", detail: auditDetail(e), outcome: auditOutcome(e.action) })),
    automations: [], automationRuns: [], chat: m.chat?.items ?? [], seq: 0, draftTtlMs: 0, createdAt: 0,
  }, rencana, m.draf?.items ?? []);

  return {
    id: dasar.id, presetKey: dasar.presetKey, name: dasar.name, outletName: dasar.outletName, businessType: dasar.businessType,
    items, offers, quotes: usaha?.quotes ?? [], policy, plans: lengkapiRencana(dasar), drafts: dasar.drafts, posters: dasar.posters, evaluations: dasar.evaluations, audit: dasar.audit, chat: dasar.chat,
    isDemo: sesi.isDemo, aiAktif: m.chat?.ai ?? false,
    purchaseOrders: [...(m.po?.items ?? [])].reverse().map((p) => {
      const buka = pesanan.find((x) => x.id === p.id);
      return { ...p, idempotencyKey: "", approvedBy: "OWNER" as const, createdAt: ms(p.createdAt), datang: !buka ? "LENGKAP" as const : buka.baris.some((b) => b.datang > 0) ? "SEBAGIAN" as const : "BELUM" as const };
    }),
    sales: (m.jual?.items ?? []).map((s) => ({ id: s.saleId, version: s.version, at: ms(s.createdAt), baris: s.lines.map((l) => ({ offerId: l.offerId, nama: l.name, qty: l.qty, hargaIdr: l.priceIdr })), totalIdr: s.totalIdr, promo: !!s.promoRef, promoId: s.promoRef, batal: s.status === "VOIDED", alasanBatal: s.voidReason ?? undefined })),
    promoKasir: (m.promo?.items ?? []).map(({ planId, offerId, offerName, priceIdr, targetQty, maxQty }) => ({ planId, offerId, offerName, priceIdr, targetQty, maks: maxQty })),
    pesanan, mutasi,
    staffTasks: (m.tugas?.items ?? []).map((t) => ({
      id: t.id, version: t.version, judul: t.title, itemId: t.item?.itemId, dari: t.createdFrom, dibuatAt: ms(t.createdAt), selesaiAt: t.completedAt ? ms(t.completedAt) : undefined,
      catatan: t.note ?? undefined, hitung: t.observedQty ?? undefined, tercatat: t.recordedQty, hasil: hasilHitung(t, mutasi),
    })),
    kabar: (m.kabar?.items ?? []).map((k) => ({ id: k.id, jenis: JENIS_KABAR[k.kind], judul: k.title, isi: k.aiSummary ? `${k.detail} ${k.aiSummary}` : k.detail, tunggu: k.status === "OPEN", baru: k.isNew, at: ms(k.createdAt), draftId: k.resultRefs.find((r) => r.entityType === "po_draft")?.id })),
    laporan: (m.laporan?.items ?? []).map((r) => ({
      id: r.id, jenis: JENIS_LAPORAN[r.jobType], dari: r.period.from, sampai: r.period.to, at: ms(r.createdAt), hari: r.metrics.days, hariTercatat: r.metrics.observedDays, diulang: r.trigger === "CORRECTION", catatanAi: r.aiSummary,
      ...keRangkum(r.metrics, r.metrics.products),
    })),
    jadwal: (m.jadwal?.items ?? []).map((j) => ({ id: j.id, version: j.version, jenis: JENIS_LAPORAN[j.jobType], jam: j.runAt, nyala: j.enabled, berikut: j.nextDueAt ? ms(j.nextDueAt) : null })),
    staf: m.staf ?? { items: [], invites: [] },
    emailLaporan: m.email ?? { items: [], enabled: false },
    temuanStok: (m.jadwal?.stockFindings ?? []).map((t) => ({ id: t.id, nama: t.name, unit: t.unit, stok: t.available, butuh: t.requiredQty, at: ms(t.openedAt), selesaiAt: t.closedAt ? ms(t.closedAt) : null })),
  };
}

/* ── angka penjualan ── */
type Angka = { units: number; revenueIdr: number; cogsIdr: number; grossProfitIdr: number };
const keRangkum = (t: Angka & { transactions: number }, produk: (Angka & { name: string })[]): Rangkum => ({
  omzet: t.revenueIdr, modal: t.cogsIdr, laba: t.grossProfitIdr, porsi: t.units, transaksi: t.transactions,
  menu: produk.map((p) => ({ nama: p.name, cup: p.units, omzet: p.revenueIdr, laba: p.grossProfitIdr, margin: p.revenueIdr ? p.grossProfitIdr / p.revenueIdr : 0 })).sort((a, b) => b.laba - a.laba),
});

export type AngkaTitik = { omzet: number; modal: number; porsi: number; transaksi: number };
/** Satu hari atau satu jam. `lalu` = titik yang sama pada periode sebelumnya. `kosong` = belum terjadi atau belum tercatat, beda dengan nol. `berjalan` = belum selesai. */
export type Titik = AngkaTitik & { at: string; lalu: AngkaTitik | null; kosong: boolean; berjalan: boolean };
export type Ringkas = Rangkum & { dari: string; sampai: string; margin: number; naikOmzet: number | null; naikLaba: number | null; perJam: boolean; titik: Titik[]; lalu: AngkaTitik | null; stok: StokBahan[]; pola: Pola | null; contoh: boolean };
export type Pola = { pekan: number; kerja: number; hariPekan: number; hariKerja: number };

const NOL: AngkaTitik = { omzet: 0, modal: 0, porsi: 0, transaksi: 0 };
const angka = (t: Angka & { transactions: number }): AngkaTitik => ({ omzet: t.revenueIdr, modal: t.cogsIdr, porsi: t.units, transaksi: t.transactions });
const naik = (a: number, b?: number) => (b ? (a - b) / Math.abs(b) : null);
const STATUS_STOK = { OUT: "HABIS", LOW: "MENIPIS", UNKNOWN: "KOSONG", OK: "AMAN" } as const;
const keStok = (s: StockOutlook): StokBahan => ({ itemId: s.itemId, nama: s.name, unit: s.unit, stok: s.available, status: STATUS_STOK[s.status], pakai: s.avgDailyUse, hariLagi: s.daysLeft, kirim: s.leadTimeDays });

export function keRingkas(a: SalesAnalytics): Ringkas {
  const perJam = a.granularity === "hour", r = keRangkum(a.actual, a.products), lalu = a.previous && angka(a.previous);
  const jam = perJam ? activeHours(a.series) : a.series;
  const sekarang = perJam ? new Date(ms(a.asOf) + 7 * 3_600_000).toISOString().slice(0, 13) : a.today;
  const pola = a.insights.find((i) => i.kind === "WEEKDAY_WEEKEND_DEMAND" && i.status === "CURRENT")?.value;
  return {
    ...r, dari: a.actual.period.from, sampai: a.actual.period.to, margin: r.omzet ? r.laba / r.omzet : 0, perJam, lalu,
    naikOmzet: naik(r.omzet, lalu?.omzet), naikLaba: naik(r.laba, lalu ? lalu.omzet - lalu.modal : undefined),
    // Hari tanpa penjualan tetap punya jam buka untuk digambar.
    titik: (jam.length ? jam : a.series.slice(7, 22)).map((p) => ({ at: p.at, ...(p.sales ? angka(p.sales) : NOL), lalu: p.previous && angka(p.previous), kosong: !p.sales, berjalan: p.at === sekarang })),
    stok: a.stock.map(keStok), contoh: a.actual.sourceKind === "synthetic",
    pola: pola ? { pekan: pola.weekendMeanUnits, kerja: pola.weekdayMeanUnits, hariPekan: pola.weekendDays, hariKerja: pola.weekdayDays } : null,
  };
}

/** Status stok untuk Staf: tanpa supplier dan perkiraan. Yang menipis diketahui dari tugas periksa yang masih terbuka. */
export function stokStaf(ws: Pick<Workspace, "items" | "staffTasks">): StokBahan[] {
  const urut = { HABIS: 0, MENIPIS: 1, KOSONG: 2, AMAN: 3 };
  return ws.items.map((b): StokBahan => ({
    itemId: b.id, nama: b.name, unit: b.baseUnit, stok: b.stock, pakai: null, hariLagi: null, kirim: null,
    status: b.stock === null ? "KOSONG" : b.stock <= 0 ? "HABIS" : ws.staffTasks.some((t) => t.itemId === b.id && t.dari === "OPS" && !t.selesaiAt) ? "MENIPIS" : "AMAN",
  })).sort((a, b) => urut[a.status] - urut[b.status] || a.nama.localeCompare(b.nama));
}
