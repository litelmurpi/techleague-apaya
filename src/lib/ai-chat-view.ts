// The stored turns of /api/chat as the Chat HQ page shows them. Pure mapping: every figure was calculated by the tools.
import type { ChatEvent, StoredMessage, StoredRun } from "./ai/chat-service";
import { formatQty, formatRupiah, type BaseUnit, type HppLine, type MarginResult, type RankedQuote, type StockPlan } from "./umkm-engine";
import type { Card, ChatMessage, OpenPlan, Route, TraceStep } from "./workspace-model";

const WAITING = new Set(["blocked", "forbidden"]);
const FAILED = /fail|error|conflict|timeout/i;

export function stepStatus(status: string): TraceStep["status"] {
  if (status === "ok") return "ok";
  if (WAITING.has(status)) return "wait";
  return FAILED.test(status) ? "fail" : "warn";
}

const STATUS_TEXT: Record<string, string> = {
  ok: "Berhasil",
  blocked: "Ditahan aturan bisnis",
  forbidden: "Tidak diizinkan",
  missing_data: "Data belum lengkap",
  stale: "Data sudah berubah",
  not_found: "Tidak ditemukan",
  invalid_input: "Input tidak valid",
};
const statusText = (status: string) => STATUS_TEXT[status] ?? "Gagal diproses";

export const toSteps = (trace: StoredRun["trace"]): TraceStep[] =>
  trace.map((s) => ({ agent: s.agent, tool: s.tool, status: stepStatus(s.status), summary: statusText(s.status), ms: s.durationMs }));

/** A run while its events arrive: the steps that ended, then what is going on now. */
export type LiveRun = { ended: TraceStep[]; now: (Pick<TraceStep, "agent" | "tool"> & { traceId?: string })[] };

export function followRun(live: LiveRun, event: ChatEvent): LiveRun {
  switch (event.type) {
    case "agent.started":
      return { ...live, now: [{ agent: event.agent, tool: "model.generate" }] };
    case "tool.started":
      // The model has answered by calling this tool.
      return { ...live, now: [...live.now.filter((s) => s.traceId), { agent: event.agent, tool: event.tool, traceId: event.traceId }] };
    case "tool.completed": {
      const step = live.now.find((s) => s.traceId === event.traceId);
      if (!step) return live;
      const { agent, tool } = step;
      return { ended: [...live.ended, { agent, tool, status: stepStatus(event.status), summary: statusText(event.status), ms: event.durationMs }], now: live.now.filter((s) => s !== step) };
    }
    default:
      return live;
  }
}

/** The price question a run still waits for, with what only the server knows of it. */
export type OpenQuestion = { conversationId: string; planId: string; version: number; options: number[]; budgetIdr: number | null; replaces: OpenPlan | null };
type Offers = { id: string; name: string }[];
type Pricing = MarginResult & { offerId: string; targetQty: number };

const DAY = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", day: "numeric", month: "short" });
const day = (date: string, shift = 0) => DAY.format(Date.parse(date) + shift * 86_400_000);
const amount = (qty: number | null, unit: string | null) => (qty === null ? "belum dicatat" : unit ? formatQty(qty, unit as BaseUnit) : String(qty));

function pricingCard(p: Pricing, offers: Offers, question: OpenQuestion | null, closed: boolean): Card {
  const { offerId, targetQty, priceIdr, hppIdr, marginPct, thresholdPct, minPriceIdr } = p;
  const offerName = offers.find((o) => o.id === offerId)?.name ?? "Paket";
  const asks = question && { question: { conversationId: question.conversationId, planId: question.planId, version: question.version } };
  const budgetIdr = question?.budgetIdr ?? null;
  const replaces = question?.replaces ?? null;
  if (!p.passes) {
    const options = question ? p.options.filter((o) => question.options.includes(o.priceIdr)) : p.options;
    return { type: "pricing", offerId, offerName, targetQty, budgetIdr, hppIdr, priceIdr, marginPct, thresholdPct, minPriceIdr, options, actionable: !!question, replaces, ...asks, ...(closed ? { closed } : {}) };
  }
  if (asks && replaces) return { type: "replace", offerId, offerName, targetQty, priceIdr, budgetIdr, replaces, ...asks };
  return { type: "margin", offerName, hppLines: [], margin: p };
}

/** What a specialist read. The runtime writes no sentence about it yet, so these rows are the answer. */
function readCard(tool: string, status: string, data: unknown, offers: Offers): Card {
  // Shapes of src/lib/ai/context.ts and promo-tools.ts. Staff payloads arrive without the owner's fields.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d = data as any;
  const facts = (title: string, rows: [string, string][], note?: string): Card => ({ type: "facts", title, rows: rows.map(([label, value]) => ({ label, value })), ...(note ? { note } : {}) });
  const offerName = (id: string) => offers.find((o) => o.id === id)?.name ?? "Menu";
  if (d === null || d === undefined) return facts("Belum ada jawaban", [], `${statusText(status)}. Sebutkan menu, jumlah, harga atau periodenya, lalu kirim lagi.`);
  switch (tool) {
    case "evaluate_margin":
      return pricingCard(d as Pricing, offers, null, false);
    case "check_stock":
      return { type: "stock", offerName: "", targetQty: 0, stock: d as StockPlan };
    case "get_offer_cost":
      return facts("HPP per porsi", [...(d.lines as HppLine[]).map((l): [string, string] => [`${l.name} · ${formatQty(l.qty, l.baseUnit)}`, formatRupiah(l.costIdr)]), ["Total HPP", formatRupiah(d.hppIdr)]]);
    case "get_sales_summary": {
      const days = Math.round((Date.parse(d.endExclusive) - Date.parse(d.start)) / 86_400_000);
      return facts(
        `Penjualan ${day(d.start)} sampai ${day(d.endExclusive, -1)}`,
        [["Terjual", `${d.units} porsi`], ["Omzet", formatRupiah(d.revenueIdr)], ["HPP", formatRupiah(d.cogsIdr)], ["Laba kotor", formatRupiah(d.grossProfitIdr)]],
        status === "ok" ? undefined : `Baru ${d.observedDays} dari ${days} hari yang tercatat. Hari ini baru terhitung setelah tutup buku.`
      );
    }
    case "get_inventory_status":
    case "get_operational_stock":
      return facts("Stok tercatat", [[d.name, amount(d.available, d.unit)]]);
    case "get_related_context":
    case "get_menu_recipe":
      return facts(
        `Resep dan stok ${d.name}`,
        (d.components as { name: string | null; qty: number; unit: string | null; stock?: number | null; stockUnit?: string | null }[]).map((c) => [
          `${c.name ?? "Bahan"} · ${c.qty} ${c.unit ?? ""}`.trim(),
          c.stock === undefined ? "" : `stok ${amount(c.stock, c.stockUnit ?? null)}`,
        ])
      );
    case "compare_supplier_quotes":
      return facts("Perbandingan pemasok", (d as RankedQuote[]).map((q) => [`${q.supplierName} · ${q.packs} × ${q.packLabel} · ${q.leadTimeDays} hari`, formatRupiah(q.totalIdr)]), "Urutan pertama adalah pilihan aturan pemasok. Belum ada pesanan yang dibuat.");
    case "preview_promo":
      return facts("Pratinjau copy promo", [[d.name, formatRupiah(d.priceIdr)]], d.copy);
    case "get_demand_forecast": {
      const forecast = d.forecast ?? d;
      const points = forecast.predictions as { date: string; point: number }[];
      return facts(`Prakiraan ${offerName(forecast.entityId)}`, points.map((p) => [day(p.date), `${Math.round(p.point)} porsi`]), points.length ? "Prakiraan dari penjualan yang sudah tercatat, bukan kepastian." : "Riwayat penjualan belum cukup untuk prakiraan.");
    }
    case "get_demand_pattern": {
      const { weekendMean, weekdayMean, relativeLiftPct } = d.value as { weekendMean: number; weekdayMean: number; relativeLiftPct: number | null };
      const perDay = (n: number) => `${n.toFixed(1).replace(".", ",")} porsi per hari`;
      const lift = relativeLiftPct === null ? [] : ([["Selisih akhir pekan", `${relativeLiftPct < 0 ? "" : "+"}${relativeLiftPct.toFixed(1).replace(".", ",")}%`]] as [string, string][]);
      return facts("Pola akhir pekan dan hari kerja", [["Akhir pekan", perDay(weekendMean)], ["Hari kerja", perDay(weekdayMean)], ...lift], `Dari ${d.sampleCount} hari yang tercatat, ${day(d.periodStart)} sampai ${day(d.periodEndExclusive, -1)}, untuk seluruh outlet.`);
    }
    case "get_campaign_evaluation": {
      const e = d.evaluation;
      return facts("Evaluasi promo", [["Terjual", `${e.actualUnitsSold} dari ${e.targetQty}`], ["Omzet riil", formatRupiah(e.actualRevenueIdr)], ["Laba kotor riil", formatRupiah(e.actualGrossProfitIdr)]]);
    }
    case "get_active_promotions":
      return facts("Promo aktif", (d as { offerName: string; priceIdr: number }[]).map((p) => [p.offerName, formatRupiah(p.priceIdr)]), d.length ? undefined : "Belum ada promo yang bisa dijual di kasir.");
    case "get_my_tasks": {
      const tasks = d as { title: string; status: string }[];
      return facts("Tugas outlet", tasks.map((t) => [t.title, t.status === "OPEN" ? "Belum selesai" : "Selesai"]), tasks.some((t) => t.status === "OPEN") ? "Selesaikan dan catat hasilnya di halaman Tugas." : "Tidak ada tugas yang terbuka.");
    }
    case "get_staff_context":
      return facts(`Menu ${d.outletName}`, (d.offers as { name: string }[]).map((o) => [o.name, ""]));
    default:
      return facts("Hasil agen", [], statusText(status));
  }
}

/** `closed`: the price question of this reply was answered or left. */
export function toCards(cards: StoredMessage["cards"], offers: Offers, question: OpenQuestion | null, closed = false): Card[] {
  const pricing = cards.find((c) => c.kind === "pricing")?.typedPayload as Pricing | undefined;
  const draftIds = cards.filter((c) => c.kind === "PO_DRAFT").map((c) => String(c.typedPayload.draftId));
  return cards.flatMap((c, i): Card[] => {
    const p = c.typedPayload;
    if (c.kind === "pricing") return [pricingCard(p as unknown as Pricing, offers, question, closed)];
    // The stock payload names neither the menu nor the target; both are on the pricing card of the same reply.
    if (c.kind === "stock") return [{ type: "stock", offerName: offers.find((o) => o.id === pricing?.offerId)?.name ?? "", targetQty: pricing?.targetQty ?? 0, stock: p as unknown as StockPlan }];
    if (c.kind === "PO_DRAFT") return cards.findIndex((x) => x.kind === "PO_DRAFT") === i ? [{ type: "approval", draftIds }] : [];
    if (c.kind === "PROMO_POSTER") return [{ type: "poster", posterId: `poster-${String(p.planId)}` }];
    return c.kind === "tool_result" ? [readCard(String(p.tool), String(p.status), p.data, offers)] : [];
  });
}

export function toViewMessage(m: StoredMessage, at: { conversationId: string; route: Route; trace: StoredRun["trace"]; offers: Offers; question: OpenQuestion | null; closed: boolean }): ChatMessage {
  const base = { id: m.id, route: at.route, text: m.text, at: Date.parse(m.createdAt), ai: { conversationId: at.conversationId, runId: m.runId } };
  if (m.agent === null) return { ...base, role: "user" };
  return { ...base, role: "agent", status: m.status === "RUNNING" ? undefined : m.status, steps: toSteps(at.trace), cards: toCards(m.cards, at.offers, at.question, at.closed) };
}

/** Why the server did not answer, in words for the person who asked. */
export function errorText(error: { status: number; code: string; details?: unknown }): string {
  switch (error.code) {
    case "FORBIDDEN":
      return "Akun ini tidak diizinkan melakukan permintaan tersebut.";
    case "RATE_LIMITED": {
      const { retryAt } = (error.details ?? {}) as { retryAt?: string };
      const at = retryAt ? new Date(retryAt).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit" }) : null;
      return `Batas percakapan AI tercapai. Coba lagi${at ? ` setelah pukul ${at}` : " nanti"}.`;
    }
    case "STALE_ACTION":
      return "Pilihan ini sudah tidak berlaku. Kirim ulang tujuan promonya.";
    case "PLAN_CHANGED":
      return "Rencana yang terbuka sudah berubah, jadi tidak ada yang diganti. Kirim ulang tujuan promonya.";
    case "RUN_IN_PROGRESS":
      return "Permintaan ini masih diproses. Tunggu sebentar, lalu muat ulang percakapan.";
    case "NOT_FOUND":
      return "Percakapan tidak ditemukan. Kirim pesan baru.";
    case "INVALID_INPUT":
      return "Pesan tidak dapat diterima. Periksa isinya (maksimal 500 karakter).";
    default:
      return error.status === 0 ? "Server tidak menjawab. Kirim ulang pesan yang sama; permintaan itu tidak diproses dua kali." : "Server belum dapat memproses permintaan. Coba lagi.";
  }
}
