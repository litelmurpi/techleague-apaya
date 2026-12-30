// Arah kerja: sampai mana sebuah promo berjalan, apa yang belum siap di usaha baru, dan apa yang sudah dikerjakan agen.
// Fungsi murni di atas Workspace; setiap angkanya dihitung dari catatan, tidak ada yang diperkirakan.
import { calculateOfferHpp, calculateStockAndPoDrafts } from "@/lib/umkm-engine";
import { effectivePolicy } from "@/lib/workspace-model";
import type { AgentKey, PoDraft, PromoPlan, PurchaseOrder, Workspace } from "./kedai";
import { bahan, terbuka } from "./belanja-model";

const HARI = 86_400_000;
/** Banyaknya baris yang diminta server.ts ke /api/pos/sales. */
const MAKS_JUAL = 200;
/** null = daftar transaksinya terpotong sebelum promo ini dibuat, jadi jumlahnya tidak bisa dipastikan. */
function terjualPromo(ws: Workspace, p: PromoPlan): number | null {
  if (ws.sales.length >= MAKS_JUAL && Math.min(...ws.sales.map((s) => s.at)) > p.createdAt) return null;
  return ws.sales.filter((s) => s.promoId === p.id && !s.batal).reduce((n, s) => n + s.baris.reduce((m, b) => m + b.qty, 0), 0);
}

/* ── jejak promo ── */
export type Langkah = { id: "harga" | "belanja" | "barang" | "jual" | "hasil"; judul: string; isi: string; keadaan: "beres" | "kini" | "nanti" | "henti" };
export type Lanjut = { jenis: "harga" } | { jenis: "tinjau"; draftId: string } | { jenis: "pesan"; po: PurchaseOrder; draf: PoDraft } | { jenis: "jual" } | { jenis: "hasil" } | { jenis: "lagi" } | null;

export function jejakPromo(ws: Workspace, p: PromoPlan): { langkah: Langkah[]; lanjut: Lanjut } {
  const draf = ws.drafts.filter((d) => p.draftIds.includes(d.id)), tunggu = draf.filter(terbuka), ditolak = draf.some((d) => d.status === "REJECTED");
  const po = ws.purchaseOrders.filter((x) => draf.some((d) => d.id === x.draftId)), jalan = po.filter((x) => x.datang !== "LENGKAP");
  const hasil = ws.evaluations.findLast((e) => e.planId === p.id), terjual = hasil?.actualUnitsSold ?? terjualPromo(ws, p);
  const harga = p.margin.passes, belanja = harga && !!p.stock && !tunggu.length && !ditolak, barang = belanja && !jalan.length, jual = !!hasil || (barang && terjual !== null && terjual >= p.targetQty);
  const isi: [Langkah["id"], string, boolean, string][] = [
    ["harga", "Harga", harga, harga ? "Aman" : "Pilih harga lain"],
    ["belanja", "Belanja", belanja, tunggu.length ? `${bahan(tunggu[0])} menunggu` : ditolak ? "Kamu tolak" : !harga ? "" : po.length ? "Disetujui" : "Bahan cukup"],
    ["barang", "Barang datang", barang, !belanja ? "" : jalan.length ? (jalan.some((x) => x.datang === "SEBAGIAN") ? "Baru sebagian" : "Ditunggu") : po.length ? "Lengkap" : "Tidak perlu"],
    ["jual", "Dijual", jual, terjual === null ? "Sedang dijual" : terjual || barang ? `${terjual} dari ${p.targetQty}` : ""],
    ["hasil", "Hasil", !!hasil, hasil ? "Tersimpan" : ""],
  ];
  // Promo yang hasilnya sudah dicatat dianggap selesai, walau ada barang yang belum ditandai datang.
  const kini = hasil ? -1 : isi.findIndex((x) => !x[2]);
  const langkah = isi.map(([id, judul, beres, teks], i): Langkah => ({ id, judul, isi: teks, keadaan: hasil || beres ? "beres" : i === kini ? (ditolak && id === "belanja" ? "henti" : "kini") : "nanti" }));
  const di = kini < 0 ? null : isi[kini][0];
  const lanjut: Lanjut = di === null ? { jenis: "lagi" } : di === "harga" ? { jenis: "harga" } : di === "belanja" ? (tunggu.length ? { jenis: "tinjau", draftId: tunggu[0].id } : { jenis: "lagi" })
    : di === "barang" ? { jenis: "pesan", po: jalan[0], draf: draf.find((d) => d.id === jalan[0].draftId)! } : { jenis: di };
  return { langkah, lanjut };
}

/* ── usaha baru ── */
export type Siap = { id: "bahan" | "menu" | "supplier" | "jual" | "tanya"; judul: string; isi: string; tombol: string; ke: "data" | "kasir" | "chat"; beres: boolean };
/** Urutannya mengikuti ketergantungan data: menu butuh bahan, belanja butuh supplier, promo butuh semuanya. */
export function kesiapan(ws: Workspace): Siap[] {
  const jadi = ws.offers.filter((o) => o.active !== false && o.priceIdr && calculateOfferHpp(o, ws.items).ok);
  return [
    { id: "bahan", judul: "Isi bahan", isi: "Harga beli dan stok sekarang", tombol: "Isi bahan", ke: "data", beres: ws.items.some((i) => i.unitCostIdr !== null && i.stock !== null) },
    { id: "menu", judul: "Susun menu", isi: "Resep dan harga jual", tombol: "Susun menu", ke: "data", beres: jadi.length > 0 },
    { id: "supplier", judul: "Tambah supplier", isi: "Supaya belanja bisa disiapkan", tombol: "Tambah supplier", ke: "data", beres: ws.quotes.some((q) => q.isActive) },
    { id: "jual", judul: "Catat penjualan pertama", isi: "Omzet dan stok mulai terhitung", tombol: "Buka kasir", ke: "kasir", beres: !!ws.sales?.length },
    { id: "tanya", judul: "Tanya HQ", isi: "Laba, stok, atau permintaan lain", tombol: "Tanya HQ", ke: "chat", beres: (ws.chat ?? []).some((m) => m.role === "user") },
  ];
}

/* ── kerja agen ── */
export type Kerja = { agen: AgentKey; isi: string[] };
export function kerjaAgen(ws: Workspace, now: number, hari = 7): { kerja: Kerja[]; hemat: number; hargaDitahan: number; ada: boolean } {
  const mulai = now - hari * HARI, dalam = (t: number | null | undefined) => typeof t === "number" && t >= mulai && t <= now;
  const n = (jumlah: number, teks: string) => (jumlah ? [`${jumlah} ${teks}`] : []);
  const jawab = (agen: AgentKey) => ws.chat.filter((m) => m.role === "agent" && m.route === agen && dalam(m.at)).length;
  const promo = ws.plans.filter((p) => dalam(p.createdAt)), draf = ws.drafts.filter((d) => dalam(d.createdAt) && d.items.length > 0);
  const kerja: Kerja[] = [
    { agen: "HQ", isi: [...n(promo.length, "promo direncanakan"), ...n(jawab("HQ"), "pesan dijawab")] },
    { agen: "FINANCE", isi: [...n(ws.laporan.filter((l) => dalam(l.at)).length, "laporan dibuat")] },
    { agen: "OPS", isi: [...n(draf.length, "belanja disiapkan"), ...n(ws.temuanStok.filter((t) => dalam(t.at)).length, "bahan menipis ditemukan"), ...n((ws.staffTasks ?? []).filter((t) => t.dari === "OPS" && dalam(t.dibuatAt)).length, "tugas untuk staf")] },
    { agen: "CREATIVE", isi: n(promo.filter((p) => p.posterId).length, "poster dan teks promo") },
  ];
  // Selisih dengan penawaran termurah berikutnya, hanya untuk belanja yang benar-benar disetujui.
  const hemat = ws.drafts.filter((d) => d.status === "EXECUTED" && dalam(d.decidedAt)).flatMap((d) => d.items).reduce((s, i) => s + (i.alternatives.length ? Math.max(0, Math.min(...i.alternatives.map((a) => a.totalIdr)) - i.totalIdr) : 0), 0);
  const hargaDitahan = ws.audit.filter((e) => e.action === "PLAN_MARGIN_FAILED" && dalam(e.at)).length;
  return { kerja, hemat, hargaDitahan, ada: kerja.some((k) => k.isi.length > 0) };
}

/* ── belanja melewati batas ── */
/** Porsi terbanyak yang belanjanya masih masuk batas, dengan supplier yang sama. null = tidak perlu atau tidak ada. */
export function porsiMuat(ws: Workspace, d: PoDraft): number | null {
  const plan = ws.plans.find((p) => p.id === d.planId), offer = plan && ws.offers.find((o) => o.id === plan.offerId);
  if (!plan || !offer || d.spendingLimitIdr === null || d.planTotalIdr <= d.spendingLimitIdr) return null;
  const supplierOverrides = Object.fromEntries(ws.drafts.filter((x) => x.planId === plan.id).flatMap((x) => x.items.map((i) => [i.itemId, i.quoteId])));
  const muat = (targetQty: number) => !calculateStockAndPoDrafts({ offer, items: ws.items, quotes: ws.quotes, targetQty, policy: effectivePolicy(ws, plan.budgetIdr), supplierOverrides }).overLimit;
  let bawah = 0, atas = plan.targetQty;
  while (atas - bawah > 1) { const t = Math.floor((atas + bawah) / 2); if (muat(t)) bawah = t; else atas = t; }
  return bawah || null;
}
