import { and, eq } from "drizzle-orm";
import { outlets, poDrafts } from "@/db/schema";
import type { Database } from "@/db/types";
import type { StockOutlook } from "@/lib/analytics-view";
import { formatQty, formatRupiah } from "@/lib/umkm-engine";
import { getSalesAnalytics } from "./analytics";
import { addDays, localDate } from "./local-time";
import type { ActorScope } from "./session";

// Questions about the shop's own figures, answered from committed sales and stock without a model. Read only.

const DAY = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "UTC" });
const day = (date: string) => DAY.format(Date.parse(date));

/** What the message asks for, or null when it is a promo request or anything else the rules of Chat HQ handle. */
export function dataTopics(message: string): { sales: boolean; menu: "best" | "profit" | null; stock: boolean; decisions: boolean } | null {
  const t = message.toLowerCase();
  // An amount, a price or an order to do something is work for the plan rules, never a figure to look up.
  if (/\brp\s*\d|\b\d+\s*(?:rb|ribu|jt|juta|k)\b|\bharga\b|\b(?:siapkan|siapin|buat|buatkan|bikin|rencanakan|jalankan|setujui|setujuin|abaikan|simpan|pesan|beli)\b|\bpromo|\bposter|\bterjual \d|\bevaluasi/.test(t)) return null;
  if (/\b\d+\b(?!\s*hari\b)/.test(t)) return null;
  const menu = /\b(?:laris|terlaris|laku|favorit)\b/.test(t) ? "best" : /\bmenu\b.*\b(?:untung|cuan|laba)\b|\b(?:untung|cuan|laba)\b.*\bmenu\b/.test(t) ? "profit" : null;
  const sales = !menu && /\b(?:omzet|omset|laba|penjualan|pendapatan|transaksi)(?:nya)?\b/.test(t);
  const stock = /\b(?:stok|stock|bahan)\b/.test(t) && /\b(?:apa|mana|habis|menipis|kurang|sisa)\b/.test(t) && !/\bcukup\b/.test(t);
  const decisions = /\b(?:diputuskan|putuskan|persetujuan|disetujui)\b/.test(t) || /\bbelanja\b.*\b(?:menunggu|apa)\b/.test(t);
  return sales || menu || stock || decisions ? { sales, menu, stock, decisions } : null;
}

function periodOf(message: string, today: string): { from: string; to: string; label: string } {
  const t = message.toLowerCase(), monthStart = `${today.slice(0, 7)}-01`;
  if (/\bhari ini\b/.test(t)) return { from: today, to: today, label: "Hari ini" };
  if (/\bkemarin\b/.test(t) && !/\bbulan kemarin\b/.test(t)) return { from: addDays(today, -1), to: addDays(today, -1), label: "Kemarin" };
  if (/\bbulan (?:lalu|kemarin)\b/.test(t)) { const to = addDays(monthStart, -1); return { from: `${to.slice(0, 7)}-01`, to, label: "Bulan lalu" }; }
  if (/\bbulan\b/.test(t)) return { from: monthStart, to: today, label: "Bulan ini" };
  const days = Math.min(Math.max(Number(/\b(\d+)\s*hari\b/.exec(t)?.[1] ?? 7), 1), 30);
  return { from: addDays(today, 1 - days), to: today, label: `${days} hari terakhir` };
}

const left = (s: StockOutlook) =>
  s.status === "OUT" ? `${s.name} habis` : `${s.name} sisa ${formatQty(s.available ?? 0, s.unit)}${s.daysLeft === null ? "" : `, cukup sekitar ${Math.floor(s.daysLeft)} hari`}`;

export async function answerDataQuestion(db: Database, actor: ActorScope, message: string, now: Date): Promise<string | null> {
  const ask = dataTopics(message);
  if (!ask || actor.role !== "OWNER") return null;
  const [{ timezone }] = await db.select({ timezone: outlets.timezone }).from(outlets).where(eq(outlets.id, actor.outletId));
  const { from, to, label } = periodOf(message, localDate(now, timezone));
  const { actual, previous, products, stock } = await getSalesAnalytics(db, actor, { from, to }, now);
  const when = `${label} (${from === to ? day(from) : `${day(from)} sampai ${day(to)}`})`, parts: string[] = [];
  if ((ask.sales || ask.menu) && !actual.transactions) parts.push(`${when} belum ada penjualan yang tercatat.`);
  else if (ask.sales) {
    const change = previous?.grossProfitIdr ? Math.round(((actual.grossProfitIdr - previous.grossProfitIdr) / Math.abs(previous.grossProfitIdr)) * 100) : 0;
    parts.push(`${when} omzet ${formatRupiah(actual.revenueIdr)} dan laba kotor ${formatRupiah(actual.grossProfitIdr)}, dari ${actual.units} porsi dan ${actual.transactions} transaksi.${change ? ` Labanya ${change > 0 ? "naik" : "turun"} ${Math.abs(change)}% dari periode sebelumnya.` : ""}`);
  } else if (ask.menu) {
    const best = ask.menu === "best", top = [...products].sort((a, b) => (best ? b.units - a.units : b.grossProfitIdr - a.grossProfitIdr)).slice(0, 3);
    parts.push(`${when}, menu yang ${best ? "paling laris" : "paling banyak memberi laba"}:\n${top.map((p) => `- ${p.name}: ${best ? `${p.units} porsi` : formatRupiah(p.grossProfitIdr)}`).join("\n")}`);
  }
  if (ask.stock) {
    const low = stock.filter((s) => s.status === "OUT" || s.status === "LOW"), next = stock.filter((s) => s.status === "OK" && s.daysLeft !== null).sort((a, b) => a.daysLeft! - b.daysLeft!).slice(0, 2);
    parts.push([low.length ? `Perlu dicek: ${low.map(left).join("; ")}.` : "Belum ada bahan yang habis atau menipis.", next.length ? `Berikutnya yang paling cepat habis: ${next.map(left).join("; ")}.` : ""].filter(Boolean).join(" "));
  }
  if (ask.decisions) {
    const open = await db.select({ supplier: poDrafts.supplierName, total: poDrafts.totalIdr }).from(poDrafts).where(and(eq(poDrafts.outletId, actor.outletId), eq(poDrafts.status, "PENDING")));
    parts.push(open.length ? `${open.length} belanja menunggu keputusanmu:\n${open.map((d) => `- ${d.supplier}, ${formatRupiah(d.total)}`).join("\n")}` : "Tidak ada belanja yang menunggu keputusanmu.");
  }
  return parts.join("\n\n");
}
