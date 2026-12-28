// Pure view mapping for the Chat HQ page: threads are the existing routing targets over the
// workspace chat (ws.chat). No business logic here; every number comes from workspace-model.
import type { AgentKey, ChatMessage, PoDraft, Route, TraceStep, Workspace } from "@/lib/workspace-model";

export const AGENT_NAME: Record<AgentKey | "STAFF", string> = { STAFF: "Asisten Staf", HQ: "HQ Orchestrator", FINANCE: "Finance", OPS: "Ops", CREATIVE: "Creative" };

const WIB_DAY = new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "short" });
const WIB_TIME = new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false });

/** "Hari ini 09.12" (WIB), or "14 Des 09.12" for other days; short drops the "Hari ini" prefix. */
export function dayStamp(at: number, now: number, short = false): string {
  const time = WIB_TIME.format(at).replace(":", ".");
  if (WIB_DAY.format(at) === WIB_DAY.format(now)) return short ? time : `Hari ini ${time}`;
  return `${WIB_DAY.format(at)} ${time}`;
}

export type ThreadDef = { route: Route; agent: AgentKey | "STAFF"; title: string; role: string };

export const THREADS: ThreadDef[] = [
  { route: "HQ", agent: "HQ", title: "HQ Orchestrator", role: "Koordinator" },
  { route: "FINANCE", agent: "FINANCE", title: "Finance", role: "Margin" },
  { route: "OPS", agent: "OPS", title: "Ops", role: "Stok & PO" },
  { route: "CREATIVE", agent: "CREATIVE", title: "Creative", role: "Poster" },
];

/** Staff talk to their own assistant only; the AI chat refuses them the owner's agents. */
export const STAFF_THREADS: ThreadDef[] = [{ route: "HQ", agent: "STAFF", title: "Asisten Staf", role: "Tugas & stok" }];

const TOOL_LABEL: Record<string, string> = {
  get_outlet_context: "Baca konteks outlet",
  parse_goal: "Pahami tujuan",
  resolve_offer: "Cari produk/paket",
  policy_guardrail: "Cek kebijakan",
  get_offer_cost: "Hitung HPP",
  evaluate_margin: "Cek margin",
  propose_pricing_options: "Siapkan opsi harga",
  check_stock: "Cek stok",
  compare_supplier_quotes: "Bandingkan pemasok",
  prepare_po_draft: "Siapkan draf PO",
  generate_promo_poster: "Siapkan poster",
  draft_copy_preview: "Tulis copy pratinjau",
  get_campaign_evaluation: "Evaluasi promo",
  delegate_finance: "Teruskan ke Finance",
  delegate_read: "Teruskan ke divisi terkait",
  get_sales_summary: "Ringkas penjualan",
  get_demand_forecast: "Prakirakan permintaan",
  get_demand_pattern: "Baca pola penjualan",
  get_inventory_status: "Cek stok bahan",
  get_operational_stock: "Cek stok bahan",
  get_related_context: "Baca resep dan stok",
  get_menu_recipe: "Baca resep",
  preview_promo: "Tulis copy pratinjau",
  get_active_promotions: "Lihat promo aktif",
  get_my_tasks: "Lihat tugas",
  get_staff_context: "Lihat menu outlet",
  "model.generate": "Hubungi model AI",
};

/** Business label for a trace step; unknown tools fall back to readable words. */
export function stepLabel(tool: string): string {
  return TOOL_LABEL[tool] ?? tool.replaceAll("_", " ");
}

export const STEP_STATUS: Record<TraceStep["status"], string> = { ok: "Selesai", fail: "Gagal", wait: "Ditahan", warn: "Perhatian" };

/** "4 langkah · 1 gagal · 2 ditahan" */
export function stepSummary(steps: TraceStep[]): string {
  const n = (s: TraceStep["status"]) => steps.filter((x) => x.status === s).length;
  return [`${steps.length} langkah`, n("fail") && `${n("fail")} gagal`, n("wait") && `${n("wait")} ditahan`, n("warn") && `${n("warn")} perlu perhatian`]
    .filter(Boolean)
    .join(" · ");
}

/** The chat plus every draft its cards may point to: stored on the server, or from the browser simulation. */
export type ChatView = Pick<Workspace, "chat"> & { drafts: Pick<PoDraft, "id" | "planId" | "status" | "supersededBy">[] };

export function threadMessages(ws: Pick<Workspace, "chat">, route: Route): ChatMessage[] {
  return ws.chat.filter((m) => m.route === route);
}

/** A thread needs the owner when its latest reply offers price options or asks to replace a plan, or a draft it proposed still waits. */
export function threadNeedsAction(ws: ChatView, route: Route): boolean {
  const msgs = threadMessages(ws, route);
  const last = msgs.at(-1);
  if (last?.role === "agent" && last.cards?.some((c) => (c.type === "pricing" && c.actionable) || c.type === "replace")) return true;
  return msgs.some((m) =>
    m.cards?.some((c) => c.type === "approval" && c.draftIds.some((id) => ["PENDING", "STALE"].includes(ws.drafts.find((d) => d.id === id)?.status ?? ""))),
  );
}

export function searchThreads(ws: ChatView, query: string, onlyAction: boolean, threads = THREADS): ThreadDef[] {
  const q = query.trim().toLowerCase();
  return threads.filter((t) => {
    if (onlyAction && !threadNeedsAction(ws, t.route)) return false;
    if (!q) return true;
    return [t.title, t.role, ...threadMessages(ws, t.route).map((m) => m.text)].some((x) => x.toLowerCase().includes(q));
  });
}

/** Drafts to show for an approval card: each draft, followed by the drafts of a revision it was
 *  superseded by when no chat message shows those (a revision made from the card itself). */
export function draftsForCard(ws: ChatView, ids: string[]): string[] {
  const shown = new Set(ws.chat.flatMap((m) => m.cards?.flatMap((c) => (c.type === "approval" ? c.draftIds : [])) ?? []));
  const out: string[] = [];
  const visit = (id: string) => {
    if (out.includes(id)) return;
    out.push(id);
    const d = ws.drafts.find((x) => x.id === id);
    if (d?.status !== "SUPERSEDED" || !d.supersededBy) return;
    for (const next of ws.drafts.filter((x) => x.planId === d.supersededBy && !shown.has(x.id))) visit(next.id);
  };
  ids.forEach(visit);
  return out;
}
