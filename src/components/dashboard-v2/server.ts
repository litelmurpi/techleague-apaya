"use client";
// Penyimpan data dashboard: membaca API, menyimpan jawaban terakhir, dan menyusunnya jadi satu Workspace untuk semua halaman.
// Halaman tidak memakai berkas ini langsung; pintunya pintu.ts.

import { useEffect, useSyncExternalStore } from "react";
import { ApiFailure, api } from "@/lib/api";
import type { SalesAnalytics } from "@/lib/analytics-view";
import { scopePendingWrites } from "@/lib/pending-writes";
import type { Role } from "@/lib/workspace-model";
import { keRingkas, susun, type Mentah, type Ringkas, type Sesi, type Workspace } from "./kedai";
import { rentang, tgl, type Periode } from "./penjualan";

export type Kunci = keyof Mentah;
/** `belum` = belum pernah terbaca, jadi isinya di `ws` kosong dan tidak boleh dianggap "tidak ada". `gagal` = bacaan terakhirnya gagal, dengan pesannya; isi lama tetap dipakai. */
export type Keadaan = { tahap: "MEMUAT" } | { tahap: "KELUAR" } | { tahap: "GALAT"; pesan: string } | { tahap: "SIAP"; sesi: Sesi; ws: Workspace; belum: Kunci[]; gagal: ReadonlyMap<Kunci, string> };

const SEMUA_PERAN: Partial<Record<Kunci, string>> = {
  stok: "/api/inventory", promo: "/api/pos/promos", jual: "/api/pos/sales?limit=200", mutasi: "/api/inventory/movements?limit=200", pesanan: "/api/inventory/receipts", tugas: "/api/tasks", chat: "/api/plans/chat",
};
const ALAMAT: Record<Role, Partial<Record<Kunci, string>>> = {
  STAFF: { ...SEMUA_PERAN, menu: "/api/catalog" },
  OWNER: {
    ...SEMUA_PERAN, menu: "/api/catalog?include=inactive", supplier: "/api/suppliers", batas: "/api/policy", draf: "/api/drafts", rencana: "/api/plans", po: "/api/purchase-orders",
    kabar: "/api/inbox", laporan: "/api/reports", jadwal: "/api/automations", email: "/api/report-recipients", staf: "/api/staff", audit: "/api/audit?limit=200",
  },
};
/** Yang bisa berubah tanpa pengunjung ini berbuat apa-apa: kasir lain, tugas selesai, laporan terbit. Percakapan tidak ikut, supaya balasan yang sedang ditampilkan tidak terpotong. */
const BERGERAK: Kunci[] = ["stok", "menu", "promo", "jual", "pesanan", "tugas", "draf", "rencana", "kabar"];
const JEDA_MS = 30_000;

let keadaan: Keadaan = { tahap: "MEMUAT" };
let sesi: Sesi | null = null;
let mentah: Partial<Mentah> = {};
/** Naik setiap ganti sesi, akun, usaha, atau reset: jawaban dari sebelumnya tidak boleh ikut tampil. */
let babak = 0;
let nomor = 0;
const terakhir = new Map<Kunci, number>();
let gagal = new Map<Kunci, string>();
const pendengar = new Set<() => void>();

function pasang(k: Keadaan) { keadaan = k; pendengar.forEach((f) => f()); }
const langgan = (f: () => void) => { pendengar.add(f); return () => { pendengar.delete(f); }; };
const AWAL: Keadaan = { tahap: "MEMUAT" };
export const useKeadaan = () => useSyncExternalStore(langgan, () => keadaan, () => AWAL);
export const kini = () => keadaan;

const pesanDari = (e: unknown) => (e instanceof Error ? e.message : "Terjadi kesalahan.");
const keluar = (e: unknown) => e instanceof ApiFailure && e.status === 401;

function kosongkan() { babak++; mentah = {}; gagal = new Map(); terakhir.clear(); angka.clear(); }

/** Membaca ulang sumber yang disebut. Bacaan yang lebih lama tidak menimpa yang lebih baru, dan yang gagal membiarkan isi lama. */
async function baca(kunci: Kunci[]): Promise<void> {
  if (!sesi) return;
  const saat = babak, ini = ++nomor, alamat = ALAMAT[sesi.actor.role];
  const minta = kunci.filter((k) => alamat[k]);
  minta.forEach((k) => terakhir.set(k, ini));
  const hasil = await Promise.allSettled(minta.map((k) => api<unknown>(alamat[k]!)));
  if (saat !== babak || !sesi) return;
  const galat = hasil.flatMap((h) => (h.status === "rejected" ? [h.reason as unknown] : []));
  if (galat.some(keluar)) { sesi = null; kosongkan(); return pasang({ tahap: "KELUAR" }); }
  if (galat.some((e) => e instanceof ApiFailure && e.status === 403)) {
    const lagi = await api<Sesi>("/api/session").catch(() => null);
    if (saat !== babak || !sesi) return;
    if (lagi && lagi.actor.role !== sesi.actor.role) return pakai(lagi); // akunnya diganti dari tab lain
  }
  const baru: Partial<Mentah> = { ...mentah };
  gagal = new Map(gagal);
  hasil.forEach((h, i) => {
    const k = minta[i];
    if (terakhir.get(k) !== ini) return;
    if (h.status === "fulfilled") { Object.assign(baru, { [k]: h.value }); gagal.delete(k); } else gagal.set(k, pesanDari(h.reason));
  });
  mentah = baru;
  tampilkan(sesi);
}

/** Satu sumber yang gagal tidak menutup dashboard: halaman yang membutuhkannya yang memberi tahu. Layar galat penuh hanya kalau tidak ada yang terbaca. */
function tampilkan(s: Sesi) {
  const semua = Object.keys(ALAMAT[s.actor.role]) as Kunci[], belum = semua.filter((k) => !(k in mentah));
  if (belum.some((k) => k !== "chat" && !gagal.has(k))) return; // bacaan pertama masih jalan; percakapan tidak ditunggu
  if (belum.length === semua.length) return gagal.has("chat") ? pasang({ tahap: "GALAT", pesan: gagal.get(semua[0])! }) : undefined;
  pasang({ tahap: "SIAP", sesi: s, ws: susun(s, mentah), belum, gagal });
}

async function pakai(s: Sesi): Promise<void> {
  kosongkan();
  sesi = s;
  scopePendingWrites(s);
  // Percakapan dibaca sendiri, supaya kasir tidak menunggu layanan chat.
  await Promise.all([baca((Object.keys(ALAMAT[s.actor.role]) as Kunci[]).filter((k) => k !== "chat")), baca(["chat"])]);
}

/** Membaca sesi lalu semua datanya. */
export async function mulai(): Promise<void> {
  const saat = ++babak;
  try {
    const s = await api<Sesi>("/api/session");
    if (saat === babak) await pakai(s);
  } catch (e) {
    if (saat !== babak) return;
    sesi = null;
    pasang(keluar(e) ? { tahap: "KELUAR" } : { tahap: "GALAT", pesan: pesanDari(e) });
  }
}

/** Dipanggil sesudah menulis dan saat membuka halaman, supaya yang tampil selalu isi server. */
export async function segarkan(kunci: Kunci[], angkaBerubah = false): Promise<void> {
  await baca(kunci);
  if (!angkaBerubah) return;
  angkaKe++;
  for (const [k, a] of angka) angka.set(k, { ...a, usang: true });
  pendengar.forEach((f) => f());
}

/** Pindah sesi, akun, atau usaha. Layar baru berganti setelah server mengganti dan datanya terbaca. */
export async function pindah(path: string, body: unknown): Promise<void> {
  babak++; // bacaan yang masih jalan milik akun sebelumnya
  try { await pakai(await api<Sesi>(path, { body })); }
  catch (e) { await mulai(); throw e; }
}

/** Memuat sekali, lalu mengikuti perubahan selama layar terlihat. */
export function useHidup() {
  useEffect(() => {
    void mulai();
    let pada = Date.now();
    const segar = () => {
      if (document.visibilityState !== "visible" || keadaan.tahap !== "SIAP" || Date.now() - pada < JEDA_MS - 1000) return;
      pada = Date.now();
      void segarkan(BERGERAK, true);
    };
    const jam = window.setInterval(segar, JEDA_MS);
    document.addEventListener("visibilitychange", segar);
    return () => { window.clearInterval(jam); document.removeEventListener("visibilitychange", segar); };
  }, []);
}

/* ── angka penjualan per rentang tanggal (Pemilik) ── */
type Angka = { ringkas: Ringkas | null; galat: string; memuat: boolean; usang: boolean };
const angka = new Map<string, Angka>();
/** Naik setiap angka penjualan berubah, supaya bacaan yang dimulai sebelumnya tidak dianggap terbaru. */
let angkaKe = 0;
const KOSONG: Angka = { ringkas: null, galat: "", memuat: true, usang: true };

async function bacaAngka(kunci: string) {
  const lama = angka.get(kunci);
  if (lama?.memuat) return;
  const saat = babak, ke = angkaKe, [from, to] = kunci.split("/");
  const simpan = (a: Pick<Angka, "ringkas" | "galat">) => { if (saat === babak) { angka.set(kunci, { ...a, memuat: false, usang: ke !== angkaKe }); pendengar.forEach((f) => f()); } };
  angka.set(kunci, { ringkas: lama?.ringkas ?? null, galat: "", memuat: true, usang: false });
  pendengar.forEach((f) => f());
  try { simpan({ ringkas: keRingkas(await api<SalesAnalytics>(`/api/dashboard/analytics?from=${from}&to=${to}`)), galat: "" }); }
  catch (e) { simpan({ ringkas: lama?.ringkas ?? null, galat: pesanDari(e) }); }
}

/** Angka penjualan untuk satu periode. Isi lama tetap tampil selama yang baru dibaca. */
export function useAngka(periode: Periode): Angka & { ulang: () => void } {
  const hari = useSyncExternalStore(langgan, () => tgl(Date.now()), () => "1970-01-01"); // berganti sendiri setelah tengah malam
  const k = rentang(periode, Date.parse(hari)), kunci = `${k.dari}/${k.sampai}`;
  const a = useSyncExternalStore(langgan, () => angka.get(kunci) ?? KOSONG, () => KOSONG);
  const perlu = a.usang && (a === KOSONG || !a.memuat);
  useEffect(() => { if (perlu) void bacaAngka(kunci); }, [kunci, perlu]);
  return { ...a, ulang: () => void bacaAngka(kunci) };
}
