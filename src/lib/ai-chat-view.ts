// Pure mapping from /api/chat payloads to the Chat HQ view. No business numbers are computed here.
import type { StoredMessage } from "@/lib/ai/chat-service";
import type { ChatError, History, PendingPrice, Turn } from "@/lib/chat-client";
import type { AgentKey, Card, ChatMessage, Route, TraceStep } from "@/lib/workspace-model";

/** Server artifacts have no local record, so they render from their own payload. */
export type ServerCard =
  | { kind: "PO_DRAFT"; id: string; version: number; status: string; totalIdr: number; expiresAt: string; items: { itemId: string; itemName: string; supplierName: string; packs: number; packLabel: string; totalIdr: number }[] }
  | { kind: "PROMO_POSTER"; id: string; status: string; pngBase64: string; width: number; height: number; priceIdr: number; copy: { headline: string; priceLabel: string; offerName: string; promoPeriod: string } }
  | { kind: "tool_result"; id: string; tool: string; status: string };

export type ViewMessage = ChatMessage & { serverCards?: ServerCard[] };

const WAITING = new Set(["blocked", "forbidden"]);
const FAILED = /fail|error|conflict|timeout/i;

export function stepStatus(status: string): TraceStep["status"] {
  if (status === "ok" || status === "running") return "ok";
  if (WAITING.has(status)) return "wait";
  return FAILED.test(status) ? "fail" : "warn";
}

const STEP_SUMMARY: Record<string, string> = {
  ok: "Berhasil", running: "Sedang diproses", blocked: "Ditahan aturan bisnis", forbidden: "Tidak diizinkan",
  missing_data: "Data belum lengkap", stale: "Data sudah berubah", not_found: "Tidak ditemukan", invalid_input: "Input tidak valid",
};

export function toSteps(steps: Turn["steps"]): TraceStep[] {
  return steps.map((s) => ({
    agent: (s.agent === "STAFF" ? "HQ" : s.agent) as AgentKey,
    tool: s.tool,
    status: stepStatus(s.status),
    summary: STEP_SUMMARY[s.status] ?? s.status,
    ms: s.durationMs,
  }));
}

type Offers = { id: string; name: string }[];

export function toCards(cards: StoredMessage["cards"], offers: Offers, pending: PendingPrice | null): { cards: Card[]; serverCards: ServerCard[] } {
  const out: Card[] = [];
  const serverCards: ServerCard[] = [];
  // The stock payload has no offer or target of its own; both come from the pricing card of the same reply.
  const pricing = cards.find((c) => c.kind === "pricing")?.typedPayload as
    | { offerId: string; targetQty: number; hppIdr: number; priceIdr: number; marginPct: number; marginPctDisplay: number; thresholdPct: number; passes: boolean; minPriceIdr: number; options: { priceIdr: number; marginPct: number }[] }
    | undefined;
  const offerName = offers.find((o) => o.id === pricing?.offerId)?.name ?? pricing?.offerId ?? "";

  for (const c of cards) {
    const p = c.typedPayload;
    if (c.kind === "pricing" && pricing) {
      out.push(pricing.passes
        ? { type: "margin", offerName, hppLines: [], margin: pricing }
        : {
            type: "pricing", offerId: pricing.offerId, offerName, targetQty: pricing.targetQty, budgetIdr: null,
            hppIdr: pricing.hppIdr, priceIdr: pricing.priceIdr, marginPct: pricing.marginPct, thresholdPct: pricing.thresholdPct,
            minPriceIdr: pricing.minPriceIdr, options: pricing.options.filter((o) => !pending || pending.options.includes(o.priceIdr)),
            actionable: !!pending,
          });
    } else if (c.kind === "stock") {
      out.push({ type: "stock", offerName, targetQty: pricing?.targetQty ?? 0, stock: p as unknown as Extract<Card, { type: "stock" }>["stock"] });
    } else if (c.kind === "PO_DRAFT") {
      serverCards.push({ kind: "PO_DRAFT", id: String(p.draftId), version: Number(p.version), status: String(p.draftStatus), totalIdr: Number(p.totalIdr), expiresAt: String(p.expiresAt), items: p.items as Extract<ServerCard, { kind: "PO_DRAFT" }>["items"] });
    } else if (c.kind === "PROMO_POSTER") {
      serverCards.push({ ...(p as unknown as Omit<Extract<ServerCard, { kind: "PROMO_POSTER" }>, "kind" | "id">), kind: "PROMO_POSTER", id: String(p.posterId) });
    } else if (c.kind === "tool_result") {
      serverCards.push({ kind: "tool_result", id: c.cardId, tool: String(p.tool), status: String(p.status ?? "") });
    }
  }
  return { cards: out, serverCards };
}

/** Only the newest reply may still be waiting for a price choice. */
export function toViewMessages(history: History, route: Route, offers: Offers): ViewMessage[] {
  return history.messages.map((m, i) => {
    const at = Date.parse(m.createdAt);
    if (m.agent === null) return { id: m.id, role: "user", route, text: m.text, at };
    const run = history.runs[m.runId];
    const pending = i === history.messages.length - 1 ? (run?.pendingAction ?? null) : null;
    return {
      id: m.id, role: "agent", route, text: m.text, at,
      status: m.status === "RUNNING" ? undefined : m.status,
      steps: toSteps(run?.trace ?? []),
      ...toCards(m.cards, offers, pending),
    };
  });
}

export function errorText(error: ChatError): string {
  switch (error.code) {
    case "UNAUTHENTICATED": return "Belum ada sesi masuk di server, jadi pesan tidak diproses.";
    case "FORBIDDEN": return "Akun ini tidak diizinkan melakukan permintaan tersebut.";
    case "RATE_LIMITED": {
      const at = error.retryAt ? new Date(error.retryAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) : null;
      return `Batas percakapan tercapai. Coba lagi${at ? ` setelah pukul ${at}` : " nanti"}.`;
    }
    case "STALE_ACTION": return "Pilihan harga sudah tidak berlaku. Percakapan dimuat ulang.";
    case "SESSION_EXPIRED": return "Sesi rencana berakhir. Kirim ulang tujuan promonya.";
    case "RUN_IN_PROGRESS": return "Permintaan sebelumnya masih diproses. Muat ulang sebentar lagi.";
    case "NOT_FOUND": return "Percakapan tidak ditemukan. Kirim pesan baru.";
    case "INVALID_INPUT": return "Pesan tidak dapat diterima. Periksa isinya (maksimal 500 karakter).";
    case "STREAM_INTERRUPTED":
    case "NETWORK": return "Koneksi terputus. Coba lagi; permintaan yang sama tidak akan diproses dua kali.";
    default: return "Server belum dapat memproses permintaan. Coba lagi.";
  }
}
