"use client";
// SATU PINTU DATA. Semua halaman membaca lewat useKedai() dan menulis lewat `pintu`; tidak ada halaman yang menyentuh store langsung.
// Sekarang isinya mesin lokal di browser. Untuk menyambung ke server, ganti ISI fungsi di berkas ini saja: bentuk masukan dan
// `Hasil` tetap, jadi halaman tidak berubah. Pasangan endpoint setiap fungsi ditulis di atasnya; penjelasannya di README.md.

import { useCallback, useState } from "react";
import { buatAlur } from "./alur";
import { tanyaAsisten } from "./asisten-staf";
import { pilihHargaHq, tanyaHq, type PilihanHarga } from "./chat-hq";
import type { CatalogOffer, InventoryItem, Policy, SupplierQuote } from "./mesin/umkm-engine";
import { addItem, addOffer, approveDraft, createAutomation, deleteAutomation, executePlan, recalculatePlan, recordEvaluation, rejectDraft, reviseDraft, toggleAutomationStatus, triggerAutomationNow, updateAutomation, updateItem, updateOffer, updatePolicy, upsertQuote, type ActionResult, type AgentKey, type AutomationInput, type ChatMessage, type CustomWorkspaceInput, type RevisionInput, type Role, type Workspace } from "./mesin/workspace-model";
import { actions, activeWorkspace, getState, useActiveWorkspace, type Akun } from "./mesin/workspace-store";
import { aturLaporan, buatTugas, koreksiStok, selesaikanTugas, terimaBarang, type JenisLaporan } from "./operasional";
import { batalkan, jual, terjualPromo, type Keranjang } from "./penjualan";
import { gantiNama, hapusPercakapan, sematkan } from "./percakapan";

/** `status` mengikuti HTTP: 400 isian salah, 403 bukan haknya, 404 tidak ada, 409 datanya sudah berubah, 422 melanggar aturan usaha. */
type Hasil = { ok: boolean; status: number; message: string };
type Ubah = (ws: Workspace, role: Role, now: number) => { ws: Workspace; result: ActionResult } | Workspace;

const OK: Hasil = { ok: true, status: 200, message: "" };
async function lokal(fn: Ubah): Promise<Hasil> { return actions.apply(fn) ?? OK; }

/** Data usaha yang sedang dibuka, akun yang dipakai, dan daftar usaha. null selama belum siap. */
export function useKedai(): { ws: Workspace; role: Role; usaha: Workspace[]; akun: Record<Role, Akun> } | null {
  const s = useActiveWorkspace();
  return s && { ws: s.ws, role: s.role, usaha: s.state.workspaces, akun: s.state.akun };
}
/** Isi terbaru setelah sebuah aksi selesai, untuk langkah lanjutan di luar render. */
export const kedaiKini = (): Workspace => activeWorkspace(getState());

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
    } catch { setGalat("Koneksi terputus. Periksa jaringan, lalu coba lagi."); return false; }
    finally { setSibuk(false); }
  }, [gagal]);
  return { sibuk, galat, setGalat, kirim };
}

export type { Akun };
export const MIN_PASSWORD = 8;
export type BalasanChat = { pesan: ChatMessage[]; percakapan: string; simpan: () => void };

export const pintu = {
  /* ── belanja dan promo ── */
  /** POST /api/drafts/{id}/approve {version}, Idempotency-Key approve-{id} */
  setujui: (id: string) => lokal((w, role, now) => approveDraft(w, id, { role, idempotencyKey: `approve-${id}`, now })),
  /** POST /api/drafts/{id}/reject {version, reason} */
  tolak: (id: string, reason: string) => lokal((w, role, now) => rejectDraft(w, id, { role, reason, now })),
  /** POST /api/drafts/{id}/revise {targetQty?, priceIdr?, supplierOverrides?} */
  ubahBelanja: (id: string, revision: RevisionInput) => lokal((w, role, now) => reviseDraft(w, id, { role, revision, now })),
  /** POST /api/drafts/{id}/revise {} */
  hitungUlang: (id: string) => lokal((w, role, now) => recalculatePlan(w, id, { role, now })),
  /** POST /api/plans {offerId, targetQty, priceIdr}; harga di bawah batas = 422 MARGIN_FAIL dengan harga terendahnya, rencana yang sama masih terbuka = 409 PLAN_EXISTS */
  buatRencana: (offerId: string, targetQty: number, priceIdr: number) => lokal((w, role, now) => {
    const h = executePlan(w, { offerId, targetQty, priceIdr }, { role, now });
    const p = h.ws.plans.at(-1), jadi = h.ws.plans.length > w.plans.length && !!p?.posterId;
    const rugi = !!p && !p.margin.passes && h.ws.plans.length > w.plans.length;
    return jadi ? { ws: h.ws, result: { ok: true, status: 201, message: "Rencana dibuat." } } : { ws: w, result: { ok: false, status: rugi ? 422 : 409, message: rugi ? `Untungnya di bawah batasmu. Harga paling rendah Rp${p.margin.minPriceIdr.toLocaleString("id-ID")}.` : h.text } };
  }),
  /** POST /api/plans/{id}/evaluation {source, actualUnitsSold, posRef}; posRef wajib ikut bila kasir sudah mencatat penjualan promo ini */
  catatHasil: (planId: string, terjual: number, sumber: "POS" | "MANUAL") => lokal((w, role, now) => {
    const kasir = terjualPromo(w, planId);
    if (role === "OWNER" && terjual < kasir) return { ws: w, result: { ok: false, status: 422, message: `Kasir sudah mencatat ${kasir} porsi, jadi totalnya tidak bisa lebih kecil.` } };
    const h = recordEvaluation(w, planId, terjual, { role, now });
    if (h.result.ok && h.ws.evaluations.length > w.evaluations.length) h.ws.evaluations.at(-1)!.source = sumber;
    return h;
  }),

  /* ── chat ── */
  /** POST /api/plans/chat {route, message | action, clientMessageId} khusus Pemilik; jawaban AI dan Asisten Staf lewat POST /api/chat. `simpan` memasukkan balasan ke layar. */
  async chat(route: AgentKey, percakapan: string, isi: string | PilihanHarga): Promise<BalasanChat | null> {
    // Uraian hitungan ikut disimpan bersama pesannya, jadi tetap benar walau stok atau harga berubah nanti.
    const hitung = (w: Workspace, role: Role, now: number) => {
      const h = typeof isi !== "string" ? pilihHargaHq(w, isi, { role, now }) : role === "STAFF" ? tanyaAsisten(w, isi, now) : tanyaHq(w, isi, route, { role, now });
      const m = h.chat.at(-1);
      if (h !== w) h.chat.slice(w.chat.length).forEach((x) => { x.percakapan = percakapan; });
      if (h !== w && role === "OWNER" && m?.role === "agent") m.alur = buatAlur(w, h);
      return h;
    };
    const s = getState(), awal = activeWorkspace(s), akhir = hitung(awal, s.role, Date.now());
    return akhir === awal ? null : { pesan: akhir.chat.slice(awal.chat.length), percakapan, simpan: () => { actions.apply(hitung); } };
  },
  /** Belum ada endpoint: perlu kolom sematan dan judul di percakapan. */
  sematkan: (agen: AgentKey, isOwner: boolean, id: string, ya: boolean) => lokal((w) => sematkan(w, agen, isOwner, id, ya)),
  /** Belum ada endpoint. */
  gantiNama: (agen: AgentKey, isOwner: boolean, id: string, judul: string) => lokal((w) => gantiNama(w, agen, isOwner, id, judul)),
  /** Belum ada endpoint. */
  hapusPercakapan: (agen: AgentKey, isOwner: boolean, id: string) => lokal((w) => hapusPercakapan(w, agen, isOwner, id)),

  /* ── menu, bahan, supplier, batas ── */
  /** POST /api/catalog, atau PATCH /api/catalog dengan {id, version} */
  simpanMenu: (id: string | undefined, data: Omit<CatalogOffer, "id">) => lokal((w, role, now) => (id ? updateOffer(w, id, data, { role, now }) : addOffer(w, data, { role, now }))),
  /** POST /api/inventory-items */
  tambahBahan: (data: Omit<InventoryItem, "id">) => lokal((w, role, now) => addItem(w, data, { role, now })),
  /** PATCH /api/inventory-items {id, version, ...}, lalu POST /api/inventory/adjustments {counted, unit, version, reason} bila stoknya ikut diubah */
  ubahBahan: (id: string, data: Pick<InventoryItem, "name" | "unitCostIdr" | "isPerishable">, stok?: { jadi: number; alasan: string }) => lokal((w, role, now) => {
    const h = updateItem(w, id, data, { role, now });
    return h.result.ok && stok ? koreksiStok(h.ws, { itemId: id, ...stok }, { role, now }) : h;
  }),
  /** POST /api/suppliers, atau PATCH /api/suppliers dengan {id, version} */
  simpanSupplier: (data: Omit<SupplierQuote, "id"> & { id?: string }) => lokal((w, role, now) => upsertQuote(w, data, { role, now })),
  /** PATCH /api/policy {version, marginMinPct, spendingLimitIdr} */
  simpanBatas: (data: Policy) => lokal((w, role, now) => updatePolicy(w, data, { role, now })),

  /* ── kasir dan stok ── */
  /** POST /api/pos/sales {cart, promoRef?}, Idempotency-Key per pesanan */
  jual: (isi: Keranjang, planId?: string) => lokal((w, role, now) => jual(w, isi, { role, now, planId })),
  /** POST /api/pos/sales/{id}/void {reason, version} */
  batalkanTransaksi: (id: string, alasan: string) => lokal((w, role, now) => batalkan(w, id, alasan, { role, now })),
  /** POST /api/inventory/receipts {items, poRef?, reason} */
  terimaBarang: (data: { poId?: string; isi: Record<string, number>; alasan: string }) => lokal((w, role, now) => terimaBarang(w, data, { role, now })),
  /** POST /api/inventory/adjustments {items: [{itemId, counted, unit, version}], reason}. Untuk hasil hitung staf, `version` harus versi saat dihitung, bukan saat diklik. */
  koreksiStok: (data: { itemId: string; jadi: number; alasan: string; tugasId?: string }) => lokal((w, role, now) => koreksiStok(w, data, { role, now })),

  /* ── tugas, laporan, kabar ── */
  /** POST /api/tasks {title, itemId?} */
  buatTugas: (data: { judul: string; itemId?: string }) => lokal((w, role, now) => buatTugas(w, data, { role, now })),
  /** POST /api/tasks/{id}/complete {version, note, observedQty?, unit?} */
  selesaikanTugas: (id: string, data: { catatan: string; hitung?: number }) => lokal((w, role, now) => selesaikanTugas(w, id, data, { role, now })),
  /** PATCH /api/automations/{id} {version, enabled} */
  aturLaporan: (jenis: JenisLaporan, nyala: boolean) => lokal((w, role, now) => aturLaporan(w, jenis, nyala, { role, now })),
  /** POST /api/inbox/seen {seenAt} */
  bacaKabar: () => lokal((w, _role, now) => ({ ...w, inboxSeenAt: now })),

  /* ── tugas otomatis buatan sendiri: belum ada endpoint, server baru punya jadwal laporan ── */
  simpanOtomatis: (id: string | undefined, data: AutomationInput) => lokal((w, role, now) => (id ? updateAutomation(w, id, data, { role, now }) : createAutomation(w, data, { role, now }))),
  nyalakanOtomatis: (id: string) => lokal((w, role, now) => toggleAutomationStatus(w, id, { role, now })),
  jalankanOtomatis: (id: string) => lokal((w, role, now) => triggerAutomationNow(w, id, { role, now })),
  hapusOtomatis: (id: string) => lokal((w, role, now) => deleteAutomation(w, id, { role, now })),

  /* ── akun dan usaha ── */
  /** Belum ada endpoint: usul PATCH /api/auth/profile {name, email, currentPassword?}. `password` wajib bila email berganti; server yang memeriksanya. */
  async simpanProfil({ nama, email }: Akun & { password?: string }): Promise<Hasil> { actions.setAkun({ nama, email }); return OK; },
  /** Belum ada endpoint: usul POST /api/auth/password {currentPassword, newPassword}. Password tidak disimpan di sini, jadi password lama belum bisa diperiksa. */
  async gantiPassword({ baru }: { lama: string; baru: string }): Promise<Hasil> { return baru.length >= MIN_PASSWORD ? OK : { ok: false, status: 400, message: `Password baru minimal ${MIN_PASSWORD} karakter.` }; },
  /** POST /api/auth/logout */
  async keluar(): Promise<Hasil> { return OK; },
  /** POST /api/demo/role {role} */
  async gantiAkun(role: Role): Promise<Hasil> { actions.setRole(role); return OK; },
  /** POST /api/demo/preset {presetKey} */
  async pindahUsaha(id: string): Promise<Hasil> { actions.setActive(id); return OK; },
  /** POST /api/demo/business {name, businessType, marginMinPct, spendingLimitIdr} */
  async buatUsaha(data: CustomWorkspaceInput): Promise<Hasil> {
    actions.createWorkspace(data); return OK;
  },
  /** Belum ada endpoint: usaha buatan sendiri di server hilang sendiri setelah 24 jam. */
  async hapusUsaha(id: string): Promise<Hasil> { return actions.removeWorkspace(id) ? OK : { ok: false, status: 403, message: "Usaha ini tidak bisa dihapus." }; },
  /** Belum ada endpoint untuk mengganti nama usaha. */
  namaUsaha: (name: string) => lokal((w) => ({ ...w, name })),
  /** POST /api/demo/reset */
  async pulihkanDemo(): Promise<Hasil> { actions.reset(); return OK; },
};
