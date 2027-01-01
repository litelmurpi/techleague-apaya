import { and, eq } from "drizzle-orm";
import { catalogOffers, inventoryItems, outlets, poDrafts } from "@/db/schema";
import type { Database } from "@/db/types";
import type { StockOutlook } from "@/lib/analytics-view";
import { STOCK_IS_NOW, STOCK_LABEL, TIME_NUMBER, UNKNOWN_PERIOD, readDataQuestion } from "@/lib/data-question";
import { formatQty, formatRupiah } from "@/lib/umkm-engine";
import { getSalesAnalytics } from "./analytics";
import { daysBetween, localDate } from "./local-time";
import type { ActorScope } from "./session";

// Questions about the shop's own figures, answered from committed sales and stock without a model. Read only.

const DAY = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "UTC" });
const day = (date: string) => DAY.format(Date.parse(date));

/** What the message asks for, or null when it is a promo request or anything else the rules of Chat HQ handle. */
export function dataTopics(message: string): { sales: boolean; menu: "best" | "profit" | null; stock: boolean; decisions: boolean } | null {
  const t = message.toLowerCase();
  // An amount, a price or an order to do something is work for the plan rules, never a figure to look up.
  if (/\brp\s*\d|\b\d+\s*(?:rb|ribu|jt|juta|k)\b|\bharga\b|\b(?:siapkan|siapin|buat|buatkan|bikin|rencanakan|jalankan|setujui|setujuin|abaikan|simpan|pesan|beli)\b|\bpromo|\bposter|\bterjual \d|\bevaluasi/.test(t)) return null;
  if (/\b\d+\b/.test(t.replace(TIME_NUMBER, " "))) return null;
  const menu = /\b(?:laris|terlaris|laku|favorit)\b/.test(t) ? "best" : /\bmenu\b.*\b(?:untung|cuan|laba)\b|\b(?:untung|cuan|laba)\b.*\bmenu\b/.test(t) ? "profit" : null;
  const sales = !menu && /\b(?:omzet|omset|laba|penjualan|pendapatan|transaksi)(?:nya)?\b/.test(t);
  const stock = /\b(?:stok|stock|bahan)\b/.test(t) && /\b(?:apa|mana|berapa|habis|menipis|kurang|sisa)\b/.test(t) && !/\bcukup\b/.test(t);
  const decisions = /\b(?:diputuskan|putuskan|persetujuan|disetujui)\b/.test(t) || /\bbelanja\b.*\b(?:menunggu|apa)\b/.test(t);
  return sales || menu || stock || decisions ? { sales, menu, stock, decisions } : null;
}

const left = (s: StockOutlook) =>
  s.status === "UNKNOWN" ? `${s.name} belum dihitung` : s.status === "OUT" ? `${s.name} habis` : `${s.name} sisa ${formatQty(s.available ?? 0, s.unit)}${s.daysLeft === null ? "" : `, cukup sekitar ${Math.floor(s.daysLeft)} hari`}`;

export async function answerDataQuestion(db: Database, actor: ActorScope, message: string, now: Date): Promise<string | null> {
  const ask = dataTopics(message);
  if (!ask || actor.role !== "OWNER") return null;
  const [{ timezone }] = await db.select({ timezone: outlets.timezone }).from(outlets).where(eq(outlets.id, actor.outletId));
  const offers = await db.select({ id: catalogOffers.id, name: catalogOffers.name, isActive: catalogOffers.isActive }).from(catalogOffers).where(eq(catalogOffers.outletId, actor.outletId));
  const items = await db.select({ id: inventoryItems.id, name: inventoryItems.name }).from(inventoryItems).where(eq(inventoryItems.outletId, actor.outletId));
  const today = localDate(now, timezone), named = readDataQuestion(message, today, offers, items);
  const { from, to, label } = named.period ?? { from: today, to: today, label: "" };
  const { actual, previous, products, stock } = await getSalesAnalytics(db, actor, { from, to }, now);
  const when = `${label} (${from === to ? day(from) : `${day(from)} sampai ${day(to)}`})`, parts: string[] = [];
  const days = daysBetween(from, to) + 1, figures = ask.sales || ask.menu !== null;
  const menus = named.menu.map((o) => ({ ...o, sold: products.find((p) => p.offerId === o.id) }));
  if (figures && !named.period) parts.push(UNKNOWN_PERIOD);
  else if (figures && !actual.transactions) parts.push(`${when} belum ada penjualan yang tercatat.`);
  else if (figures && menus.length) {
    const line = ({ name, isActive, sold }: (typeof menus)[number]) => (sold ? `${name} terjual ${sold.units} porsi, omzet ${formatRupiah(sold.revenueIdr)} dan laba kotor ${formatRupiah(sold.grossProfitIdr)}` : isActive ? `${name} belum terjual` : `${name} belum terjual, dan menu ini sedang nonaktif`);
    menus.sort((a, b) => (b.sold?.units ?? 0) - (a.sold?.units ?? 0));
    parts.push(menus.length === 1 ? `${when} ${line(menus[0])}.` : `${when}:\n${menus.map((m) => `- ${line(m)}`).join("\n")}`);
  } else if (ask.sales) {
    const change = previous?.grossProfitIdr ? Math.round(((actual.grossProfitIdr - previous.grossProfitIdr) / Math.abs(previous.grossProfitIdr)) * 100) : 0;
    parts.push(`${when} seluruh kedai: omzet ${formatRupiah(actual.revenueIdr)} dan laba kotor ${formatRupiah(actual.grossProfitIdr)}, dari ${actual.units} porsi dan ${actual.transactions} transaksi.${change ? ` Labanya ${change > 0 ? "naik" : "turun"} ${Math.abs(change)}% dari periode sebelumnya.` : ""}`);
  } else if (ask.menu) {
    const best = ask.menu === "best", top = [...products].sort((a, b) => (best ? b.units - a.units : b.grossProfitIdr - a.grossProfitIdr)).slice(0, 3);
    parts.push(`${when}, menu yang ${best ? "paling laris" : "paling banyak memberi laba"}:\n${top.map((p) => `- ${p.name}: ${best ? `${p.units} porsi` : formatRupiah(p.grossProfitIdr)}`).join("\n")}`);
  }
  if (figures && named.period && actual.transactions && actual.observedDays < days) parts.push(`Catatan penjualan baru ada untuk ${actual.observedDays} dari ${days} hari itu.`);
  const asked = stock.filter((s) => named.items.some((i) => i.id === s.itemId));
  // "Stok teh berapa" without such an ingredient gets the whole list, so it shows that it is not there.
  const amounts = asked.length ? asked : /\b(?:apa|mana|habis|menipis|kurang)\b/i.test(message) ? [] : stock;
  if (ask.stock && (figures || named.timed)) parts.push(figures ? STOCK_LABEL : STOCK_IS_NOW);
  if (ask.stock && amounts.length) parts.push(amounts.length === 1 ? `${left(amounts[0])}${amounts[0].status === "LOW" ? ". Ini sudah menipis" : ""}.` : `Stok bahan:\n${amounts.map((s) => `- ${left(s)}`).join("\n")}`);
  else if (ask.stock) {
    const low = stock.filter((s) => s.status === "OUT" || s.status === "LOW"), next = stock.filter((s) => s.status === "OK" && s.daysLeft !== null).sort((a, b) => a.daysLeft! - b.daysLeft!).slice(0, 2);
    parts.push([low.length ? `Perlu dicek: ${low.map(left).join("; ")}.` : "Belum ada bahan yang habis atau menipis.", next.length ? `Berikutnya yang paling cepat habis: ${next.map(left).join("; ")}.` : ""].filter(Boolean).join(" "));
  }
  if (ask.decisions) {
    const open = await db.select({ supplier: poDrafts.supplierName, total: poDrafts.totalIdr }).from(poDrafts).where(and(eq(poDrafts.outletId, actor.outletId), eq(poDrafts.status, "PENDING")));
    parts.push(open.length ? `${open.length} belanja menunggu keputusanmu:\n${open.map((d) => `- ${d.supplier}, ${formatRupiah(d.total)}`).join("\n")}` : "Tidak ada belanja yang menunggu keputusanmu.");
  }
  return parts.join("\n\n");
}
