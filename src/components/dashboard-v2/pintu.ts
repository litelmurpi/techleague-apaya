"use client";
// SATU PINTU DATA. Semua halaman membaca lewat useKedai() dan menulis lewat `pintu`; tidak ada halaman yang menyentuh store langsung.
// Sekarang isinya mesin lokal di browser. Untuk menyambung ke server, ganti ISI fungsi di berkas ini saja: bentuk masukan dan
// `Hasil` tetap, jadi halaman tidak berubah. Pasangan endpoint setiap fungsi ditulis di atasnya; penjelasannya di README.md.

import { useCallback, useState } from "react";
import { ALAMAT } from "./alamat";
import { buatAlur } from "./alur";
import { tanyaAsisten } from "./asisten-staf";
import { pilihHargaHq, tanyaHq, type PilihanHarga } from "./chat-hq";
import type { CatalogOffer, InventoryItem, Policy, SupplierQuote } from "./mesin/umkm-engine";
import { addItem, addOffer, approveDraft, createAutomation, deleteAutomation, executePlan, recalculatePlan, recordEvaluation, rejectDraft, reviseDraft, toggleAutomationStatus, triggerAutomationNow, updateAutomation, updateItem, updateOffer, updatePolicy, upsertQuote, type ActionResult, type AgentKey, type AutomationInput, type ChatMessage, type CustomWorkspaceInput, type RevisionInput, type Role, type Workspace } from "./mesin/workspace-model";
import { actions, activeWorkspace, akunKini, getState, usahaKu, useActiveWorkspace, type Akun, type Tautan } from "./mesin/workspace-store";
import { aturLaporan, buatTugas, koreksiStok, selesaikanTugas, terimaBarang, type JenisLaporan } from "./operasional";
import { siapkanBelanja } from "./prakiraan";
import { batalkan, jual, terjualPromo, type Keranjang } from "./penjualan";
import { gantiNama, hapusPercakapan, sematkan } from "./percakapan";

/** `status` mengikuti HTTP: 400 isian salah, 403 bukan haknya, 404 tidak ada, 409 datanya sudah berubah, 422 melanggar aturan usaha. */
type Hasil = { ok: boolean; status: number; message: string };
type Ubah = (ws: Workspace, role: Role, now: number) => { ws: Workspace; result: ActionResult } | Workspace;

const OK: Hasil = { ok: true, status: 200, message: "" };
async function lokal(fn: Ubah): Promise<Hasil> { return actions.apply(fn) ?? OK; }

export type Staf = { id: string; nama: string; email: string; aktif: boolean };
/** Data usaha yang sedang dibuka, akun yang dipakai, dan daftar usaha. null selama belum siap. */
export function useKedai(): { ws: Workspace; role: Role; usaha: Workspace[]; akun: Record<Role, Akun>; demo: boolean; staf: Staf[] } | null {
  const s = useActiveWorkspace();
  if (!s) return null;
  const aku = akunKini(s.state);
  return { ws: s.ws, role: s.role, usaha: usahaKu(s.state), akun: aku ? { ...s.state.akun, [aku.peran]: aku } : s.state.akun, demo: !aku,
    // Hanya Pemilik yang menerima daftar staf.
    staf: aku?.peran !== "OWNER" ? [] : [
      ...s.state.terdaftar.filter((a) => a.usahaId === s.ws.id).map(({ id, nama, email }) => ({ id, nama, email, aktif: true })),
      ...s.state.tautan.flatMap((t) => (t.jenis === "UNDANGAN" && t.usahaId === s.ws.id ? [{ id: t.id, nama: t.nama, email: t.email, aktif: false }] : [])),
    ],
  };
}
/** Isi terbaru setelah sebuah aksi selesai, untuk langkah lanjutan di luar render. */
export const kedaiKini = (): Workspace => activeWorkspace(getState());
export const peranKini = (): Role => getState().role;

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
/** `tanpaAi` = pesan yang sama masih bisa dijawab tanpa AI. */
export type GagalChat = { galat: string; tanpaAi: boolean };
/** Pesan untuk kode galat POST /api/chat. Jatah habis harus ditolak sebelum run dibuat, supaya percobaannya tidak ikut memotong jatah pesan. */
const GALAT_AI: Record<string, string> = {
  AI_BUDGET_EXCEEDED: "Jatah AI hari ini sudah habis. Bisa dipakai lagi besok.",
  RATE_LIMITED: "Pesanmu sudah banyak dalam satu jam ini. Coba lagi nanti.",
  AI_FAILED: "AI belum bisa menjawab pesan ini.",
};
/** Untuk melihat layar gagal saat `next dev`: buka /chat?ai=AI_BUDGET_EXCEEDED, RATE_LIMITED, atau AI_FAILED. */
const cobaGagal = () => (process.env.NODE_ENV === "development" ? GALAT_AI[new URLSearchParams(location.search).get("ai") ?? ""] : undefined);

/** Password tidak pernah disimpan; yang dibandingkan hanya sidiknya. Di server memakai scrypt (src/server/auth.ts). */
async function sidikJari(password: string, garam: string): Promise<string> {
  const kunci = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bit = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(garam), iterations: 210_000 }, kunci, 256);
  return [...new Uint8Array(bit)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const samaEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const tolakAkun = (status: number, message: string): Hasil => ({ ok: false, status, message });
const terpakai = (email: string, kecuali?: string) => { const s = getState(); return s.terdaftar.some((a) => a.id !== kecuali && samaEmail(a.email, email)) || Object.values(s.akun).some((a) => samaEmail(a.email, email)); };

const JAM = 3_600_000;
/** Sama dengan server: 15 kali salah per jam. Yang berhasil tidak dihitung. */
const BATAS_SALAH = 15;
let salahMasuk: number[] = [];
const tokenBaru = () => `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll("-", "");
const cariTautan = (token: string) => (token ? getState().tautan.find((t) => t.token === token && t.sampai > Date.now()) : undefined);
/** Pemilik dengan akun sendiri; selain itu tidak boleh mengatur staf. */
const pemilikKini = () => { const a = akunKini(getState()); return a?.peran === "OWNER" ? a : undefined; };
const BUKAN_PEMILIK = () => tolakAkun(403, "Hanya Pemilik yang bisa mengatur staf.");
const undanganKu = (id: string) => getState().tautan.find((t): t is Extract<Tautan, { jenis: "UNDANGAN" }> => t.id === id && t.jenis === "UNDANGAN" && t.usahaId === kedaiKini().id);

export const pintu = {
  /* ── belanja dan promo ── */
  /** POST /api/drafts/{id}/approve {version}, Idempotency-Key approve-{id} */
  setujui: (id: string) => lokal((w, role, now) => approveDraft(w, id, { role, idempotencyKey: `approve-${id}`, now })),
  /** POST /api/drafts/{id}/reject {version, reason} */
  tolak: (id: string, reason: string) => lokal((w, role, now) => rejectDraft(w, id, { role, reason, now })),
  /** POST /api/drafts/{id}/revise {targetQty?, priceIdr?, supplierOverrides?} */
  ubahBelanja: (id: string, revision: RevisionInput) => lokal((w, role, now) => reviseDraft(w, id, { role, revision, now })),
  /** POST /api/drafts/{id}/revise {} */
  hitungUlang: (id: string) => lokal((w, role, now) => (w.plans.find((p) => p.draftIds.includes(id))?.prakiraan ? siapkanBelanja(w, { role, now }) : recalculatePlan(w, id, { role, now }))),
  /** Belum ada endpoint: usul POST /api/forecast/purchase {}. Server menghitung sendiri kekurangannya, lalu membuat draf biasa. */
  siapkanBelanja: () => lokal((w, role, now) => siapkanBelanja(w, { role, now })),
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
  async chat(route: AgentKey, percakapan: string, isi: string | PilihanHarga, pakaiAi = true): Promise<BalasanChat | GagalChat | null> {
    const galat = pakaiAi ? cobaGagal() : undefined;
    if (galat) return { galat, tanpaAi: getState().role === "OWNER" };
    // Uraian hitungan ikut disimpan bersama pesannya, jadi tetap benar walau stok atau harga berubah nanti.
    const hitung = (w: Workspace, role: Role, now: number) => {
      const h = typeof isi !== "string" ? pilihHargaHq(w, isi, { role, now }) : role === "STAFF" ? tanyaAsisten(w, isi, now) : tanyaHq(w, isi, route, { role, now });
      const m = h.chat.at(-1);
      if (h !== w) h.chat.slice(w.chat.length).forEach((x) => { x.percakapan = percakapan; });
      if (h !== w && role === "OWNER" && m?.role === "agent") m.alur ??= buatAlur(w, h);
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
  /** POST /api/auth/login {email, password}; salah satunya keliru = 401 tanpa menyebut yang mana. Terlalu sering salah = 429 (PR 39). */
  async masuk({ email, password }: { email: string; password: string }): Promise<Hasil> {
    salahMasuk = salahMasuk.filter((t) => t > Date.now() - JAM);
    if (salahMasuk.length >= BATAS_SALAH) return tolakAkun(429, "Terlalu banyak percobaan masuk. Coba lagi nanti.");
    const a = getState().terdaftar.find((x) => samaEmail(x.email, email));
    if ((await sidikJari(password, a?.garam ?? "-")) !== a?.sidik) return salahMasuk.push(Date.now()), tolakAkun(401, "Email atau password salah.");
    actions.masukAkun(a.id); return OK;
  },
  /** POST /api/demo {presetKey}, lalu POST /api/demo/role {role} */
  async masukDemo(role: Role): Promise<Hasil> { actions.masukDemo(role); return OK; },
  /** Belum ada endpoint: usul POST /api/auth/register {name, email, password, businessName}. Membuat akun, usaha, dan outletnya sekaligus, lalu langsung masuk. */
  async daftar({ nama, email, password, usaha }: { nama: string; email: string; password: string; usaha: string }): Promise<Hasil> {
    if (password.length < MIN_PASSWORD) return tolakAkun(400, `Password minimal ${MIN_PASSWORD} karakter.`);
    if (terpakai(email)) return tolakAkun(409, "Email ini sudah dipakai akun lain.");
    const id = crypto.randomUUID();
    actions.daftar({ id, peran: "OWNER", nama, email: email.toLowerCase(), garam: id, sidik: await sidikJari(password, id) }, { name: usaha, businessType: "FNB", marginThresholdPct: 35, spendingLimitIdr: null });
    return OK;
  },
  /** Belum ada endpoint: usul POST /api/auth/forgot {email}. Jawabannya selalu sama, supaya orang lain tidak bisa menebak email yang terdaftar. */
  async lupaPassword(email: string): Promise<Hasil> {
    const a = getState().terdaftar.find((x) => samaEmail(x.email, email));
    if (a) {
      const token = tokenBaru();
      actions.simpanTautan({ id: `reset-${a.id}`, jenis: "RESET", akunId: a.id, token, sampai: Date.now() + JAM });
      // Pengganti email selama belum ada pengirimnya; hanya di komputer pengembang.
      if (process.env.NODE_ENV === "development") console.info(`Tautan password baru: ${ALAMAT.sandi}#${token}`);
    }
    return OK;
  },
  /** Belum ada endpoint: usul POST /api/auth/link {token}. Token yang salah, hangus, dan sudah dipakai dijawab sama. */
  async periksaTautan(token: string): Promise<{ jenis: Tautan["jenis"]; email: string; usaha: string } | null> {
    const t = cariTautan(token), s = getState();
    if (!t) return null;
    if (t.jenis === "UNDANGAN") return { jenis: t.jenis, email: t.email, usaha: s.workspaces.find((w) => w.id === t.usahaId)?.name ?? "" };
    return { jenis: t.jenis, email: s.terdaftar.find((a) => a.id === t.akunId)?.email ?? "", usaha: "" };
  },
  /** Belum ada endpoint: usul POST /api/auth/reset {token, newPassword} dan POST /api/auth/invite/accept {token, password}. Undangan langsung masuk; password baru tidak. */
  async pakaiTautan(token: string, password: string): Promise<Hasil> {
    if (password.length < MIN_PASSWORD) return tolakAkun(400, `Password minimal ${MIN_PASSWORD} karakter.`);
    const garam = crypto.randomUUID(), sidik = await sidikJari(password, garam), t = cariTautan(token);
    if (!t) return tolakAkun(410, "Tautan ini sudah tidak berlaku.");
    if (t.jenis === "RESET") { actions.ubahSidik(t.akunId, garam, sidik); actions.cabut(t.id); return OK; }
    if (terpakai(t.email)) return tolakAkun(409, "Email ini sudah dipakai akun lain.");
    actions.terimaUndangan({ id: garam, peran: "STAFF", usahaId: t.usahaId, nama: t.nama, email: t.email, garam, sidik }, t.id);
    actions.masukAkun(garam); return OK;
  },

  /* ── staf ── */
  /** Belum ada endpoint: usul POST /api/staff/invites {name, email}. Undangan berlaku 7 hari dan hanya untuk usaha yang sedang dibuka. */
  async undangStaf({ nama, email }: Akun): Promise<Hasil> {
    if (!pemilikKini()) return BUKAN_PEMILIK();
    if (terpakai(email)) return tolakAkun(409, "Email ini sudah dipakai akun lain.");
    const usahaId = kedaiKini().id;
    if (getState().tautan.some((t) => t.jenis === "UNDANGAN" && t.usahaId === usahaId && samaEmail(t.email, email))) return tolakAkun(409, "Email ini sudah diundang.");
    actions.simpanTautan({ id: crypto.randomUUID(), jenis: "UNDANGAN", nama, email: email.toLowerCase(), usahaId, token: tokenBaru(), sampai: Date.now() + 7 * 24 * JAM });
    return OK;
  },
  /** Belum ada endpoint: usul POST /api/staff/invites/{id}/link. Selalu membuat token baru, jadi tautan lama hangus. */
  async tautanUndangan(id: string): Promise<Hasil & { token?: string }> {
    const t = pemilikKini() && undanganKu(id);
    if (!t) return tolakAkun(404, "Undangan ini sudah tidak ada.");
    const token = tokenBaru();
    actions.simpanTautan({ ...t, token, sampai: Date.now() + 7 * 24 * JAM }); return { ...OK, token };
  },
  /** Belum ada endpoint: usul DELETE /api/staff/invites/{id} dan DELETE /api/staff/{id}. Sesi stafnya harus ikut diputus saat itu juga. */
  async cabutStaf(id: string): Promise<Hasil> {
    if (!pemilikKini()) return BUKAN_PEMILIK();
    if (!undanganKu(id) && !getState().terdaftar.some((a) => a.id === id && a.usahaId === kedaiKini().id)) return tolakAkun(404, "Staf ini sudah tidak ada.");
    actions.cabut(id); return OK;
  },
  /** PATCH /api/auth/profile {name?, email?, currentPassword?} (PR 36). Hanya yang berubah yang dikirim, supaya isian lain tidak tertimpa. Ganti email wajib memakai password sekarang. */
  async simpanProfil({ nama, email, password }: Partial<Akun> & { password?: string }): Promise<Hasil> {
    const a = akunKini(getState());
    if (!a) return tolakAkun(403, "Akun demo tidak punya profil.");
    if (email && !samaEmail(email, a.email)) {
      if ((await sidikJari(password ?? "", a.garam)) !== a.sidik) return tolakAkun(422, "Password sekarang salah.");
      if (terpakai(email, a.id)) return tolakAkun(409, "Email ini sudah dipakai akun lain.");
    }
    actions.setAkun({ nama: nama ?? a.nama, email: (email ?? a.email).toLowerCase() }); return OK;
  },
  /** POST /api/auth/password {currentPassword, newPassword} (PR 36) */
  async gantiPassword({ lama, baru }: { lama: string; baru: string }): Promise<Hasil> {
    const a = akunKini(getState());
    if (!a) return tolakAkun(403, "Akun demo tidak punya password.");
    if (baru.length < MIN_PASSWORD) return tolakAkun(400, `Password baru minimal ${MIN_PASSWORD} karakter.`);
    if ((await sidikJari(lama, a.garam)) !== a.sidik) return tolakAkun(422, "Password sekarang salah.");
    const garam = crypto.randomUUID();
    actions.ubahSidik(a.id, garam, await sidikJari(baru, garam)); return OK;
  },
  /** POST /api/auth/logout. Akun demo tidak punya password, jadi isinya tidak bisa dibuka lagi. */
  async keluar(): Promise<Hasil> { if (!akunKini(getState())) actions.reset(); actions.masukDemo("OWNER"); return OK; },
  /** POST /api/demo/role {role} */
  async gantiAkun(role: Role): Promise<Hasil> { if (akunKini(getState())) return tolakAkun(403, "Hanya akun demo yang bisa berganti peran."); actions.setRole(role); return OK; },
  /** POST /api/demo/preset {presetKey} */
  async pindahUsaha(id: string): Promise<Hasil> { actions.setActive(id); return OK; },
  /** POST /api/demo/business {name, businessType, marginMinPct, spendingLimitIdr} */
  async buatUsaha(data: CustomWorkspaceInput): Promise<Hasil> {
    if (akunKini(getState())?.peran === "STAFF") return tolakAkun(403, "Hanya Pemilik yang bisa membuat usaha.");
    actions.createWorkspace(data); return OK;
  },
  /** Belum ada endpoint: usaha buatan sendiri di server hilang sendiri setelah 24 jam. */
  async hapusUsaha(id: string): Promise<Hasil> { return actions.removeWorkspace(id) ? OK : { ok: false, status: 403, message: "Usaha ini tidak bisa dihapus." }; },
  /** PATCH /api/business {name} (PR 36). Usaha bawaan demo menyimpan namanya sendiri. */
  namaUsaha: (name: string) => lokal((w, role) => (role !== "OWNER" || w.presetKey !== "custom" ? { ws: w, result: { ok: false, status: 403, message: "Nama usaha ini tidak bisa diganti." } } : { ...w, name })),
  /** POST /api/demo/reset */
  async pulihkanDemo(): Promise<Hasil> { actions.reset(); return OK; },
};
