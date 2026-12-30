"use client";
// SATU PINTU DATA. Semua halaman membaca lewat useKedai() dan useAngka(), dan menulis lewat `pintu`.
// Setiap tulisan menunggu data terkait terbaca ulang, jadi `kedaiKini()` sesudahnya sudah berisi hasilnya.

import { useCallback, useState } from "react";
import { ApiFailure, api } from "@/lib/api";
import { errorText, followRun, type LiveRun } from "@/lib/ai-chat-view";
import type { BusinessType, OpenPlan, PriceQuestion, RevisionInput } from "@/lib/workspace-model";
import { sendChat, type ChatRequest } from "@/lib/chat-client";
import { closeWrite, createWriter, isRefusal, openWrite } from "@/lib/pending-writes";
import type { BaseUnit, CatalogOffer, InventoryItem, Policy, SupplierQuote } from "@/lib/umkm-engine";
import type { AgentKey, ChatMessage, Jadwal, PoDraft, Role, Sesi, Workspace } from "./kedai";
import { kini, mulai, pindah, segarkan, useKeadaan, type Kunci } from "./server";

export { useAngka, useKeadaan, useHidup, mulai } from "./server";

/** `status` mengikuti HTTP: 400 isian salah, 403 bukan haknya, 404 tidak ada, 409 datanya sudah berubah. 0 = server tidak menjawab. */
export type Hasil = { ok: boolean; status: number; message: string };
const OK: Hasil = { ok: true, status: 200, message: "" };

/** Data usaha yang sedang dibuka dan akun yang dipakai. null selama belum siap. */
export function useKedai(): { ws: Workspace; role: Role; sesi: Sesi; belum: Kunci[]; gagal: ReadonlyMap<Kunci, string> } | null {
  const k = useKeadaan();
  return k.tahap === "SIAP" ? { ws: k.ws, role: k.sesi.actor.role, sesi: k.sesi, belum: k.belum, gagal: k.gagal } : null;
}
/** Isi terbaru setelah sebuah aksi selesai, untuk langkah lanjutan di luar render. */
export function kedaiKini(): Workspace {
  const k = kini();
  if (k.tahap !== "SIAP") throw new Error("Data usaha belum siap.");
  return k.ws;
}

/** Satu kiriman pada satu waktu, dengan tanda sibuk dan pesan galat. `kirim` mengembalikan true bila berhasil. */
export function useKirim(gagal = "Belum tersimpan. Coba lagi.") {
  const [sibuk, setSibuk] = useState(false);
  const [galat, setGalat] = useState("");
  const kirim = useCallback(async (kerja: () => Promise<Hasil>): Promise<boolean> => {
    setSibuk(true); setGalat("");
    try {
      const r = await kerja();
      if (!r.ok) setGalat(r.message || gagal);
      return r.ok;
    } catch { setGalat("Terjadi kesalahan. Muat ulang halaman, lalu coba lagi."); return false; }
    finally { setSibuk(false); }
  }, [gagal]);
  return { sibuk, galat, setGalat, kirim };
}

const BELANJA: Kunci[] = ["draf", "rencana", "po", "pesanan", "promo", "kabar", "audit"];
/** Stok ikut menentukan porsi menu, tugas, dan apakah belanja masih sesuai data terbaru. */
const STOK: Kunci[] = ["stok", "menu", "mutasi", "tugas", ...BELANJA];

/** Kunci pengaman dari pending-writes: kiriman yang tidak sempat dijawab lalu diulang tidak tercatat dua kali. */
const tulis = createWriter();
const patch = (path: string, body: unknown) => api(path, { method: "PATCH", body });

async function jalan(kerja: () => Promise<unknown>, kunci: Kunci[], angka = false): Promise<Hasil> {
  try { await kerja(); }
  catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
    // Ditolak berarti yang di layar mungkin sudah lama; sebagian langkah juga bisa sudah tersimpan.
    if (e.status) await segarkan(kunci, angka);
    return { ok: false, status: e.status, message: e.code === "VERSION_CONFLICT" ? "Datanya sudah berubah sejak formulir ini dibuka. Tutup, buka lagi, lalu ulangi." : e.message };
  }
  await segarkan(kunci, angka);
  return OK;
}
const tidakAda = async (message: string): Promise<Hasil> => ({ ok: false, status: 404, message });
const drafKe = (id: string, aksi: string, isi: (d: PoDraft) => object, kunciTetap?: string): Promise<Hasil> => {
  const d = kedaiKini().drafts.find((x) => x.id === id);
  if (!d) return tidakAda("Belanja ini tidak ditemukan. Muat ulang halaman.");
  return jalan(() => api(`/api/drafts/${id}/${aksi}`, { body: { version: d.planVersion, ...isi(d) }, idempotencyKey: kunciTetap }), BELANJA);
};

/* ── Chat HQ ── */
export type PilihanHarga = { offerId: string; offerName: string; targetQty: number; priceIdr: number; budgetIdr: number | null; replaces?: OpenPlan | null; question?: PriceQuestion };
export type IsiChat = { teks: string } | { harga: PilihanHarga };
/** `ulang` = balasannya sudah ada di percakapan. `tanpaAi` = pesan yang sama masih bisa dijawab dengan aturan. */
export type HasilChat = { ok: true; pesan: ChatMessage[]; ulang: boolean } | { ok: false; status: number; message: string; tanpaAi: boolean };

const jawabanBaru = (pesan: ChatMessage[], sebelum: Set<string>): HasilChat => ({ ok: true, pesan, ulang: pesan.length > 0 && pesan.every((m) => sebelum.has(m.id)) });

/** null = server ternyata tidak punya model; pesan yang sama lalu dijawab aturan. */
async function tanyaAi(isi: ChatRequest, sebelum: Set<string>, onLangkah: (l: LiveRun) => void): Promise<HasilChat | null> {
  const id = await openWrite("/api/chat", isi);
  let hidup: LiveRun = { ended: [], now: [] };
  try {
    const { runId, status } = await sendChat({ ...isi, clientMessageId: id }, (e) => { hidup = followRun(hidup, e); onLangkah(hidup); });
    closeWrite(id);
    await segarkan(["chat", ...BELANJA]);
    if (status === "FAILED") return { ok: false, status: 502, message: "AI belum bisa menjawab pesan ini.", tanpaAi: true };
    return jawabanBaru(kedaiKini().chat.filter((m) => m.ai?.runId === runId), sebelum);
  } catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
    if (isRefusal(e) && e.code !== "RUN_IN_PROGRESS") closeWrite(id);
    if (e.code === "AI_UNAVAILABLE") { closeWrite(id); return null; }
    if (e.status) await segarkan(["chat"]);
    return { ok: false, status: e.status, message: errorText(e), tanpaAi: e.code === "RATE_LIMITED" };
  }
}

async function tanyaAturan(body: object, sebelum: Set<string>): Promise<HasilChat> {
  const id = await openWrite("/api/plans/chat", body);
  try {
    const { messages } = await api<{ messages: ChatMessage[] }>("/api/plans/chat", { body: { ...body, clientMessageId: id } });
    closeWrite(id);
    await segarkan(BELANJA); // kartu di balasan menunjuk ke draf ini
    return jawabanBaru(messages, sebelum);
  } catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
    if (isRefusal(e)) closeWrite(id);
    if (e.status) await segarkan(["chat", ...BELANJA]);
    return { ok: false, status: e.status, message: e.status ? e.message : errorText(e), tanpaAi: false };
  }
}

type SupplierIsi = Omit<SupplierQuote, "id" | "supplierId">;

export const pintu = {
  /* ── belanja dan promo ── */
  setujui: (id: string) => drafKe(id, "approve", () => ({}), `approve-${id}`),
  tolak: (id: string, reason: string) => drafKe(id, "reject", () => ({ reason })),
  ubahBelanja: (id: string, revision: RevisionInput) => drafKe(id, "revise", () => revision),
  hitungUlang: (id: string) => drafKe(id, "revise", () => ({})),
  buatRencana: (offerId: string, targetQty: number, priceIdr: number) => jalan(() => tulis("/api/plans", { offerId, targetQty, priceIdr }), BELANJA),
  /** `posRef` = angka kasir yang sedang tampil; kalau kasir menjual lagi, server minta angkanya dibaca ulang. */
  catatHasil: (planId: string, terjual: number, source: "POS" | "MANUAL", posRef: string | undefined) => jalan(() => tulis(`/api/plans/${planId}/evaluation`, { source, actualUnitsSold: terjual, posRef }), BELANJA),

  /* ── chat ── */
  /** `percakapan` = id percakapan AI yang dilanjutkan, null untuk yang baru. */
  async chat(agen: AgentKey, percakapan: string | null, isi: IsiChat, { pakaiAi = true, onLangkah = () => {} }: { pakaiAi?: boolean; onLangkah?: (l: LiveRun) => void } = {}): Promise<HasilChat> {
    let k = kini();
    // Tanpa riwayatnya belum diketahui apakah AI aktif, jadi pesan tidak diam-diam dijawab aturan.
    if (k.tahap === "SIAP" && k.belum.includes("chat")) { await segarkan(["chat"]); k = kini(); }
    if (k.tahap !== "SIAP") return { ok: false, status: 0, message: "Data usaha belum siap.", tanpaAi: false };
    if (k.belum.includes("chat")) return { ok: false, status: 503, message: "Percakapan belum terbaca, jadi pesanmu belum dikirim. Coba lagi.", tanpaAi: false };
    const sebelum = new Set(k.ws.chat.map((m) => m.id)), staf = k.sesi.actor.role === "STAFF";
    let ai: ChatRequest | null, aturan: object;
    if ("teks" in isi) {
      ai = { conversationId: percakapan, message: isi.teks, ...(staf ? {} : { target: agen === "HQ" ? { mode: "HQ" as const } : { mode: "PERSONAL" as const, agents: [agen] as [Exclude<AgentKey, "HQ">] } }) };
      aturan = { route: agen, message: isi.teks };
    } else {
      const { offerId, targetQty, priceIdr, budgetIdr, replaces, question: q } = isi.harga;
      ai = q ? { conversationId: q.conversationId, action: { type: "SELECT_PRICE", planId: q.planId, version: q.version, priceIdr } } : null;
      // Yang diganti hanya rencana yang tampil di kartu. Kalau sekarang yang terbuka rencana lain, server menolak.
      aturan = { action: { type: "SELECT_PRICE", offerId, targetQty, priceIdr, budgetIdr, replaces: replaces ? { planId: replaces.planId, version: replaces.version } : null } };
    }
    if (pakaiAi && k.ws.aiAktif && ai) {
      const r = await tanyaAi(ai, sebelum, onLangkah);
      if (r) return r;
      await segarkan(["chat"]);
    }
    if (staf) return { ok: false, status: 503, message: "Asisten sedang tidak aktif.", tanpaAi: false };
    return tanyaAturan(aturan, sebelum);
  },
  segarkanChat: () => segarkan(["chat"]),

  /* ── menu, bahan, supplier, batas ── */
  simpanMenu: (lama: { id: string; version?: number } | undefined, { name, priceIdr, isBundle, active, components }: Omit<CatalogOffer, "id">) => {
    const isi = { name, priceIdr: priceIdr ?? null, isBundle, active: active ?? true, components: components.map(({ itemId, qty, unit }) => ({ itemId, qty, ...(unit ? { unit } : {}) })) };
    return jalan(() => (lama ? patch("/api/catalog", { id: lama.id, version: lama.version, ...isi }) : tulis("/api/catalog", isi)), ["menu", ...BELANJA]);
  },
  tambahBahan: ({ baseUnit, ...isi }: Omit<InventoryItem, "id">) => jalan(() => tulis("/api/inventory-items", { ...isi, unit: baseUnit }), STOK, true),
  /** Dua langkah di server: rincian bahan, lalu hasil hitung stoknya. Yang tidak berubah tidak dicatat. */
  ubahBahan: (lama: { id: string; version?: number; stockVersion?: number; baseUnit: BaseUnit }, isi: Pick<InventoryItem, "name" | "unitCostIdr" | "isPerishable">, stok?: { jadi: number; alasan: string }) => jalan(async () => {
    await patch("/api/inventory-items", { id: lama.id, version: lama.version, ...isi });
    if (stok) await tulis("/api/inventory/adjustments", { items: [{ itemId: lama.id, counted: stok.jadi, unit: lama.baseUnit, version: lama.stockVersion }], reason: stok.alasan });
  }, STOK, true),
  simpanSupplier: (lama: { id: string; version?: number } | undefined, q: SupplierIsi) => {
    const isi = { supplierName: q.supplierName, packQty: q.packSize, packLabel: q.packLabel, packPriceIdr: q.pricePerPackIdr, moq: q.moqPacks, leadTimeDays: q.leadTimeDays, active: q.isActive };
    return jalan(() => (lama ? patch("/api/suppliers", { id: lama.id, version: lama.version, ...isi }) : tulis("/api/suppliers", { itemId: q.itemId, ...isi })), ["supplier", ...BELANJA], true);
  },
  simpanBatas: ({ marginThresholdPct, spendingLimitIdr, version }: Policy & { version?: number }) => jalan(() => patch("/api/policy", { version, marginMinPct: marginThresholdPct, spendingLimitIdr }), ["batas", ...BELANJA]),

  /* ── kasir dan stok ── */
  /** `harga` = yang tampil di kasir. Server memakai harganya sendiri dan menolak kalau keduanya sudah berbeda. */
  jual: (baris: { offerId: string; qty: number; harga: number }[], promo?: { planId: string }) => jalan(() => tulis("/api/pos/sales", {
    cart: baris.map(({ offerId, qty, harga }) => ({ offerId, qty, sellingPriceIdr: harga })), ...(promo ? { promoRef: promo.planId } : {}),
  }), ["jual", ...STOK], true),
  batalkanTransaksi: (t: { id: string; version: number }, reason: string) => jalan(() => tulis(`/api/pos/sales/${t.id}/void`, { reason, version: t.version }), ["jual", "laporan", ...STOK], true),
  /** `isi` dalam satuan dasar per bahan. */
  terimaBarang: ({ pesanan, isi, alasan }: { pesanan?: { id: string; poNumber: string }; isi: Record<string, number>; alasan: string }) => {
    const items = Object.entries(isi).filter(([, qty]) => qty !== 0).map(([itemId, qty]) => ({ itemId, qty, unit: kedaiKini().items.find((b) => b.id === itemId)?.baseUnit }));
    const catatan = alasan.trim();
    return jalan(() => tulis("/api/inventory/receipts", { items, ...(pesanan ? { poRef: pesanan.id } : {}), reason: pesanan ? `Barang ${pesanan.poNumber}${catatan ? `: ${catatan}` : ""}` : catatan }), STOK, true);
  },
  /** Menambah selisih hasil hitung ke stok sekarang, bukan menimpanya: penjualan sesudah dihitung tetap terhitung. */
  samakanStok: (t: { itemId: string; hitung: number; tercatat: number | null; alasan: string }) => {
    const b = kedaiKini().items.find((x) => x.id === t.itemId);
    if (!b) return tidakAda("Bahan ini sudah tidak ada.");
    const item = t.tercatat === null || b.stock === null ? { itemId: b.id, counted: t.hitung, unit: b.baseUnit, version: b.stockVersion } : { itemId: b.id, delta: Math.round((t.hitung - t.tercatat) * 1e4) / 1e4, unit: b.baseUnit };
    return jalan(() => tulis("/api/inventory/adjustments", { items: [item], reason: t.alasan }), STOK, true);
  },

  /* ── tugas, laporan, kabar ── */
  buatTugas: ({ judul, itemId }: { judul: string; itemId?: string }) => jalan(() => tulis("/api/tasks", { title: judul, ...(itemId ? { itemId } : {}) }), ["tugas", "audit"]),
  selesaikanTugas: (t: { id: string; version: number }, { catatan, hitung }: { catatan: string; hitung?: { jumlah: number; unit: BaseUnit } }) =>
    jalan(() => tulis(`/api/tasks/${t.id}/complete`, { version: t.version, note: catatan, ...(hitung ? { observedQty: hitung.jumlah, unit: hitung.unit } : {}) }), ["tugas", "kabar", "audit"]),
  undangStaf: (name: string, onHasil: (h: { id: string; token: string }) => void) => jalan(async () => onHasil(await api("/api/staff/invites", { body: { name } })), ["staf", "audit"]),
  batalUndangan: (id: string) => jalan(() => api(`/api/staff/invites/${id}`, { method: "DELETE", body: {} }), ["staf", "audit"]),
  cabutStaf: (id: string) => jalan(() => api(`/api/staff/${id}`, { method: "DELETE", body: {} }), ["staf", "audit"]),
  tambahEmail: (email: string) => jalan(() => api("/api/report-recipients", { body: { email } }), ["email"]),
  konfirmasiEmail: (id: string, code: string) => jalan(() => api(`/api/report-recipients/${id}/confirm`, { body: { code } }), ["email"]),
  kirimLaporan: (id: string) => jalan(() => api(`/api/report-recipients/${id}/send`, { body: {} }), ["email"]),
  hapusEmail: (id: string) => jalan(() => api(`/api/report-recipients/${id}`, { method: "DELETE", body: {} }), ["email"]),
  aturLaporan: (j: Pick<Jadwal, "id" | "version">, enabled: boolean) => jalan(() => patch(`/api/automations/${j.id}`, { version: j.version, enabled }), ["jadwal", "audit"]),
  /** Semua kabar sampai yang terbaru di layar dianggap terbaca. */
  bacaKabar: (sampai: number) => jalan(() => api("/api/inbox/seen", { body: { seenAt: new Date(sampai).toISOString() } }), ["kabar"]),
  segarkanHalaman: (kunci: Kunci[]) => segarkan(kunci),

  /* ── akun dan usaha ── */
  gantiAkun: (role: Role) => ganti("/api/demo/role", { role }),
  pindahUsaha: (presetKey: string) => ganti("/api/demo/preset", { presetKey }),
  buatUsaha: ({ name, businessType, marginThresholdPct, spendingLimitIdr }: { name: string; businessType: BusinessType; marginThresholdPct: number; spendingLimitIdr: number | null }) =>
    ganti("/api/demo/business", { name, businessType, marginMinPct: marginThresholdPct, spendingLimitIdr }),
  pulihkanDemo: () => ganti("/api/demo/reset", {}),
  mulaiDemo: () => ganti("/api/demo", {}),
  muatUlang: () => mulai(),
  keluar: (): Promise<Hasil> => api("/api/auth/logout", { body: {} }).then(() => OK, (e: unknown) => { if (e instanceof ApiFailure) return { ok: false, status: e.status, message: e.message }; throw e; }),
};

async function ganti(path: string, body: unknown): Promise<Hasil> {
  try { await pindah(path, body); return OK; }
  catch (e) { if (e instanceof ApiFailure) return { ok: false, status: e.status, message: e.message }; throw e; }
}
