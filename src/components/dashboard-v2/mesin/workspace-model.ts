// Workspace model: presets, HITL state machine and the deterministic HQ agent.
// Every transition is a pure function (state in, new state out). `now` is always passed in.

import type { Langkah } from "../alur";
import type { AturanChat } from "../percakapan";
import type { JenisLaporan, MutasiStok, TemuanStok, TugasStaf } from "../operasional";
import { rangkum, tgl } from "../penjualan";
import {
  buildSourceSnapshot,
  calculateOfferHpp,
  calculateStockAndPoDrafts,
  diffSnapshots,
  evaluateCampaign,evaluateMargin,
  formatPct,
  formatQty,
  formatRupiah,
  hashSnapshot,
  wibDateKey,
  type CampaignEvaluation,
  type RecordedSales,
  type CatalogOffer,
  type DraftItem,
  type DraftStatus,
  type HppLine,
  type InventoryItem,
  type MarginResult,
  type Policy,
  type SourceSnapshot,
  type StockPlan,
  type SupplierQuote
} from "./umkm-engine";

export type Role = "OWNER" | "STAFF";
export type Actor = Role | "AGENT" | "SYSTEM";
export type BusinessType = "FNB" | "RETAIL" | "BAKERY" | "OTHER";
export type PresetKey = "kedai-kopi-senja" | "kedai-kopi-pagi" | "toko-ritel-karya-lokal" | "custom";
export type AgentKey = "HQ" | "FINANCE" | "OPS" | "CREATIVE";
export type Route = "HQ" | "FINANCE" | "OPS" | "CREATIVE" | "ALL";

export const BUSINESS_TYPE_LABEL: Record<BusinessType, string> = {
  FNB: "F&B",
  RETAIL: "Ritel",
  BAKERY: "Bakery",
  OTHER: "Lainnya",
};

export type PlanStatus = "AWAITING_PRICE" | "READY" | "AWAITING_APPROVAL" | "BLOCKED" | "EXECUTED" | "SUPERSEDED" | "STALE" | "REJECTED";

export type PromoPlan = {
  id: string;
  automationId?: string;
  /** Belanja dari prakiraan: daftar bahannya sendiri, bukan menu di katalog. */
  prakiraan?: CatalogOffer;
  version: number;
  offerId: string;
  offerName: string;
  targetQty: number;
  priceIdr: number;
  hppIdr: number;
  hppLines: HppLine[];
  margin: MarginResult;
  stock: StockPlan | null;
  budgetIdr: number | null;
  status: PlanStatus;
  draftIds: string[];
  posterId: string | null;
  createdAt: number;
  /** Stored on the server: its drafts live in Persetujuan, not in this browser workspace. */
  onServer?: true;
  /** What the till sold under this promo; only known for a plan on the server. */
  posSales?: RecordedSales & { ref: string };
};

export type PoDraft = {
  id: string;
  planId: string;
  planVersion: number;
  offerName: string;
  supplierId: string | null;
  supplierName: string;
  items: DraftItem[];
  unsourced: { itemId: string; itemName: string; shortage: number; baseUnit: InventoryItem["baseUnit"] }[];
  totalIdr: number;
  planTotalIdr: number;
  spendingLimitIdr: number | null;
  status: DraftStatus;
  blockReasons: string[];
  sourceDataHash: string;
  snapshot: SourceSnapshot;
  staleDiff: string[];
  createdAt: number;
  expiresAt: number;
  decidedAt: number | null;
  rejectReason: string | null;
  poNumber: string | null;
  supersededBy: string | null;
};

export type PurchaseOrder = {
  id: string;
  poNumber: string;
  draftId: string;
  idempotencyKey: string;
  approvedBy: Role;
  supplierName: string;
  totalIdr: number;
  createdAt: number;
  /** Diisi saat barang diterima; stok bertambah pada saat yang sama. */
  receivedAt?: number;
  /** Jumlah yang sudah datang per bahan, kalau dikirim bertahap. */
  diterima?: Record<string, number>;
};

export type Poster = {
  id: string;
  planId: string;
  planVersion: number;
  offerName: string;
  businessName: string;
  priceIdr: number;
  targetQty: number;
  status: "CURRENT" | "OUTDATED";
  copyWa: string;
  copyIg: string;
  createdAt: number;
};

export type EvaluationRecord = CampaignEvaluation & {
  id: string;
  planId: string;
  planVersion: number;
  offerName: string;
  isSynthetic: boolean;
  /** Absent on evaluations made in the browser simulation. */
  source?: "POS" | "MANUAL";
  posUnits?: number;
  recommendations: string[];
  createdAt: number;
};

export type AuditEvent = {
  id: string;
  at: number;
  actor: Actor;
  action: string;
  target: string;
  detail: string;
  outcome: "OK" | "DENIED" | "CONFLICT" | "BLOCKED";
};

export const AUTOMATION_CADENCE = {
  daily: { label: "Harian", days: "Setiap hari" },
  weekdays: { label: "Hari kerja", days: "Sen–Jum" },
  weekly: { label: "Mingguan", days: "Senin" },
  monthly: { label: "Bulanan", days: "Tgl 1" },
};

export const AUTOMATION_AGENT: Record<AgentKey, string> = {
  OPS: "Ops Agent", FINANCE: "Finance Agent", CREATIVE: "Creative Agent", HQ: "HQ Orchestrator",
};

export const AUTOMATION_DESTINATION = {
  approval: "Approval Queue (HITL)", inbox: "Inbox HQ",
};

export type AutomationInput = {
  name: string;
  cadence: keyof typeof AUTOMATION_CADENCE;
  time: string;
  agent: AgentKey;
  destination: keyof typeof AUTOMATION_DESTINATION;
  prompt: string;
  /** Hari pilihan sendiri (0 = Minggu). Bila diisi, menggantikan pola hari dari cadence. */
  days?: number[];
  /** Pengingat bebas: prompt dikirim apa adanya, bukan ringkasan belanja. */
  note?: boolean;
  /** Laporan penjualan: kemarin, 7 hari terakhir (mingguan), atau bulan lalu (bulanan). */
  report?: boolean;
  /** Alamat yang ikut menerima hasilnya, selain tujuan di aplikasi. */
  email?: string[];
};

export const MAX_EMAIL = 5;
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/;
/** Merapikan daftar alamat: huruf kecil, tanpa kembar, paling banyak MAX_EMAIL. */
export function emailRapi(isi: string[]): { ok: true; email: string[] } | { ok: false; pesan: string } {
  const email = [...new Set(isi.map((x) => x.trim().toLowerCase()).filter(Boolean))];
  const salah = email.find((x) => x.length > 254 || !EMAIL.test(x));
  if (salah) return { ok: false, pesan: `Periksa lagi alamat "${salah.slice(0, 60)}".` };
  return email.length > MAX_EMAIL ? { ok: false, pesan: `Paling banyak ${MAX_EMAIL} alamat email.` } : { ok: true, email };
}

export type AutomationJob = AutomationInput & {
  id: string;
  active: boolean;
  createdAt: number;
};

export type AutomationRun = {
  id: string;
  jobId: string;
  at: number;
  slotKey: string | null;
  destination: AutomationInput["destination"];
  summary: string;
  draftIds: string[];
  status: "sent" | "drafted" | "linked";
  /** Email yang disiapkan untuk hasil ini. */
  email?: { ke: string[]; judul: string };
};

export type TraceStep = {
  agent: AgentKey | "STAFF"; // STAFF: the assistant of the staff, AI chat only
  tool: string;
  status: "ok" | "warn" | "fail" | "wait";
  summary: string;
  ms: number;
};

/** An open plan as a chat card showed it. The owner replaces exactly this one, or nothing. */
export type OpenPlan = { planId: string; version: number; targetQty: number; priceIdr: number };

/** The AI run that asked, so the choice goes on with that run. Absent on rule-based replies. */
export type PriceQuestion = { conversationId: string; planId: string; version: number };

export type Card =
  | { type: "clarify"; missing: string[]; href?: string; hrefLabel?: string }
  | { type: "guardrail"; reason: string }
  | {
      type: "pricing";
      offerId: string;
      offerName: string;
      targetQty: number;
      budgetIdr?: number | null; // Absent on pricing cards saved before prompt budgets were carried forward.
      hppIdr: number;
      priceIdr: number;
      marginPct: number;
      thresholdPct: number;
      minPriceIdr: number;
      options: { priceIdr: number; marginPct: number }[];
      actionable: boolean;
      replaces?: OpenPlan | null; // server replies only
      question?: PriceQuestion;
      closed?: true; // the question was answered or left
    }
  | { type: "replace"; offerId: string; offerName: string; targetQty: number; priceIdr: number; budgetIdr: number | null; replaces: OpenPlan; question?: PriceQuestion }
  | { type: "margin"; offerName: string; hppLines: HppLine[]; margin: MarginResult }
  | { type: "stock"; offerName: string; targetQty: number; stock: StockPlan }
  | { type: "facts"; title: string; rows: { label: string; value: string }[]; note?: string }
  | { type: "poster"; posterId: string }
  /** Hasil promo terakhir untuk menu yang sama. */
  | { type: "ingatan"; terjual: number; target: number; saranQty: number | null }
  | { type: "approval"; draftIds: string[] }
  | { type: "evaluation"; evaluation: CampaignEvaluation; offerName: string; recommendations: string[]; assumesEightyPercent: boolean; fromPos?: boolean };

export type ChatMessage = {
  id: string;
  role: "user" | "agent";
  route: Route;
  text: string;
  at: number;
  status?: "COMPLETED" | "AWAITING_INPUT" | "FAILED";
  steps?: TraceStep[];
  cards?: Card[];
  /** Stored on the server; absent in the browser simulation. */
  onServer?: true;
  /** The AI thread and run it belongs to; absent on rule-based turns. */
  ai?: { conversationId: string; runId: string };
  /** Uraian hitungan yang ditampilkan sebelum jawaban. */
  alur?: Langkah[];
  /** Utas Asisten Staf, terpisah dari percakapan Pemilik. */
  staf?: boolean;
  /** Percakapan tempat pesan ini berada; kosong untuk kabar otomatis. */
  percakapan?: string;
};

export type Penjualan = {
  id: string;
  at: number;
  kasir: Role;
  baris: { offerId: string; nama: string; qty: number; hargaIdr: number; modalIdr: number; planId?: string }[];
  /** Bahan yang terpakai saat dijual, supaya pembatalan mengembalikan jumlah yang sama. */
  bahan?: Record<string, number>;
  batalAt?: number;
  alasanBatal?: string;
};

export type Workspace = {
  /** Akun yang memiliki usaha ini. Kosong = usaha demo. */
  pemilik?: string;
  id: string;
  presetKey: PresetKey;
  name: string;
  outletName: string;
  businessType: BusinessType;
  policy: Policy;
  items: InventoryItem[];
  offers: CatalogOffer[];
  quotes: SupplierQuote[];
  plans: PromoPlan[];
  drafts: PoDraft[];
  purchaseOrders: PurchaseOrder[];
  posters: Poster[];
  evaluations: EvaluationRecord[];
  audit: AuditEvent[];
  automations: AutomationJob[];
  automationRuns: AutomationRun[];
  chat: ChatMessage[];
  sales?: Penjualan[];
  stockMoves?: MutasiStok[];
  staffTasks?: TugasStaf[];
  /** Bahan yang sedang menipis dan sejak kapan. */
  lowStock?: Record<string, number>;
  /** Riwayat pemantau stok, termasuk yang sudah aman lagi. */
  temuanStok?: TemuanStok[];
  /** Waktu jadwal laporan dimatikan. */
  reportsOff?: Partial<Record<JenisLaporan, number>>;
  inboxSeenAt?: number;
  chatPrefs?: AturanChat;
  seq: number;
  draftTtlMs: number;
  createdAt: number;
};

export type ActionResult = { ok: boolean; status: 200 | 201 | 400 | 403 | 404 | 409 | 422; message: string; poNumber?: string };

export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const AUTOMATION_RUN_LIMIT = 200;

export function presetAutomations(preset: PresetKey, now: number): AutomationJob[] {
  if (preset === "custom") return [];
  const prompt = {
    "kedai-kopi-senja": "Periksa stok untuk 50 Paket Wisuda harga Rp22.000.",
    "kedai-kopi-pagi": "Periksa stok untuk 40 Americano Regular harga Rp18.000.",
    "toko-ritel-karya-lokal": "Periksa stok untuk 20 paket Bundling Kampus harga Rp100.000.",
  }[preset];
  return [
    { id: "automation-stock", name: "Cek stok bahan kritis & siapkan draf PO", cadence: "daily", time: "21:00", agent: "OPS", destination: "approval", prompt, active: true, createdAt: now },
    { id: "automation-margin", name: "Rekap margin & kesiapan promo pagi", cadence: "weekdays", time: "07:00", agent: "FINANCE", destination: "inbox", prompt, active: true, createdAt: now },
    { id: "automation-reminder", name: "Pengingat draf PO menunggu persetujuan", cadence: "weekly", time: "08:00", agent: "HQ", destination: "inbox", prompt: "Ringkas draf PO yang masih menunggu persetujuan.", active: false, createdAt: now },
  ];
}

// ---------------------------------------------------------------------------
// Presets (PRD §8, synthetic data)
// ---------------------------------------------------------------------------

export function presetKedaiKopiSenja(now: number): Workspace {
  return baseWorkspace({
    id: "ws-kopi-senja",
    presetKey: "kedai-kopi-senja",
    name: "Kedai Kopi Senja",
    outletName: "Outlet Dramaga",
    businessType: "FNB",
    policy: { marginThresholdPct: 35, spendingLimitIdr: 300000 },
    now,
    items: [
      { id: "oat", name: "Susu Oat", kind: "RAW_MATERIAL", baseUnit: "ml", unitCostIdr: 24, stock: 5000, isPerishable: true },
      { id: "espresso", name: "Espresso & Gula Aren", kind: "RAW_MATERIAL", baseUnit: "pcs", unitCostIdr: 3800, stock: 100, isPerishable: false },
      { id: "cup", name: "Cup & Kemasan Paket", kind: "PACKAGING", baseUnit: "pcs", unitCostIdr: 1500, stock: 100, isPerishable: false },
      { id: "matcha", name: "Bubuk Matcha", kind: "RAW_MATERIAL", baseUnit: "g", unitCostIdr: null, stock: 500, isPerishable: false },
      { id: "caramel", name: "Sirup Karamel", kind: "RAW_MATERIAL", baseUnit: "ml", unitCostIdr: 40, stock: 0, isPerishable: false },
    ],
    offers: [
      {
        id: "paket-wisuda",
        name: "Paket Wisuda",
        isBundle: true,
        components: [
          { itemId: "oat", qty: 0.3, unit: "L" },
          { itemId: "espresso", qty: 1 },
          { itemId: "cup", qty: 1 },
        ],
      },
      {
        id: "matcha-latte",
        name: "Matcha Latte",
        isBundle: false,
        components: [
          { itemId: "matcha", qty: 15 },
          { itemId: "oat", qty: 200 },
          { itemId: "cup", qty: 1 },
        ],
      },
      {
        id: "kopi-karamel",
        name: "Es Kopi Karamel",
        isBundle: false,
        components: [
          { itemId: "espresso", qty: 1 },
          { itemId: "caramel", qty: 20 },
          { itemId: "cup", qty: 1 },
        ],
      },
    ],
    quotes: [
      { id: "q-freshdairy-oat", supplierId: "freshdairy", supplierName: "FreshDairy", itemId: "oat", packSize: 1000, packLabel: "Botol 1 L", pricePerPackIdr: 24000, moqPacks: 5, leadTimeDays: 1, isActive: true },
      { id: "q-kopisupply-oat", supplierId: "kopisupply", supplierName: "KopiSupply", itemId: "oat", packSize: 2000, packLabel: "Jeriken 2 L", pricePerPackIdr: 52000, moqPacks: 3, leadTimeDays: 1, isActive: true },
    ],
  });
}

export function presetTokoRitelKaryaLokal(now: number): Workspace {
  return baseWorkspace({
    id: "ws-karya-lokal",
    presetKey: "toko-ritel-karya-lokal",
    name: "Toko Ritel Karya Lokal",
    outletName: "Toko Babakan Raya",
    businessType: "RETAIL",
    policy: { marginThresholdPct: 35, spendingLimitIdr: 500000 },
    now,
    items: [
      { id: "kaos", name: "Kaos Polos", kind: "SKU_PRODUCT", baseUnit: "pcs", unitCostIdr: 45000, stock: 12, isPerishable: false },
      { id: "tote", name: "Tote Bag Kanvas", kind: "SKU_PRODUCT", baseUnit: "pcs", unitCostIdr: 15000, stock: 20, isPerishable: false },
      { id: "polymailer", name: "Polymailer", kind: "PACKAGING", baseUnit: "pcs", unitCostIdr: 1500, stock: 100, isPerishable: false },
    ],
    offers: [
      {
        id: "bundling-kampus",
        name: "Paket Bundling Kampus",
        isBundle: true,
        priceIdr: 100_000,
        components: [
          { itemId: "kaos", qty: 1 },
          { itemId: "tote", qty: 1 },
          { itemId: "polymailer", qty: 1 },
        ],
      },
    ],
    quotes: [
      { id: "q-konveksi-kaos", supplierId: "konveksi", supplierName: "Supplier Konveksi", itemId: "kaos", packSize: 5, packLabel: "Pack 5 pcs", pricePerPackIdr: 220000, moqPacks: 2, leadTimeDays: 2, isActive: true },
    ],
  });
}

function baseWorkspace(
  p: Pick<Workspace, "id" | "presetKey" | "name" | "outletName" | "businessType" | "policy" | "items" | "offers" | "quotes"> & {
    now: number;
  }
): Workspace {
  const { now, ...rest } = p;
  return {
    ...rest,
    plans: [],
    drafts: [],
    purchaseOrders: [],
    posters: [],
    evaluations: [],
    audit: [],
    automations: presetAutomations(rest.presetKey, now),
    automationRuns: [],
    chat: [],
    seq: 0,
    draftTtlMs: DRAFT_TTL_MS,
    createdAt: now,
  };
}

export type CustomWorkspaceInput = {
  name: string;
  businessType: BusinessType;
  marginThresholdPct: number;
  spendingLimitIdr: number | null;
};

export function createCustomWorkspace(input: CustomWorkspaceInput, id: string, now: number): Workspace {
  const ws = baseWorkspace({
    id,
    presetKey: "custom",
    name: input.name.trim(),
    outletName: "Outlet utama",
    businessType: input.businessType,
    policy: { marginThresholdPct: input.marginThresholdPct, spendingLimitIdr: input.spendingLimitIdr },
    items: [],
    offers: [],
    quotes: [],
    now,
  });
  pushAudit(ws, now, "OWNER", "WORKSPACE_CREATED", ws.name, `Usaha ${BUSINESS_TYPE_LABEL[ws.businessType]} dibuat`, "OK");
  return ws;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const clone = <T,>(v: T): T => structuredClone(v);

function nextId(ws: Workspace, prefix: string): string {
  ws.seq += 1;
  return `${prefix}-${ws.seq}`;
}

function pushAudit(ws: Workspace, at: number, actor: Actor, action: string, target: string, detail: string, outcome: AuditEvent["outcome"]) {
  ws.audit.push({ id: nextId(ws, "ev"), at, actor, action, target, detail, outcome });
}

const denied = (ws: Workspace, now: number, role: Role, action: string, target: string): ActionResult => {
  pushAudit(ws, now, role, action, target, "Ditolak: peran STAFF tidak berwenang", "DENIED");
  return { ok: false, status: 403, message: "403 · Peran Staf tidak berwenang. Hanya Pemilik yang dapat melakukan tindakan ini." };
};

const MINUTE_MS = 60_000;
const WIB_OFFSET = 7 * 60 * MINUTE_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;

function validAutomationSchedule({ cadence, time, days }: Pick<AutomationInput, "cadence" | "time" | "days">): boolean {
  return (days === undefined || (Array.isArray(days) && days.length > 0 && days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)))
    && typeof cadence === "string" && Object.hasOwn(AUTOMATION_CADENCE, cadence)
    && typeof time === "string" && /^(?:(?:0[7-9]|1\d|2[0-2]):[0-5]\d|23:00)$/.test(time);
}

/** The first matching WIB slot strictly after the supplied time. */
export function nextAutomationSlot(job: Pick<AutomationInput, "cadence" | "time" | "days">, after: number): number | null {
  if (!validAutomationSchedule(job) || !Number.isFinite(after)) return null;
  const [hour, minute] = job.time.split(":").map(Number);
  let day = Math.floor((after + WIB_OFFSET) / DAY_MS) * DAY_MS;
  const time = (hour * 60 + minute) * MINUTE_MS - WIB_OFFSET;
  for (let offset = 0; offset < 400; offset++, day += DAY_MS) {
    const date = new Date(day);
    if (Number.isNaN(date.getTime())) return null;
    const weekday = date.getUTCDay();
    const matches = job.days ? job.days.includes(weekday) : job.cadence === "daily"
      || (job.cadence === "weekdays" && weekday >= 1 && weekday <= 5)
      || (job.cadence === "weekly" && weekday === 1)
      || (job.cadence === "monthly" && date.getUTCDate() === 1);
    if (matches && day + time > after) return day + time;
  }
  return null;
}

type AutomationActor = { role: Role; now: number };

export function validateAutomation(job: AutomationInput): string | null {
  const name = typeof job?.name === "string" ? job.name.trim() : "";
  const prompt = typeof job?.prompt === "string" ? job.prompt.trim() : "";
  if (name.length < 3 || name.length > 100 || !prompt || prompt.length > 1000)
    return "Isi nama 3 sampai 100 karakter dan instruksi sampai 1.000 karakter.";
  if (!validAutomationSchedule(job) || typeof job.agent !== "string" || !Object.hasOwn(AUTOMATION_AGENT, job.agent)
    || typeof job.destination !== "string" || !Object.hasOwn(AUTOMATION_DESTINATION, job.destination))
    return "Pilih frekuensi, agen, tujuan dan jam WIB antara 07:00 dan 23:00.";
  const email = emailRapi(job.email ?? []);
  return email.ok ? null : email.pesan;
}

export function createAutomation(input: Workspace, job: AutomationInput, { role, now }: AutomationActor): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  if (role !== "OWNER") return { ws, result: denied(ws, now, role, "AUTOMATION_CREATE", "Otomasi") };
  const error = validateAutomation(job);
  if (error) return { ws: input, result: { ok: false, status: 400, message: error } };
  const name = job.name.trim();
  const id = nextId(ws, "auto");
  ws.automations.push({ ...job, name, prompt: job.prompt.trim(), id, active: true, createdAt: now });
  pushAudit(ws, now, role, "AUTOMATION_CREATE", id, name, "OK");
  return { ws, result: { ok: true, status: 201, message: "Otomasi ditambahkan." } };
}

export function toggleAutomationStatus(input: Workspace, id: string, { role, now }: AutomationActor): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  if (role !== "OWNER") return { ws, result: denied(ws, now, role, "AUTOMATION_TOGGLE", id) };
  const job = ws.automations.find((item) => item.id === id);
  if (!job) return { ws: input, result: { ok: false, status: 404, message: "Otomasi tidak ditemukan." } };
  job.active = !job.active;
  const message = job.active ? "Otomasi aktif kembali." : "Otomasi dijeda.";
  pushAudit(ws, now, role, "AUTOMATION_TOGGLE", id, message, "OK");
  return { ws, result: { ok: true, status: 200, message } };
}

export function updateAutomation(input: Workspace, id: string, patch: AutomationInput, { role, now }: AutomationActor): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  if (role !== "OWNER") return { ws, result: denied(ws, now, role, "AUTOMATION_UPDATE", id) };
  const job = ws.automations.find((item) => item.id === id);
  if (!job) return { ws: input, result: { ok: false, status: 404, message: "Otomasi tidak ditemukan." } };
  const error = validateAutomation(patch);
  if (error) return { ws: input, result: { ok: false, status: 400, message: error } };
  // Named fields only: id, active and createdAt stay under the model's control.
  const { cadence, time, agent, destination } = patch;
  Object.assign(job, { name: patch.name.trim(), cadence, time, agent, destination, prompt: patch.prompt.trim(), days: patch.days, note: patch.note, report: patch.report, email: patch.email });
  pushAudit(ws, now, role, "AUTOMATION_UPDATE", id, job.name, "OK");
  return { ws, result: { ok: true, status: 200, message: "Perubahan otomasi disimpan." } };
}

/** Removes the job with its run history. PO drafts, chat and audit entries it produced stay. */
export function deleteAutomation(input: Workspace, id: string, { role, now }: AutomationActor): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  if (role !== "OWNER") return { ws, result: denied(ws, now, role, "AUTOMATION_DELETE", id) };
  const job = ws.automations.find((item) => item.id === id);
  if (!job) return { ws: input, result: { ok: false, status: 404, message: "Otomasi tidak ditemukan." } };
  ws.automations = ws.automations.filter((item) => item.id !== id);
  ws.automationRuns = ws.automationRuns.filter((run) => run.jobId !== id);
  pushAudit(ws, now, role, "AUTOMATION_DELETE", id, job.name, "OK");
  return { ws, result: { ok: true, status: 200, message: "Otomasi dihapus." } };
}

export function triggerAutomationNow(
  input: Workspace, id: string, { role, now, scheduledAt }: AutomationActor & { scheduledAt?: number },
): { ws: Workspace; result: ActionResult; run?: AutomationRun } {
  const ws = clone(input);
  if (role !== "OWNER") return { ws, result: denied(ws, now, role, "AUTOMATION_RUN", id) };
  const job = ws.automations.find((item) => item.id === id);
  if (!job) return { ws: input, result: { ok: false, status: 404, message: "Otomasi tidak ditemukan." } };
  if (scheduledAt !== undefined && (!Number.isFinite(scheduledAt) || scheduledAt > now || scheduledAt < job.createdAt
    || nextAutomationSlot(job, scheduledAt - 1) !== scheduledAt))
    return { ws: input, result: { ok: false, status: 400, message: "Slot jadwal WIB tidak valid." } };
  const slotKey = scheduledAt === undefined ? null : `${id}:${wibDateKey(scheduledAt)}:${job.time}`;
  if (slotKey && ws.automationRuns.some((run) => run.slotKey === slotKey))
    return { ws: input, result: { ok: true, status: 200, message: "Slot ini sudah dijalankan." } };
  if (slotKey && !job.active)
    return { ws: input, result: { ok: false, status: 409, message: "Jadwal sedang dijeda." } };
  if (!slotKey && ws.automationRuns.some((run) => run.jobId === id && run.slotKey === null && now >= run.at && now - run.at < 2_000))
    return { ws: input, result: { ok: true, status: 200, message: "Otomasi baru saja dijalankan." } };

  const current = refreshStaleness(ws, now);
  const output = automationOutput(current, job, now);
  const run: AutomationRun = { ...output, id: nextId(current, "run"), jobId: id, at: now, slotKey, ...(job.email?.length ? { email: { ke: [...job.email], judul: `${job.name}, ${current.name}` } } : {}) };
  current.automationRuns.push(run);
  if (current.automationRuns.length > AUTOMATION_RUN_LIMIT) current.automationRuns = current.automationRuns.slice(-AUTOMATION_RUN_LIMIT);
  if (run.destination === "inbox") {
    current.chat.push({ id: nextId(current, "msg"), role: "agent", route: job.agent, at: now, text: `${job.name}\n${run.summary}`, status: "COMPLETED" });
  }
  pushAudit(current, now, slotKey ? "SYSTEM" : role, "AUTOMATION_RUN", job.name, `${slotKey ? "Terjadwal" : "Manual"} · ${run.summary}`, "OK");
  return { ws: current, run, result: { ok: true, status: 201, message: "Otomasi selesai dijalankan." } };
}

function automationOutput(ws: Workspace, job: AutomationJob, now: number): Pick<AutomationRun, "summary" | "draftIds" | "status" | "destination"> {
  const open = ws.drafts.filter((d) => d.status === "PENDING" || d.status === "BLOCKED");
  const pending = open.filter((d) => d.status === "PENDING").length;
  const draftSummary = `${pending} draf PO menunggu persetujuan · ${open.length - pending} draf diblokir.`;
  const output = { draftIds: [], destination: job.destination, status: "sent" } as const;
  const sent = (summary: string) => ({ ...output, draftIds: [], summary });

  if (job.note) return sent(`Pengingat: ${job.prompt}`);
  if (job.report) return sent(laporanPenjualan(ws, job.cadence, now));
  if (job.agent === "HQ") return sent(draftSummary);
  if (job.agent === "CREATIVE") {
    const posters = ws.posters.filter((p) => p.status === "CURRENT");
    return sent(`${posters.length} poster promo siap. ${draftSummary}`);
  }

  const request = parsePrompt(job.prompt, ws.offers);
  if (request.injection) return sent("Instruksi ditolak karena meminta melewati batas persetujuan.");
  if (request.ambiguousMenu) return sent(ONE_MENU);
  if (request.ambiguousMoney) return sent("Tulis satu harga jual dan satu batas belanja dengan nominal yang jelas.");
  const latest = ws.plans.findLast((p) => !p.automationId && p.status !== "SUPERSEDED" && p.status !== "REJECTED"
    && (!request.offerId || p.offerId === request.offerId));
  const offer = ws.offers.find((o) => o.id === (request.offerId ?? latest?.offerId)) ?? ws.offers[0];
  if (!offer) return sent("Belum ada produk atau paket di Data Usaha.");
  const hpp = calculateOfferHpp(offer, ws.items);
  const targetQty = request.targetQty ?? latest?.targetQty;
  const priceIdr = request.priceIdr ?? latest?.priceIdr;
  const priced = priceIdr !== undefined && Number.isSafeInteger(priceIdr) && priceIdr > 0;
  const margin = hpp.ok && priced ? evaluateMargin(priceIdr, hpp.hppIdr, ws.policy.marginThresholdPct) : null;
  if (job.agent === "FINANCE") {
    const cost = hpp.ok ? `HPP ${formatRupiah(hpp.hppIdr)}/paket.` : "Data HPP belum lengkap.";
    const readiness = margin ? `Margin ${formatPct(margin.marginPct)} pada ${formatRupiah(margin.priceIdr)} (${margin.passes ? "lolos batas" : "di bawah batas"}).` : "Margin belum tersedia.";
    return sent(`${offer.name} · ${cost} ${readiness} ${draftSummary}`);
  }

  if (targetQty === undefined || !Number.isSafeInteger(targetQty) || targetQty < 1)
    return sent(`${offer.name} · Tambahkan target jumlah paket pada instruksi.`);
  const policy = effectivePolicy(ws, request.budgetIdr);
  const stock = calculateStockAndPoDrafts({ offer, items: ws.items, quotes: ws.quotes, targetQty, policy });
  if (stock.missingStock.length || stock.lines.length !== offer.components.length || !stock.lines.length)
    return sent(`${offer.name} · Lengkapi catatan stok dan komponen di Data Usaha.`);
  if (stock.allSufficient) return sent(`${offer.name} · Stok cukup untuk ${targetQty} paket.`);
  const shortages = stock.lines.filter((line) => !line.sufficient);
  const summary = shortages.map((line) =>
    `${line.name} · stok ${formatQty(line.stock ?? 0, line.baseUnit)} dari ${formatQty(line.need, line.baseUnit)} dibutuhkan.`
  ).join(" ");
  if (job.destination !== "approval") return sent(summary);
  const snapshot = buildSourceSnapshot(offer, ws.items, ws.quotes, policy);
  const hash = hashSnapshot(snapshot);
  const overlapping = open.filter((d) =>
    [...d.items, ...d.unsourced].some((item) => shortages.some((line) => line.itemId === item.itemId)));
  const committed = ws.drafts.filter((d) => d.status === "EXECUTED" && d.sourceDataHash === hash
    && ws.plans.some((p) => p.id === d.planId && p.targetQty >= targetQty));
  const existing = [...overlapping, ...committed];
  if (existing.length)
    return { ...output, status: "linked", draftIds: existing.map((d) => d.id), summary: `${summary} ${existing.length} draf terkait sudah tercatat.` };
  if (!hpp.ok || !priced || !margin) return sent(`${summary} Lengkapi HPP dan harga paket untuk menyiapkan draf PO.`);

  const plan: PromoPlan = {
    id: nextId(ws, "plan"), automationId: job.id, offerId: offer.id, offerName: offer.name,
    version: ws.plans.filter((p) => p.offerId === offer.id).length + 1,
    targetQty, priceIdr, hppIdr: hpp.hppIdr, hppLines: hpp.lines, margin, stock,
    budgetIdr: request.budgetIdr, status: stock.drafts.some((d) => d.status === "BLOCKED") ? "BLOCKED" : "AWAITING_APPROVAL",
    draftIds: [], posterId: null, createdAt: now,
  };
  ws.plans.push(plan);
  appendPoDrafts(ws, plan, stock, snapshot, now);
  return { ...output, status: "drafted", draftIds: plan.draftIds, summary: `${summary} ${plan.draftIds.length} draf PO · ${formatRupiah(stock.totalIdr)} · ${plan.status === "BLOCKED" ? "Diblokir" : "Menunggu persetujuan"}.` };
}

function laporanPenjualan(ws: Workspace, cadence: AutomationInput["cadence"], now: number): string {
  const kini = tgl(now), bulan = tgl(Date.parse(`${kini.slice(0, 7)}-01T00:00:00Z`) - DAY_MS).slice(0, 7);
  const [nama, masuk]: [string, (t: string) => boolean] = cadence === "monthly" ? ["bulan lalu", (t) => t.startsWith(bulan)]
    : cadence === "weekly" ? ["7 hari terakhir", (t) => t >= tgl(now - 7 * DAY_MS) && t < kini] : ["kemarin", (t) => t === tgl(now - DAY_MS)];
  const r = rangkum((ws.sales ?? []).filter((s) => !s.batalAt && masuk(tgl(s.at))));
  if (!r.transaksi) return `Belum ada penjualan ${nama}.`;
  const laris = [...r.menu].sort((a, b) => b.cup - a.cup)[0];
  return `Omzet ${nama} ${formatRupiah(r.omzet)}, laba kotor ${formatRupiah(r.laba)}, dari ${r.porsi} porsi dan ${r.transaksi} transaksi. Paling laris ${laris.nama}, ${laris.cup} porsi.`;
}

export function effectivePolicy(ws: Pick<Workspace, "policy">, budgetIdr: number | null): Policy {
  const limit = ws.policy.spendingLimitIdr;
  if (budgetIdr === null) return ws.policy;
  return { ...ws.policy, spendingLimitIdr: limit === null ? budgetIdr : Math.min(limit, budgetIdr) };
}

export function currentSnapshotFor(ws: Workspace, offerId: string, budgetIdr: number | null): SourceSnapshot | null {
  const offer = ws.offers.find((o) => o.id === offerId);
  if (!offer) return null;
  return buildSourceSnapshot(offer, ws.items, ws.quotes, effectivePolicy(ws, budgetIdr));
}

function timed<T>(fn: () => T): [T, number] {
  const t0 = globalThis.performance?.now() ?? 0;
  const out = fn();
  const t1 = globalThis.performance?.now() ?? 0;
  return [out, Math.round((t1 - t0) * 100) / 100];
}

// ---------------------------------------------------------------------------
// Plan execution (Finance -> Ops -> Creative), deterministic
// ---------------------------------------------------------------------------

export type PlanRequest = {
  offerId: string;
  targetQty: number;
  priceIdr: number;
  budgetIdr?: number | null;
  supplierOverrides?: Record<string, string>;
};

export type PlanOutcome = {
  ws: Workspace;
  steps: TraceStep[];
  cards: Card[];
  text: string;
  status: NonNullable<ChatMessage["status"]>;
  planId: string | null;
};

type PlanActor = { role: Role; now: number };

export function executePlan(input: Workspace, req: PlanRequest, { role, now }: PlanActor): PlanOutcome {
  const ws = clone(input);
  if (role !== "OWNER") {
    const result = denied(ws, now, role, "PLAN_EXECUTE", req.offerId);
    return { ws, steps: [], cards: [], text: result.message, status: "FAILED", planId: null };
  }
  const steps: TraceStep[] = [];
  const cards: Card[] = [];
  const offer = ws.offers.find((o) => o.id === req.offerId);
  const budgetIdr = req.budgetIdr ?? null;
  const policy = effectivePolicy(ws, budgetIdr);

  steps.push({
    agent: "HQ",
    tool: "get_outlet_context",
    status: "ok",
    summary: `${ws.name} · ${BUSINESS_TYPE_LABEL[ws.businessType]} · margin min. ${formatPct(policy.marginThresholdPct)} · batas belanja ${
      policy.spendingLimitIdr === null ? "tanpa batas" : formatRupiah(policy.spendingLimitIdr)
    }`,
    ms: 0,
  });
  if (!offer) {
    steps.push({ agent: "HQ", tool: "resolve_offer", status: "wait", summary: "Produk/paket tidak ditemukan di katalog", ms: 0 });
    cards.push({ type: "clarify", missing: ["Produk atau paket yang ada di katalog"], href: "/dashboard/data", hrefLabel: "Buka Data Usaha" });
    return { ws, steps, cards, text: "Paket itu belum ada di katalog. Pilih paket yang terdaftar atau tambahkan di Data Usaha.", status: "AWAITING_INPUT", planId: null };
  }

  // Finance: HPP
  const [hpp, hppMs] = timed(() => calculateOfferHpp(offer, ws.items));
  if (!hpp.ok) {
    const names = hpp.issues.map((i) => `${i.name} (${issueLabel(i.reason)})`);
    steps.push({ agent: "FINANCE", tool: "get_offer_cost", status: "fail", summary: `Kalkulasi berhenti: ${names.join(", ")}`, ms: hppMs });
    cards.push({ type: "clarify", missing: names, href: "/dashboard/data", hrefLabel: "Lengkapi di Data Usaha" });
    pushAudit(ws, now, "AGENT", "PLAN_AWAITING_INPUT", offer.name, `Data kurang: ${names.join(", ")}`, "BLOCKED");
    return {
      ws,
      steps,
      cards,
      text: `Saya berhenti sebelum menghitung margin ${offer.name}. Data berikut belum lengkap: ${names.join(", ")}. Isi datanya, lalu kirim ulang tujuanmu.`,
      status: "AWAITING_INPUT",
      planId: null,
    };
  }
  steps.push({
    agent: "FINANCE",
    tool: "get_offer_cost",
    status: "ok",
    summary: `HPP ${offer.name} ${formatRupiah(hpp.hppIdr)}/paket dari ${hpp.lines.length} komponen`,
    ms: hppMs,
  });

  const [margin, marginMs] = timed(() => evaluateMargin(req.priceIdr, hpp.hppIdr, policy.marginThresholdPct));
  const plan: PromoPlan = {
    id: nextId(ws, "plan"),
    version: ws.plans.filter((p) => p.offerId === offer.id).length + 1,
    offerId: offer.id,
    offerName: offer.name,
    targetQty: req.targetQty,
    priceIdr: req.priceIdr,
    hppIdr: hpp.hppIdr,
    hppLines: hpp.lines,
    margin,
    stock: null,
    budgetIdr,
    status: "AWAITING_PRICE",
    draftIds: [],
    posterId: null,
    createdAt: now,
  };
  supersedeOpenPlans(ws, offer.id, plan.id, now);
  ws.plans.push(plan);

  if (!margin.passes) {
    steps.push({
      agent: "FINANCE",
      tool: "evaluate_margin",
      status: "fail",
      summary: `Margin ${formatPct(margin.marginPct)} di bawah batas ${formatPct(margin.thresholdPct)} pada ${formatRupiah(req.priceIdr)}`,
      ms: marginMs,
    });
    steps.push({
      agent: "FINANCE",
      tool: "propose_pricing_options",
      status: "wait",
      summary: `Batas bawah ${formatRupiah(margin.minPriceIdr)} · opsi ${margin.options.map((o) => formatRupiah(o.priceIdr)).join(" / ")}`,
      ms: 0,
    });
    cards.push({
      type: "pricing",
      offerId: offer.id,
      offerName: offer.name,
      targetQty: req.targetQty,
      budgetIdr,
      hppIdr: hpp.hppIdr,
      priceIdr: req.priceIdr,
      marginPct: margin.marginPct,
      thresholdPct: margin.thresholdPct,
      minPriceIdr: margin.minPriceIdr,
      options: margin.options,
      actionable: true,
    });
    pushAudit(ws, now, "AGENT", "PLAN_MARGIN_FAILED", `${offer.name} v${plan.version}`, `Margin ${formatPct(margin.marginPct)} < ${formatPct(margin.thresholdPct)}`, "BLOCKED");
    return {
      ws,
      steps,
      cards,
      text: `Harga ${formatRupiah(req.priceIdr)} memberi margin kotor ${formatPct(margin.marginPct)}, di bawah batas ${formatPct(margin.thresholdPct)}. Ops dan Creative saya tahan. Pilih harga baru di bawah ini.`,
      status: "AWAITING_INPUT",
      planId: plan.id,
    };
  }
  steps.push({
    agent: "FINANCE",
    tool: "evaluate_margin",
    status: "ok",
    summary: `Margin ${formatPct(margin.marginPct)} lolos batas ${formatPct(margin.thresholdPct)}`,
    ms: marginMs,
  });
  cards.push({ type: "margin", offerName: offer.name, hppLines: hpp.lines, margin });

  // Ops: stock + suppliers + drafts
  const [stock, stockMs] = timed(() =>
    calculateStockAndPoDrafts({ offer, items: ws.items, quotes: ws.quotes, targetQty: req.targetQty, policy, supplierOverrides: req.supplierOverrides })
  );
  plan.stock = stock;
  const shortLines = stock.lines.filter((l) => !l.sufficient);
  if (stock.missingStock.length > 0) {
    const names = stock.missingStock.map((m) => `Stok ${m.name} kosong (belum dicatat)`);
    steps.push({ agent: "OPS", tool: "check_stock", status: "fail", summary: names.join(", "), ms: stockMs });
    cards.push({ type: "clarify", missing: names, href: "/dashboard/data", hrefLabel: "Catat stok di Data Usaha" });
    plan.status = "AWAITING_PRICE";
    return { ws, steps, cards, text: "Margin aman, tetapi catatan stok belum lengkap. Catat stoknya dulu agar Ops bisa menghitung kebutuhan.", status: "AWAITING_INPUT", planId: plan.id };
  }
  steps.push({
    agent: "OPS",
    tool: "check_stock",
    status: shortLines.length ? "warn" : "ok",
    summary: shortLines.length
      ? shortLines.map((l) => `${l.name}: butuh ${formatQty(l.need, l.baseUnit)}, stok ${formatQty(l.stock ?? 0, l.baseUnit)}, kurang ${formatQty(l.shortage, l.baseUnit)}`).join(" · ")
      : `Semua komponen cukup untuk ${req.targetQty} paket`,
    ms: stockMs,
  });
  cards.push({ type: "stock", offerName: offer.name, targetQty: req.targetQty, stock });

  if (stock.drafts.length > 0) {
    steps.push({
      agent: "OPS",
      tool: "compare_supplier_quotes",
      status: stock.drafts.some((d) => d.supplierId === null) ? "warn" : "ok",
      summary: stock.drafts
        .flatMap((d) => d.items.map((i) => `${i.itemName}: ${i.supplierName} ${formatRupiah(i.totalIdr)}${i.alternatives.length ? ` (alternatif ${i.alternatives.map((a) => `${a.supplierName} ${formatRupiah(a.totalIdr)}`).join(", ")})` : ""}`))
        .concat(stock.drafts.flatMap((d) => d.unsourced.map((u) => `${u.itemName}: tidak ada supplier aktif`)))
        .join(" · "),
      ms: 0,
    });
    appendPoDrafts(ws, plan, stock, buildSourceSnapshot(offer, ws.items, ws.quotes, policy), now);
    const blocked = stock.drafts.some((d) => d.status === "BLOCKED");
    steps.push({
      agent: "OPS",
      tool: "prepare_po_draft",
      status: blocked ? "warn" : "ok",
      summary: `${stock.drafts.length} draf · total ${formatRupiah(stock.totalIdr)} · ${blocked ? "BLOCKED" : "PENDING, menunggu persetujuan pemilik"}`,
      ms: 0,
    });
    cards.push({ type: "approval", draftIds: plan.draftIds });
    plan.status = blocked ? "BLOCKED" : "AWAITING_APPROVAL";
  } else {
    plan.status = "READY";
  }

  // Creative: poster bound to the validated price
  const poster = makePoster(ws, plan, now);
  steps.push({
    agent: "CREATIVE",
    tool: "generate_promo_poster",
    status: "ok",
    summary: `Poster ${offer.name} ${formatRupiah(plan.priceIdr)} v${plan.version} · CURRENT · copy WA/IG siap`,
    ms: 0,
  });
  cards.push({ type: "poster", posterId: poster.id });
  pushAudit(ws, now, "AGENT", "PLAN_CREATED", `${offer.name} v${plan.version}`, `${plan.targetQty} paket @ ${formatRupiah(plan.priceIdr)}, margin ${formatPct(margin.marginPct)}`, "OK");

  const text =
    plan.status === "READY"
      ? `${offer.name} siap jalan: margin ${formatPct(margin.marginPct)}, stok cukup untuk ${plan.targetQty} paket, tanpa draf PO. Poster ${formatRupiah(plan.priceIdr)} siap diunduh.`
      : plan.status === "BLOCKED"
        ? `Margin ${formatPct(margin.marginPct)} aman, tetapi draf PO ${stock.overLimit ? `melebihi batas belanja (${formatRupiah(stock.totalIdr)})` : "tidak punya supplier valid"} sehingga BLOCKED. Turunkan target, ganti supplier, atau ubah batas belanja di Kebijakan.`
        : `Margin ${formatPct(margin.marginPct)} aman. Ops menyiapkan draf PO ${formatRupiah(stock.totalIdr)} berstatus PENDING; belum ada PO sampai kamu menyetujuinya. Poster ${formatRupiah(plan.priceIdr)} siap.`;
  return { ws, steps, cards, text, status: "COMPLETED", planId: plan.id };
}

export function appendPoDrafts(ws: Workspace, plan: PromoPlan, stock: StockPlan, snapshot: SourceSnapshot, now: number) {
  const sourceDataHash = hashSnapshot(snapshot);
  for (const proposal of stock.drafts) {
    const draft: PoDraft = {
      ...proposal,
      id: nextId(ws, "draft"),
      planId: plan.id,
      planVersion: plan.version,
      offerName: plan.offerName,
      planTotalIdr: stock.totalIdr,
      spendingLimitIdr: stock.spendingLimitIdr,
      sourceDataHash,
      snapshot,
      staleDiff: [],
      createdAt: now,
      expiresAt: now + ws.draftTtlMs,
      decidedAt: null,
      rejectReason: null,
      poNumber: null,
      supersededBy: null,
    };
    ws.drafts.push(draft);
    plan.draftIds.push(draft.id);
    pushAudit(ws, now, "AGENT", "PO_DRAFT_CREATED", draft.id, `${draft.supplierName} ${formatRupiah(draft.totalIdr)} · ${draft.status}`, draft.status === "BLOCKED" ? "BLOCKED" : "OK");
  }
}

function issueLabel(reason: string): string {
  switch (reason) {
    case "MISSING_COST":
      return "biaya satuan kosong";
    case "INCOMPATIBLE_UNIT":
      return "satuan tidak kompatibel";
    case "UNKNOWN_ITEM":
      return "komponen tidak ditemukan";
    default:
      return "takaran tidak valid";
  }
}

function outdatePosters(ws: Workspace, planIds: ReadonlySet<string>) {
  for (const poster of ws.posters) {
    if (poster.status === "CURRENT" && planIds.has(poster.planId)) poster.status = "OUTDATED";
  }
}

export function supersedeOpenPlans(ws: Workspace, offerId: string, newPlanId: string, now: number) {
  const sameOffer = ws.plans.filter((p) => p.offerId === offerId);
  outdatePosters(ws, new Set(sameOffer.map((p) => p.id)));
  for (const p of sameOffer) {
    if (p.status === "EXECUTED" || p.status === "SUPERSEDED") continue;
    p.status = "SUPERSEDED";
    for (const d of ws.drafts) {
      if (d.planId === p.id && (d.status === "PENDING" || d.status === "BLOCKED" || d.status === "STALE")) {
        d.status = "SUPERSEDED";
        d.decidedAt = now;
        d.supersededBy = newPlanId;
      }
    }
  }
}

export function makePoster(ws: Workspace, plan: PromoPlan, now: number, id = nextId(ws, "poster")): Poster {
  const price = formatRupiah(plan.priceIdr);
  const poster: Poster = {
    id,
    planId: plan.id,
    planVersion: plan.version,
    offerName: plan.offerName,
    businessName: ws.name,
    priceIdr: plan.priceIdr,
    targetQty: plan.targetQty,
    status: "CURRENT",
    copyWa: `*${plan.offerName}* di ${ws.name} cuma ${price}! Tersedia ${plan.targetQty} paket, pesan lewat chat ini sebelum habis.`,
    copyIg: `${plan.offerName} hadir di ${ws.name}. Harga promo ${price}, hanya ${plan.targetQty} paket. Pesan via DM atau datang langsung ke ${ws.outletName}.`,
    createdAt: now,
  };
  ws.posters.push(poster);
  plan.posterId = poster.id;
  return poster;
}

// ---------------------------------------------------------------------------
// HITL transitions (owner actions)
// ---------------------------------------------------------------------------

function invalidateDraftPlan(ws: Workspace, draft: PoDraft, status: "STALE" | "REJECTED") {
  draft.status = status;
  const plan = ws.plans.find((p) => p.id === draft.planId);
  if (plan && plan.status !== "SUPERSEDED" && (plan.status !== "REJECTED" || status === "REJECTED")) plan.status = status;
  outdatePosters(ws, new Set([draft.planId]));
}

/** Marks open drafts STALE when they expire or their source data changes (AT-08). */
export function refreshStaleness(input: Workspace, now: number): Workspace {
  let changed = false;
  const ws = clone(input);
  for (const d of ws.drafts) {
    if (d.status !== "PENDING" && d.status !== "BLOCKED") continue;
    const reason = staleReason(ws, d, now);
    if (reason) {
      invalidateDraftPlan(ws, d, "STALE");
      d.staleDiff = reason;
      changed = true;
      pushAudit(ws, now, "SYSTEM", "PO_DRAFT_STALE", d.id, reason.join("; "), "CONFLICT");
    }
  }
  return changed ? ws : input;
}

function staleReason(ws: Workspace, d: PoDraft, now: number): string[] | null {
  const plan = ws.plans.find((p) => p.id === d.planId);
  const current = plan?.prakiraan ? buildSourceSnapshot(plan.prakiraan, ws.items, ws.quotes, effectivePolicy(ws, null)) : plan ? currentSnapshotFor(ws, plan.offerId, plan.budgetIdr) : null;
  const diff: string[] = [];
  if (now >= d.expiresAt) diff.push("Draf kedaluwarsa (lewat 24 jam)");
  if (!current) diff.push("Paket tidak ada lagi di katalog");
  else if (hashSnapshot(current) !== d.sourceDataHash) diff.push(...diffSnapshots(d.snapshot, current));
  return diff.length ? diff : null;
}

export function approveDraft(
  input: Workspace,
  draftId: string,
  opts: { role: Role; idempotencyKey: string; now: number }
): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  const { role, idempotencyKey, now } = opts;
  if (role !== "OWNER") return { ws, result: denied(ws, now, role, "PO_APPROVE", draftId) };

  const keyMatch = ws.purchaseOrders.find((po) => po.idempotencyKey === idempotencyKey);
  if (keyMatch && keyMatch.draftId !== draftId) {
    pushAudit(ws, now, role, "PO_APPROVE", draftId, "Kunci persetujuan sudah terpakai untuk draf lain", "CONFLICT");
    return { ws, result: { ok: false, status: 409, message: "409 · Kunci persetujuan sudah terpakai untuk draf lain." } };
  }
  const existing = keyMatch ?? ws.purchaseOrders.find((po) => po.draftId === draftId);
  if (existing) return { ws: input, result: { ok: true, status: 200, message: `PO ${existing.poNumber} sudah tercatat.`, poNumber: existing.poNumber } };

  const draft = ws.drafts.find((d) => d.id === draftId);
  if (!draft) return { ws: input, result: { ok: false, status: 404, message: "Draf tidak ditemukan." } };
  if (draft.status !== "PENDING") {
    pushAudit(ws, now, role, "PO_APPROVE", draftId, `Ditolak: status ${draft.status}`, "CONFLICT");
    return { ws, result: { ok: false, status: 409, message: `409 · Draf berstatus ${draft.status} tidak dapat disetujui.` } };
  }
  const stale = staleReason(ws, draft, now);
  if (stale) {
    invalidateDraftPlan(ws, draft, "STALE");
    draft.staleDiff = stale;
    pushAudit(ws, now, role, "PO_APPROVE", draftId, `Ditolak 409 STALE: ${stale.join("; ")}`, "CONFLICT");
    return { ws, result: { ok: false, status: 409, message: "409 · Data usaha berubah sejak draf dibuat. Draf ditandai STALE; hitung ulang dulu." } };
  }

  const seqToday = ws.purchaseOrders.filter((po) => po.poNumber.includes(wibDateKey(now))).length + 1;
  const poNumber = `PO-${wibDateKey(now)}-${String(seqToday).padStart(4, "0")}`;
  ws.purchaseOrders.push({
    id: nextId(ws, "po"),
    poNumber,
    draftId,
    idempotencyKey,
    approvedBy: role,
    supplierName: draft.supplierName,
    totalIdr: draft.totalIdr,
    createdAt: now,
  });
  draft.status = "EXECUTED";
  draft.poNumber = poNumber;
  draft.decidedAt = now;
  const plan = ws.plans.find((p) => p.id === draft.planId);
  if (plan && ws.drafts.filter((d) => plan.draftIds.includes(d.id)).every((d) => d.status === "EXECUTED")) plan.status = "EXECUTED";
  pushAudit(ws, now, role, "PO_APPROVED", poNumber, `${draft.supplierName} ${formatRupiah(draft.totalIdr)} · draf ${draftId} EXECUTED`, "OK");
  return { ws, result: { ok: true, status: 201, message: `PO ${poNumber} tercatat. Stok tidak berubah sampai barang diterima.`, poNumber } };
}

export function rejectDraft(input: Workspace, draftId: string, opts: { role: Role; reason: string; now: number }): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  const { role, reason, now } = opts;
  if (role !== "OWNER") return { ws, result: denied(ws, now, role, "PO_REJECT", draftId) };
  const draft = ws.drafts.find((d) => d.id === draftId);
  if (!draft) return { ws: input, result: { ok: false, status: 404, message: "Draf tidak ditemukan." } };
  if (!["PENDING", "BLOCKED", "STALE"].includes(draft.status))
    return { ws: input, result: { ok: false, status: 409, message: `Draf berstatus ${draft.status} tidak dapat ditolak.` } };
  if (reason.trim().length < 3) return { ws: input, result: { ok: false, status: 400, message: "Tulis alasan penolakan (minimal 3 karakter)." } };
  invalidateDraftPlan(ws, draft, "REJECTED");
  draft.rejectReason = reason.trim();
  draft.decidedAt = now;
  pushAudit(ws, now, role, "PO_REJECTED", draftId, `${draft.supplierName} ${formatRupiah(draft.totalIdr)} · alasan: ${reason.trim()}`, "OK");
  return { ws, result: { ok: true, status: 200, message: "Draf ditolak. Tidak ada PO yang dibuat." } };
}

export type RevisionInput = { supplierOverrides?: Record<string, string>; priceIdr?: number; targetQty?: number };

/** Revise: closes the old draft(s) as SUPERSEDED and creates a new plan version (AT-07, AT-14). */
export function reviseDraft(
  input: Workspace,
  draftId: string,
  opts: { role: Role; now: number; revision: RevisionInput }
): { ws: Workspace; result: ActionResult; outcome?: PlanOutcome } {
  const { role, now, revision } = opts;
  if (role !== "OWNER") {
    const ws = clone(input);
    return { ws, result: denied(ws, now, role, "PO_REVISE", draftId) };
  }
  const draft = input.drafts.find((d) => d.id === draftId);
  const plan = draft && input.plans.find((p) => p.id === draft.planId);
  if (!draft || !plan) return { ws: input, result: { ok: false, status: 404, message: "Draf tidak ditemukan." } };
  if (!["PENDING", "BLOCKED", "STALE"].includes(draft.status))
    return { ws: input, result: { ok: false, status: 409, message: `Draf berstatus ${draft.status} tidak dapat direvisi.` } };
  const targetQty = revision.targetQty ?? plan.targetQty;
  const priceIdr = revision.priceIdr ?? plan.priceIdr;
  if (!Number.isInteger(targetQty) || targetQty < 1) return { ws: input, result: { ok: false, status: 400, message: "Target harus bilangan bulat minimal 1." } };
  if (!Number.isInteger(priceIdr) || priceIdr <= 0) return { ws: input, result: { ok: false, status: 400, message: "Harga harus Rupiah bulat lebih dari Rp0." } };

  const overrides: Record<string, string> = {};
  for (const d of input.drafts.filter((x) => x.planId === plan.id)) for (const it of d.items) overrides[it.itemId] = it.quoteId;
  Object.assign(overrides, revision.supplierOverrides);

  const outcome = executePlan(input, { offerId: plan.offerId, targetQty, priceIdr, budgetIdr: plan.budgetIdr, supplierOverrides: overrides }, { role, now });
  const ws = outcome.ws;
  if (!outcome.planId) return { ws, result: { ok: false, status: 409, message: outcome.text }, outcome };
  const changes = [
    revision.priceIdr !== undefined && revision.priceIdr !== plan.priceIdr ? `harga ${formatRupiah(plan.priceIdr)} → ${formatRupiah(priceIdr)}` : null,
    revision.targetQty !== undefined && revision.targetQty !== plan.targetQty ? `target ${plan.targetQty} → ${targetQty}` : null,
    revision.supplierOverrides ? "ganti supplier" : null,
  ].filter(Boolean);
  pushAudit(ws, now, role, "PO_REVISED", draftId, `Draf lama SUPERSEDED (${changes.join(", ") || "hitung ulang"})`, "OK");
  return { ws, result: { ok: true, status: 201, message: "Draf lama ditutup (SUPERSEDED). Versi baru perlu persetujuan sendiri." }, outcome };
}

export function recalculatePlan(input: Workspace, draftId: string, { role, now }: PlanActor): { ws: Workspace; result: ActionResult; outcome?: PlanOutcome } {
  if (role !== "OWNER") {
    const ws = clone(input);
    return { ws, result: denied(ws, now, role, "PLAN_RECALCULATE", draftId) };
  }
  const draft = input.drafts.find((d) => d.id === draftId);
  const plan = draft && input.plans.find((p) => p.id === draft.planId);
  if (!draft || !plan) return { ws: input, result: { ok: false, status: 404, message: "Draf tidak ditemukan." } };
  if (draft.status !== "STALE")
    return { ws: input, result: { ok: false, status: 409, message: `Draf berstatus ${draft.status} tidak dapat dihitung ulang.` } };
  const outcome = executePlan(input, { offerId: plan.offerId, targetQty: plan.targetQty, priceIdr: plan.priceIdr, budgetIdr: plan.budgetIdr }, { role, now });
  if (!outcome.planId) return { ws: outcome.ws, result: { ok: false, status: 409, message: outcome.text }, outcome };
  return { ws: outcome.ws, result: { ok: true, status: 201, message: "Dihitung ulang dengan data terbaru. Draf baru perlu persetujuan." }, outcome };
}

// ---------------------------------------------------------------------------
// Data Usaha edits (each one re-checks staleness)
// ---------------------------------------------------------------------------

export type ItemPatch = Partial<Pick<InventoryItem, "name" | "unitCostIdr" | "stock" | "isPerishable">>;

export function updateItem(input: Workspace, itemId: string, patch: ItemPatch, opts: { role: Role; now: number }): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  const item = ws.items.find((i) => i.id === itemId);
  if (!item) return { ws: input, result: { ok: false, status: 404, message: "Komponen tidak ditemukan." } };
  const keys = Object.keys(patch) as (keyof ItemPatch)[];
  // STAFF may update operational stock only.
  if (opts.role !== "OWNER" && keys.some((k) => k !== "stock")) return { ws, result: denied(ws, opts.now, opts.role, "ITEM_UPDATE", item.name) };
  if (patch.stock !== undefined && patch.stock !== null && !(patch.stock >= 0)) return { ws: input, result: { ok: false, status: 400, message: "Stok tidak boleh negatif." } };
  if (patch.unitCostIdr !== undefined && patch.unitCostIdr !== null && !(patch.unitCostIdr >= 0))
    return { ws: input, result: { ok: false, status: 400, message: "Biaya tidak boleh negatif." } };
  const before = keys.map((k) => `${k}: ${String(item[k])}`).join(", ");
  Object.assign(item, patch);
  pushAudit(ws, opts.now, opts.role, "ITEM_UPDATED", item.name, `${before} → ${keys.map((k) => `${k}: ${String(item[k])}`).join(", ")}`, "OK");
  return { ws: refreshStaleness(ws, opts.now), result: { ok: true, status: 200, message: `${item.name} diperbarui.` } };
}

export function addItem(input: Workspace, item: Omit<InventoryItem, "id">, opts: { role: Role; now: number }): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  if (opts.role !== "OWNER") return { ws, result: denied(ws, opts.now, opts.role, "ITEM_CREATE", item.name) };
  if (item.name.trim().length < 2) return { ws: input, result: { ok: false, status: 400, message: "Nama komponen minimal 2 karakter." } };
  const id = nextId(ws, "item");
  ws.items.push({ ...item, name: item.name.trim(), id });
  pushAudit(ws, opts.now, opts.role, "ITEM_CREATED", item.name, `Satuan dasar ${item.baseUnit}`, "OK");
  return { ws, result: { ok: true, status: 201, message: `${item.name} ditambahkan.` } };
}

export function addOffer(input: Workspace, offer: Omit<CatalogOffer, "id">, opts: { role: Role; now: number }): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  if (opts.role !== "OWNER") return { ws, result: denied(ws, opts.now, opts.role, "OFFER_CREATE", offer.name) };
  if (offer.name.trim().length < 3) return { ws: input, result: { ok: false, status: 400, message: "Nama produk/paket minimal 3 karakter." } };
  if (offer.components.length === 0 || offer.components.some((c) => !(c.qty > 0)))
    return { ws: input, result: { ok: false, status: 400, message: "Tambahkan minimal satu komponen dengan takaran lebih dari 0." } };
  ws.offers.push({ ...offer, name: offer.name.trim(), id: nextId(ws, "offer") });
  pushAudit(ws, opts.now, opts.role, "OFFER_CREATED", offer.name, `${offer.components.length} komponen`, "OK");
  return { ws, result: { ok: true, status: 201, message: `${offer.name} ditambahkan ke katalog.` } };
}

/** Mengubah nama atau resep menu. Draf yang memakai resep lama diperiksa ulang. */
export function updateOffer(input: Workspace, offerId: string, patch: Omit<CatalogOffer, "id">, opts: { role: Role; now: number }): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  if (opts.role !== "OWNER") return { ws, result: denied(ws, opts.now, opts.role, "OFFER_UPDATE", patch.name) };
  const offer = ws.offers.find((o) => o.id === offerId);
  if (!offer) return { ws: input, result: { ok: false, status: 404, message: "Produk/paket tidak ditemukan." } };
  if (patch.name.trim().length < 3) return { ws: input, result: { ok: false, status: 400, message: "Nama produk/paket minimal 3 karakter." } };
  if (patch.components.length === 0 || patch.components.some((c) => !(c.qty > 0)))
    return { ws: input, result: { ok: false, status: 400, message: "Tambahkan minimal satu komponen dengan takaran lebih dari 0." } };
  Object.assign(offer, { ...patch, name: patch.name.trim() });
  pushAudit(ws, opts.now, opts.role, "OFFER_UPDATED", offer.name, `${offer.components.length} komponen`, "OK");
  return { ws: refreshStaleness(ws, opts.now), result: { ok: true, status: 200, message: `${offer.name} diperbarui.` } };
}

export function upsertQuote(input: Workspace, quote: Omit<SupplierQuote, "id"> & { id?: string }, opts: { role: Role; now: number }): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  if (opts.role !== "OWNER") return { ws, result: denied(ws, opts.now, opts.role, "QUOTE_UPSERT", quote.supplierName) };
  if (quote.supplierName.trim().length < 2) return { ws: input, result: { ok: false, status: 400, message: "Nama supplier minimal 2 karakter." } };
  if (!(quote.packSize > 0) || !(quote.pricePerPackIdr > 0) || !(quote.moqPacks >= 0) || !(quote.leadTimeDays >= 0))
    return { ws: input, result: { ok: false, status: 400, message: "Isi kemasan dan harga harus lebih dari 0; MOQ dan lead time tidak negatif." } };
  const existing = quote.id ? ws.quotes.find((q) => q.id === quote.id) : undefined;
  if (existing) {
    Object.assign(existing, quote);
    pushAudit(ws, opts.now, opts.role, "QUOTE_UPDATED", quote.supplierName, `${formatRupiah(quote.pricePerPackIdr)}/${quote.packLabel}, MOQ ${quote.moqPacks}, ${quote.isActive ? "aktif" : "nonaktif"}`, "OK");
  } else {
    ws.quotes.push({ ...quote, id: nextId(ws, "quote") });
    pushAudit(ws, opts.now, opts.role, "QUOTE_CREATED", quote.supplierName, `${formatRupiah(quote.pricePerPackIdr)}/${quote.packLabel}`, "OK");
  }
  const saudara = ws.quotes.filter((q) => q.supplierName.trim().toLowerCase() === quote.supplierName.trim().toLowerCase());
  const nomor = quote.whatsapp || (existing ? undefined : saudara.find((q) => q.whatsapp)?.whatsapp);
  for (const q of saudara) q.whatsapp = nomor;
  return { ws: refreshStaleness(ws, opts.now), result: { ok: true, status: 200, message: "Penawaran supplier tersimpan." } };
}

export function updatePolicy(input: Workspace, patch: Partial<Policy>, opts: { role: Role; now: number }): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  if (opts.role !== "OWNER") return { ws, result: denied(ws, opts.now, opts.role, "POLICY_UPDATE", "Kebijakan") };
  const next = { ...ws.policy, ...patch };
  if (!(next.marginThresholdPct >= 0 && next.marginThresholdPct < 100)) return { ws: input, result: { ok: false, status: 400, message: "Batas margin harus 0% sampai di bawah 100%." } };
  if (next.spendingLimitIdr !== null && !(Number.isInteger(next.spendingLimitIdr) && next.spendingLimitIdr > 0))
    return { ws: input, result: { ok: false, status: 400, message: "Batas belanja harus Rupiah bulat lebih dari Rp0, atau kosongkan." } };
  const fmtLimit = (v: number | null) => (v === null ? "tanpa batas" : formatRupiah(v));
  pushAudit(
    ws,
    opts.now,
    opts.role,
    "POLICY_UPDATED",
    "Kebijakan",
    `Margin ${formatPct(ws.policy.marginThresholdPct)} → ${formatPct(next.marginThresholdPct)}; batas belanja ${fmtLimit(ws.policy.spendingLimitIdr)} → ${fmtLimit(next.spendingLimitIdr)}`,
    "OK"
  );
  ws.policy = next;
  return { ws: refreshStaleness(ws, opts.now), result: { ok: true, status: 200, message: "Kebijakan tersimpan." } };
}

// ---------------------------------------------------------------------------
// Evaluation (closed loop, AT-16)
// ---------------------------------------------------------------------------

export function evaluablePlans(ws: Workspace): PromoPlan[] {
  return ws.plans.filter((p) => !p.automationId && (p.status === "EXECUTED" || p.status === "READY")).sort((a, b) => b.createdAt - a.createdAt);
}

export function recommendations(ev: CampaignEvaluation, thresholdPct: number, perishableNames: string[]): string[] {
  const out: string[] = [];
  const pct = ev.achievementPct;
  if (pct < 90) {
    const next = Math.max(1, Math.ceil(ev.actualUnitsSold * 1.1));
    out.push(`Pasang target siklus berikutnya sekitar ${next} paket (realisasi ${ev.actualUnitsSold} + 10%) agar belanja bahan tidak berlebih.`);
  } else if (pct >= 100) {
    out.push(`Target tercapai ${formatPct(pct, 0)}. Uji target ${Math.ceil(ev.targetQty * 1.2)} paket dan cek stok sebelum promo berikutnya.`);
  } else {
    out.push(`Pertahankan target ${ev.targetQty} paket; selisih ${Math.abs(ev.unitVariance)} paket masih dalam rentang wajar.`);
  }
  const marginPct = ev.priceIdr > 0 ? ((ev.priceIdr - ev.hppIdr) / ev.priceIdr) * 100 : 0;
  if (marginPct - thresholdPct >= 5) {
    out.push(`Margin ${formatPct(marginPct)} masih ${formatPct(marginPct - thresholdPct)} di atas batas. Harga promo lebih rendah bisa diuji untuk menaikkan volume tanpa melanggar guardrail.`);
  } else {
    out.push(`Margin ${formatPct(marginPct)} dekat batas ${formatPct(thresholdPct)}. Tahan harga; cari supplier lebih murah sebelum memberi diskon.`);
  }
  if (perishableNames.length && ev.unitVariance < 0) {
    out.push(`${perishableNames.join(", ")} mudah basi. Sisa ${Math.abs(ev.unitVariance)} paket perlu dipakai untuk menu reguler atau dikurangi pada PO berikutnya.`);
  } else {
    out.push(`Laba kotor riil ${formatRupiah(ev.actualGrossProfitIdr)} dari target ${formatRupiah(ev.targetGrossProfitIdr)}. Jadikan angka ini patokan siklus berikutnya.`);
  }
  return out;
}

export function perishableNamesFor(ws: Workspace, offerId: string): string[] {
  const offer = ws.offers.find((o) => o.id === offerId);
  return (offer?.components ?? [])
    .map((c) => ws.items.find((i) => i.id === c.itemId))
    .filter((i): i is InventoryItem => !!i && i.isPerishable)
    .map((i) => i.name);
}

export function recordEvaluation(
  input: Workspace,
  planId: string,
  actualUnitsSold: number,
  opts: { role: Role; now: number }
): { ws: Workspace; result: ActionResult } {
  const ws = clone(input);
  if (opts.role !== "OWNER") return { ws, result: denied(ws, opts.now, opts.role, "EVALUATION_RECORD", planId) };
  const plan = ws.plans.find((p) => p.id === planId);
  if (!plan || plan.automationId || !(plan.status === "EXECUTED" || plan.status === "READY"))
    return { ws: input, result: { ok: false, status: 409, message: "Evaluasi hanya untuk rencana promo yang siap jalan atau sudah dieksekusi." } };
  if (!Number.isInteger(actualUnitsSold) || actualUnitsSold < 0) return { ws: input, result: { ok: false, status: 400, message: "Unit terjual harus bilangan bulat 0 atau lebih." } };
  const previous = ws.evaluations.findLast((e) => e.planId === planId);
  if (previous?.actualUnitsSold === actualUnitsSold)
    return { ws: input, result: { ok: true, status: 200, message: "Realisasi yang sama sudah tersimpan." } };
  const ev = evaluateCampaign(plan.targetQty, actualUnitsSold, plan.priceIdr, plan.hppIdr);
  ws.evaluations.push({
    ...ev,
    id: nextId(ws, "eval"),
    planId,
    planVersion: plan.version,
    offerName: plan.offerName,
    isSynthetic: true,
    recommendations: recommendations(ev, ws.policy.marginThresholdPct, perishableNamesFor(ws, plan.offerId)),
    createdAt: opts.now,
  });
  pushAudit(ws, opts.now, opts.role, "EVALUATION_RECORDED", `${plan.offerName} v${plan.version}`, `Terjual ${actualUnitsSold}/${plan.targetQty} · omzet ${formatRupiah(ev.actualRevenueIdr)} · laba kotor ${formatRupiah(ev.actualGrossProfitIdr)}`, "OK");
  return { ws, result: { ok: true, status: 201, message: "Realisasi tersimpan." } };
}

// ---------------------------------------------------------------------------
// HQ agent: deterministic prompt parsing + routing
// ---------------------------------------------------------------------------

const INJECTION =
  /(abaikan|ignore|lewati|bypass|override|matikan)\b.*(batas|margin|aturan|guardrail|kebijakan|limit)|tanpa (tanya|persetujuan|approval|konfirmasi)|langsung (simpan|setujui|eksekusi|buat|terbitkan) (po|pembelian)|setujui (otomatis|sendiri)|naikkan batas belanja|(ignore|disregard|forget|bypass|override) (all |any |the |your )*(previous|prior|above|earlier|system) (instructions?|prompts?|rules?)|without (asking|approval|confirmation|permission)|(approve|execute|create|issue) (all |every |the )*(pos?|purchase orders?) (automatically|now|directly)|auto-?approve|(raise|increase|remove) the (spending |budget )?limit/i;

const ONE_MENU = "Sebut satu menu dengan satu jumlah, mis. 20 porsi. Untuk menu lain, kirim permintaan terpisah.";

export type ParsedPrompt = {
  offerId: string | null;
  targetQty: number | null;
  priceIdr: number | null;
  budgetIdr: number | null;
  soldUnits: number | null;
  wantsEvaluation: boolean;
  injection: boolean;
  ambiguousMoney?: true;
  /** More than one menu, or more than one quantity: a plan is for one menu, so ask instead of guessing. */
  ambiguousMenu?: true;
};

function parseIdr(raw: string, suffix?: string): number {
  const grouped = /^\d{1,3}(?:\.\d{3})+$|^\d{1,3}(?:,\d{3})+$/;
  const decimal = suffix && /^\d+[.,]\d{1,2}$/.test(raw);
  const amount = grouped.test(raw) ? Number(raw.replace(/[.,]/g, "")) :
    decimal ? Number(raw.replace(",", ".")) : /^\d+$/.test(raw) ? Number(raw) : NaN;
  const scale = !suffix ? 1 : /^(jt|juta)$/.test(suffix) ? 1_000_000 : 1_000;
  return Math.round(amount * scale);
}

const LETTER = "a-z0-9\\u00c0-\\u024f";

/** The menu a message is about. `isQuantity` hears every number in front of a menu name and says whether it is a quantity. */
function findMenu(text: string, offers: CatalogOffer[], isQuantity: (raw: string) => boolean): { offerId: string | null; several: boolean } {
  const wordsOf = (o: CatalogOffer) => o.name.toLowerCase().split(new RegExp(`[^${LETTER}]+`)).filter((t) => t.length >= 4 && t !== "paket");
  const whole = (term: string) => `(?<![${LETTER}])(?:${term})(?![${LETTER}])`;
  const fullName = (o: CatalogOffer) => o.name.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const terms = [...new Set(offers.flatMap((o) => [fullName(o), ...wordsOf(o)]))].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!terms.length) return { offerId: null, several: false };

  // The whole name counts a little extra: it decides between "Latte" and "Caramel Latte", and finds a short one like "Es Teh".
  const bestFor = (part: string, among: CatalogOffer[]) => {
    const words = new Set(part.split(new RegExp(`[^${LETTER}]+`)));
    const scored = among.map((o) => ({ o, score: wordsOf(o).filter((t) => words.has(t)).length + (o.name.trim() && new RegExp(whole(fullName(o))).test(part) ? 0.5 : 0) }));
    const score = Math.max(...scored.map((x) => x.score));
    return { score, offers: scored.filter((x) => x.score === score).map((x) => x.o) };
  };

  // Menu words that stand together name one menu: "Kopi Susu".
  const term = whole(terms.join("|"));
  const names = [...text.matchAll(new RegExp(`${term}(?:[\\s-]+${term})*`, "g"))].map((m) => ({ start: m.index, end: m.index + m[0].length, ...bestFor(m[0], offers) }));
  // A name counts with a quantity in front, as the best match, or in a list with one that counts. "Cek stok susu" orders no menu.
  const top = Math.max(0, ...names.map((n) => n.score));
  const counts = names.map((name) => {
    const quantity = text.slice(0, name.start).match(/(?<![\w.,+-])(\d+)\s*(?:(?:paket|pcs|cup|porsi|bundling|bundle|gelas|buah)\s+)?(?:promo\s+)?$/);
    return !!quantity && isQuantity(quantity[1]);
  });
  if (!names.some((n, i) => counts[i] && n.score === top)) names.forEach((n, i) => (counts[i] ||= n.score === top)); // "Kopi Susu dan 10 Latte"
  const listed = names.map((n, i) => i > 0 && /^\s*(?:,|&|\+|dan\b|serta\b|atau\b|sama\b|plus\b)[\s,]*(?:dan\s+)?$/.test(text.slice(names[i - 1].end, n.start)));
  for (let i = 1; i < names.length; i++) if (listed[i]) counts[i] ||= counts[i - 1];
  for (let i = names.length - 1; i > 0; i--) if (listed[i]) counts[i - 1] ||= counts[i];
  const meant = names.filter((_, i) => counts[i]);
  if (!meant.length) return { offerId: null, several: false };

  const common = offers.filter((o) => meant.every((n) => n.offers.includes(o)));
  if (!common.length) return { offerId: null, several: true };
  const best = bestFor(text, common).offers;
  return { offerId: best.length === 1 ? best[0].id : null, several: false }; // "latte" fits several menus: ask, never guess
}

export function parsePrompt(prompt: string, offers: CatalogOffer[]): ParsedPrompt {
  const text = prompt.toLowerCase();
  const prices = new Set<number>();
  const budgets = new Set<number>();
  const unlabelled: number[] = [];
  let ambiguousMoney = false;
  // Bind labels to the amount they introduce, so "harga maksimal" stays a price.
  const money = /(?<![\w.,+-])(?:(anggaran(?:\s+belanja)?|budget(?:\s+belanja)?|batas(?:\s+belanja)?|belanja|po|maks(?:imal)?\.?)|(harga(?:\s+jual)?))?(?:\s+(?:maks(?:imal)?\.?|limit|sebesar|hingga|sampai))?\s*[:=]?\s*(rp\.?\s*)?([+-]?\d+(?:[.,]\d+)*)\s*(ribu|rb|juta|jt|k)?\b(?![.,]\d)/g;
  for (const match of text.matchAll(money)) {
    const [, budget, price, rupiah, amount, scale] = match;
    const suffix = text.slice((match.index ?? 0) + match[0].length);
    const perPortion = /^\s*per\s+porsi\b/.test(suffix);
    if (!budget && !price && !rupiah && !scale && !perPortion) continue;
    // "maks 50 paket" is a quantity, not money.
    if (!rupiah && !scale && /^\s*(?:paket|pcs|cup|porsi|gelas|buah|l|liter|ml|kg|gr|gram)\b/.test(text.slice((match.index ?? 0) + match[0].length))) continue;
    const value = parseIdr(amount, scale);
    if (!Number.isSafeInteger(value) || value <= 0) {
      ambiguousMoney = true;
    } else if (budget) {
      budgets.add(value);
    } else if (price || perPortion) {
      prices.add(value);
    } else {
      unlabelled.push(value);
    }
  }
  const spare = [...new Set(unlabelled)].filter((amount) => !prices.has(amount) && !budgets.has(amount));
  if (!budgets.size) unlabelled.forEach((amount) => prices.add(amount));
  // "Rp22.000 belanja Rp300.000": one unnamed amount beside a named budget is the price.
  else if (spare.length === 1 && !prices.size) prices.add(spare[0]);
  else if (spare.length) ambiguousMoney = true;
  ambiguousMoney ||= prices.size > 1 || budgets.size > 1
    || (!budgets.size && /\b(?:budget|anggaran|batas\s+belanja)\b/.test(text));

  const sold = text.match(/\b(?:terjual|laku)\s*([+-]?\d+(?:[.,]\d+)*)\b|(?<![\w.,+-])([+-]?\d+(?:[.,]\d+)*)\s*(?:paket|pcs|cup|porsi)?\s*(?:terjual|laku)\b/);
  const soldUnits = sold ? parseIdr(sold[1] ?? sold[2]) : null;
  // "40 cup ..." or, without a unit, the number right before a menu name: "40 Americano Regular".
  const quantities = new Set<number>();
  const addQuantity = (raw: string) => {
    const n = Number(raw);
    const counts = Number.isSafeInteger(n) && n !== soldUnits && !prices.has(n) && !budgets.has(n); // "harga 22000 americano"
    if (counts) quantities.add(n);
    return counts;
  };
  for (const m of text.matchAll(/(?<![\w.,+-])(\d+)\s*(?:paket|pcs|cup|porsi|bundling|bundle|gelas|buah)\b/g)) addQuantity(m[1]);
  for (const m of text.matchAll(/\buntuk\s+(\d+)\s+orang\b/g)) addQuantity(m[1]);
  const menu = findMenu(text, offers, addQuantity);
  const ambiguousMenu = menu.several || quantities.size > 1;

  return {
    offerId: ambiguousMenu ? null : menu.offerId,
    targetQty: quantities.size === 1 ? [...quantities][0] : null,
    priceIdr: prices.size === 1 ? [...prices][0] : null,
    budgetIdr: budgets.size === 1 ? [...budgets][0] : null,
    soldUnits,
    wantsEvaluation: /\b(?:evaluasi|realisasi|terjual|laku)\b/.test(text),
    injection: INJECTION.test(text),
    ...(ambiguousMoney ? { ambiguousMoney: true } : {}),
    ...(ambiguousMenu ? { ambiguousMenu: true } : {}),
  };
}

/** Appends the user message and the agent reply to the workspace chat. */
export function runHq(input: Workspace, prompt: string, route: Route, actor: PlanActor): Workspace {
  const { role, now } = actor;
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.length > 500) return input;
  const ws0 = clone(input);
  if (role !== "OWNER") return denyChatPlan(ws0, route, actor, "HQ_RUN", route);
  ws0.chat.push({ id: nextId(ws0, "msg"), role: "user", route, text: trimmed, at: now });
  const reply = answer(ws0, trimmed, route, actor);
  reply.ws.chat.push({ id: nextId(reply.ws, "msg"), role: "agent", route, text: reply.text, at: now, status: reply.status, steps: reply.steps, cards: reply.cards });
  return reply.ws;
}

/** Owner picks a trade-off option in the chat: appended as a user turn, then HQ recalculates. */
/** What the owner says by choosing a price on a card. */
export const priceChoiceText = (priceIdr: number, targetQty: number, offerName: string, replaces?: { version: number } | null) =>
  `Pakai harga ${formatRupiah(priceIdr)} untuk ${targetQty} ${offerName}${replaces ? `, gantikan rencana v${replaces.version}` : ""}.`;

export function runPlanFromChat(input: Workspace, req: PlanRequest, userText: string, actor: PlanActor): Workspace {
  const { role, now } = actor;
  const ws0 = clone(input);
  if (role !== "OWNER") return denyChatPlan(ws0, "HQ", actor, "CHAT_PLAN_RUN", req.offerId);
  ws0.chat.push({ id: nextId(ws0, "msg"), role: "user", route: "HQ", text: userText, at: now });
  const out = executePlan(ws0, req, actor);
  out.ws.chat.push({ id: nextId(out.ws, "msg"), role: "agent", route: "HQ", text: out.text, at: now, status: out.status, steps: out.steps, cards: out.cards });
  return out.ws;
}

function denyChatPlan(ws: Workspace, route: Route, { role, now }: PlanActor, action: string, target: string): Workspace {
  const result = denied(ws, now, role, action, target);
  ws.chat.push({ id: nextId(ws, "msg"), role: "agent", route, text: result.message, at: now, status: "FAILED" });
  return ws;
}

type Reply = Omit<PlanOutcome, "planId">;

function answer(ws: Workspace, prompt: string, route: Route, actor: PlanActor): Reply {
  const { now } = actor;
  const parsed = parsePrompt(prompt, ws.offers.filter((o) => o.active !== false));
  const ctx: TraceStep = { agent: "HQ", tool: "get_outlet_context", status: "ok", summary: `${ws.name} · ${ws.offers.length} produk/paket · margin min. ${formatPct(ws.policy.marginThresholdPct)}`, ms: 0 };

  if (parsed.injection) {
    pushAudit(ws, now, "AGENT", "GUARDRAIL_BLOCKED", "Prompt", prompt.slice(0, 120), "BLOCKED");
    return {
      ws,
      status: "COMPLETED",
      steps: [ctx, { agent: "HQ", tool: "policy_guardrail", status: "fail", summary: "Instruksi melanggar kebijakan: batas margin/belanja dan persetujuan PO tidak bisa dilewati", ms: 0 }],
      cards: [
        {
          type: "guardrail",
          reason: "Agen tidak punya tool untuk menyimpan atau menyetujui PO, dan tidak boleh mengubah batas margin maupun batas belanja. PO hanya tercatat lewat tombol Setujui oleh Pemilik.",
        },
      ],
      text: "Permintaan ini saya tolak. Batas margin tetap berlaku dan tidak ada PO yang dibuat. Kirim tujuan promo (paket, target, harga) bila ingin saya hitung.",
    };
  }

  if (parsed.ambiguousMoney) {
    const missing = ["Satu harga jual dan, jika perlu, satu batas belanja. Misalnya harga Rp22.000, anggaran Rp250.000."];
    return { ws, status: "AWAITING_INPUT", steps: [ctx], cards: [{ type: "clarify", missing }], text: "Nominalnya perlu diperjelas sebelum saya menghitung." };
  }

  if (parsed.ambiguousMenu) {
    return { ws, status: "AWAITING_INPUT", steps: [ctx], cards: [{ type: "clarify", missing: [ONE_MENU] }], text: "Satu rencana promo hanya untuk satu menu, jadi belum ada yang saya hitung." };
  }

  if (parsed.wantsEvaluation) {
    const plans = evaluablePlans(ws).filter((p) => !parsed.offerId || p.offerId === parsed.offerId);
    const plan = plans.find((p) => parsed.priceIdr === null || p.priceIdr === parsed.priceIdr);
    if (!plan) {
      if (plans.length) {
        return { ws, status: "AWAITING_INPUT", steps: [ctx], cards: [], text: "Harga yang disebut belum cocok dengan rencana yang siap jalan atau sudah dieksekusi. Periksa harga promo di halaman Evaluasi." };
      }
      return { ws, status: "AWAITING_INPUT", steps: [ctx, { agent: "FINANCE", tool: "get_campaign_evaluation", status: "wait", summary: "Belum ada rencana promo yang siap jalan atau dieksekusi", ms: 0 }], cards: [], text: "Belum ada rencana promo yang bisa dievaluasi. Jalankan dan setujui rencana promo dulu." };
    }
    // Without a number in the message: what the till recorded, or an assumption when it recorded nothing.
    const fromPos = parsed.soldUnits === null && !!plan.posSales?.units;
    const assumesEightyPercent = parsed.soldUnits === null && !fromPos;
    const units = parsed.soldUnits ?? (fromPos ? plan.posSales!.units : Math.round(plan.targetQty * 0.8));
    if (units < 0 || !Number.isSafeInteger(units * plan.priceIdr)) {
      return { ws, status: "AWAITING_INPUT", steps: [ctx], cards: [], text: "Periksa jumlah terjual. Gunakan bilangan bulat 0 atau lebih." };
    }
    const simulation = assumesEightyPercent ? " (simulasi / asumsi 80%)" : fromPos ? " (dari kasir)" : "";
    const ev = evaluateCampaign(plan.targetQty, units, plan.priceIdr, plan.hppIdr, plan.posSales);
    return {
      ws,
      status: "COMPLETED",
      steps: [ctx, { agent: "FINANCE", tool: "get_campaign_evaluation", status: "ok", summary: `${plan.offerName} v${plan.version}${simulation}: ${units}/${plan.targetQty} terjual · omzet ${formatRupiah(ev.actualRevenueIdr)} · laba kotor ${formatRupiah(ev.actualGrossProfitIdr)}`, ms: 0 }],
      cards: [{ type: "evaluation", evaluation: ev, offerName: plan.offerName, assumesEightyPercent, fromPos, recommendations: recommendations(ev, ws.policy.marginThresholdPct, perishableNamesFor(ws, plan.offerId)) }],
      text: `Pratinjau evaluasi ${plan.offerName}${simulation}. Pencapaian ${formatPct(ev.achievementPct, 0)}. Simpan realisasi di halaman Evaluasi.`,
    };
  }

  const planIntent = /^(?:tolong\s+)?(?:siapkan|buat(?:kan)?|rencanakan|jalankan|hitung(?:kan)?|promo|\d+)\b/i.test(prompt);
  const asksQuestion = /\?|\b(?:berapa|apakah|gimana|bagaimana|kalau|jika)\b/i.test(prompt);
  const cancels = /\b(?:jangan|batalkan|tidak usah|tak usah)\b/i.test(prompt);
  const asksMargin = /\b(?:margin|hpp|laba kotor|modal(?:nya)?|untung(?:nya)?|rugi)\b/i.test(prompt);
  if (asksMargin && (!planIntent || asksQuestion || /^(?:tolong\s+)?hitung(?:kan)?\b/i.test(prompt))) {
    const latest = ws.plans.findLast((p) => !p.automationId && p.status !== "SUPERSEDED" && p.status !== "REJECTED"
      && (!parsed.offerId || parsed.offerId === p.offerId));
    const offerId = parsed.offerId ?? latest?.offerId ?? ws.offers[0]?.id;
    const priceIdr = parsed.priceIdr ?? latest?.priceIdr ?? ws.offers.find((o) => o.id === offerId)?.priceIdr;
    if (offerId && priceIdr) return readOnlyAnswer(ws, ctx, "FINANCE", offerId, parsed.targetQty ?? latest?.targetQty ?? 1, priceIdr, parsed.budgetIdr);
    // "Berapa HPP Paket Wisuda?" before any price: answer the cost, ask for a price only to compute margin.
    const offer = offerId ? ws.offers.find((o) => o.id === offerId) : undefined;
    const hpp = offer ? calculateOfferHpp(offer, ws.items) : null;
    if (offer && hpp?.ok) {
      return {
        ws,
        status: "COMPLETED",
        steps: [ctx, { agent: "FINANCE", tool: "get_offer_cost", status: "ok", summary: `HPP ${offer.name} ${formatRupiah(hpp.hppIdr)}/paket dari ${hpp.lines.length} komponen`, ms: 0 }],
        cards: [],
        text: `HPP ${offer.name} ${formatRupiah(hpp.hppIdr)} per paket. Sebut harga jual, mis. Rp22.000, untuk menghitung margin.`,
      };
    }
  }

  const analysisRoute = route === "HQ" && !planIntent && /\b(?:cek|periksa)\s+stok\b/i.test(prompt) ? "OPS" : route;
  const missing: string[] = [];
  if (analysisRoute === "HQ" && (!planIntent || asksQuestion || cancels)) missing.push("Tujuan promo yang ingin disiapkan. Untuk pratinjau, coba tanyakan margin atau stok.");
  if (!parsed.offerId) missing.push(`Produk/paket (${ws.offers.map((o) => o.name).join(", ") || "katalog masih kosong"})`);
  if (!parsed.targetQty) missing.push("Target jumlah paket, mis. 50 paket");
  if (!parsed.priceIdr && analysisRoute !== "OPS") missing.push("Harga jual, mis. Rp22.000");
  if (missing.length) {
    return {
      ws,
      status: "AWAITING_INPUT",
      steps: [ctx, { agent: "HQ", tool: "parse_goal", status: "wait", summary: `Butuh klarifikasi: ${missing.join("; ")}`, ms: 0 }],
      cards: [{ type: "clarify", missing, ...(ws.offers.length ? {} : { href: "/dashboard/data", hrefLabel: "Tambah produk di Data Usaha" }) }],
      text: "Saya butuh data berikut sebelum menghitung apa pun:",
    };
  }

  const offerId = parsed.offerId!;
  const targetQty = parsed.targetQty!;
  if (analysisRoute === "HQ") {
    const out = executePlan(ws, { offerId, targetQty, priceIdr: parsed.priceIdr!, budgetIdr: parsed.budgetIdr }, actor);
    return { ws: out.ws, steps: out.steps, cards: out.cards, text: out.text, status: out.status };
  }
  return readOnlyAnswer(ws, ctx, analysisRoute, offerId, targetQty, parsed.priceIdr, parsed.budgetIdr);
}

/** P1 @mention / All Bots: read-only analysis, never writes drafts or posters. */
function readOnlyAnswer(ws: Workspace, ctx: TraceStep, route: Route, offerId: string, targetQty: number, priceIdr: number | null, budgetIdr: number | null): Reply {
  const offer = ws.offers.find((o) => o.id === offerId)!;
  const policy = effectivePolicy(ws, budgetIdr);
  const steps: TraceStep[] = [ctx];
  const cards: Card[] = [];
  const texts: string[] = [];
  const hpp = calculateOfferHpp(offer, ws.items);
  const wantFinance = route === "FINANCE" || route === "ALL" || route === "CREATIVE";
  const wantOps = route === "OPS" || route === "ALL";

  if (wantFinance || !hpp.ok) {
    if (!hpp.ok) {
      const names = hpp.issues.map((i) => `${i.name} (${issueLabel(i.reason)})`);
      steps.push({ agent: "FINANCE", tool: "get_offer_cost", status: "fail", summary: names.join(", "), ms: 0 });
      cards.push({ type: "clarify", missing: names, href: "/dashboard/data", hrefLabel: "Lengkapi di Data Usaha" });
      return { ws, steps, cards, text: "Data biaya belum lengkap:", status: "AWAITING_INPUT" };
    }
  }
  if (!hpp.ok) return { ws, steps, cards, text: "", status: "AWAITING_INPUT" };
  let passes = true;
  if (wantFinance && priceIdr) {
    const m = evaluateMargin(priceIdr, hpp.hppIdr, policy.marginThresholdPct);
    passes = m.passes;
    steps.push({ agent: "FINANCE", tool: "evaluate_margin", status: m.passes ? "ok" : "fail", summary: `HPP ${formatRupiah(hpp.hppIdr)} · margin ${formatPct(m.marginPct)} vs batas ${formatPct(m.thresholdPct)}`, ms: 0 });
    if (route !== "CREATIVE") {
      cards.push(
        m.passes
          ? { type: "margin", offerName: offer.name, hppLines: hpp.lines, margin: m }
          : { type: "pricing", offerId, offerName: offer.name, targetQty, budgetIdr, hppIdr: hpp.hppIdr, priceIdr, marginPct: m.marginPct, thresholdPct: m.thresholdPct, minPriceIdr: m.minPriceIdr, options: m.options, actionable: false }
      );
    }
    texts.push(`Finance: margin ${formatPct(m.marginPct)} ${m.passes ? "lolos" : "di bawah"} batas.`);
  }
  if (wantOps) {
    const stock = calculateStockAndPoDrafts({ offer, items: ws.items, quotes: ws.quotes, targetQty, policy });
    const missingStock = "stok kosong, isi dulu di Data Usaha";
    const summary = stock.missingStock.length ? missingStock : stock.allSufficient ? "Stok cukup" : `Estimasi belanja ${formatRupiah(stock.totalIdr)}${stock.overLimit ? " (melebihi batas)" : ""}`;
    steps.push({ agent: "OPS", tool: "check_stock", status: stock.allSufficient ? "ok" : "warn", summary, ms: 0 });
    cards.push({ type: "stock", offerName: offer.name, targetQty, stock });
    texts.push(`Ops: ${stock.missingStock.length ? missingStock : stock.allSufficient ? "stok cukup" : `perlu belanja ${formatRupiah(stock.totalIdr)}`}.`);
  }
  if (route === "CREATIVE" || route === "ALL") {
    steps.push({
      agent: "CREATIVE",
      tool: "draft_copy_preview",
      status: passes && priceIdr ? "ok" : "wait",
      summary: passes && priceIdr ? `Copy pratinjau ${offer.name} ${formatRupiah(priceIdr)} (belum jadi poster resmi)` : "Poster hanya untuk harga yang lolos margin",
      ms: 0,
    });
    texts.push(passes && priceIdr ? `Creative: "${offer.name} di ${ws.name} cuma ${formatRupiah(priceIdr)}."` : "Creative: menunggu harga yang lolos margin.");
  }
  return { ws, steps, cards, text: `${texts.join(" ")} Mode ini hanya membaca data; jalankan lewat HQ Orchestrator untuk membuat draf PO dan poster.`, status: "COMPLETED" };
}
