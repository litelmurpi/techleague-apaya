// Menerjemahkan teks mesin (HPP, PENDING, guardrail) ke bahasa pemilik kedai. Tidak ada hitungan bisnis di sini.
// ponytail: pemetaan teks; pindah ke field terstruktur bila mesin nanti mengirim hasil per kolom.
import { auditActionLabel } from "@/lib/audit-view";
import type { AgentKey, AuditEvent, PlanStatus } from "./kedai";

const HARI_MS = 86_400_000;
const WIB_MS = 7 * 3_600_000;
const hariKe = (ms: number) => Math.floor((ms + WIB_MS) / HARI_MS);
const F_JAM = new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false });
const F_TGL = new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", weekday: "long", day: "numeric", month: "short" });

export const jamTeks = (t: string) => t.replace(":", ".");
export function hariTeks(ms: number, now: number): string {
  const beda = hariKe(ms) - hariKe(now);
  return beda === 0 ? "hari ini" : beda === 1 ? "besok" : beda === -1 ? "kemarin" : F_TGL.format(ms);
}
export const waktuTeks = (ms: number, now: number) => `${hariTeks(ms, now)} jam ${jamTeks(F_JAM.format(ms))}`;
export const kapital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const AGEN: Record<AgentKey, { nama: string; bidang: string }> = {
  HQ: { nama: "HQ", bidang: "Ringkasan dan permintaan" },
  FINANCE: { nama: "Keuangan", bidang: "Modal dan untung" },
  OPS: { nama: "Stok", bidang: "Bahan dan belanja" },
  CREATIVE: { nama: "Promosi", bidang: "Poster dan teks" },
};

export const STATUS_PROMO: Record<PlanStatus, { teks: string; nada: "ok" | "awas" | "stop" | "tunggu" }> = {
  AWAITING_PRICE: { teks: "Pilih harga", nada: "awas" },
  AWAITING_APPROVAL: { teks: "Menunggu belanja", nada: "awas" },
  READY: { teks: "Siap jalan", nada: "ok" },
  EXECUTED: { teks: "Belanja disetujui", nada: "ok" },
  BLOCKED: { teks: "Tertahan", nada: "stop" },
  STALE: { teks: "Perlu dihitung ulang", nada: "awas" },
  REJECTED: { teks: "Belanja ditolak", nada: "tunggu" },
  SUPERSEDED: { teks: "Versi lama", nada: "tunggu" },
};

const GANTI: [RegExp, string][] = [
  [/409 · /g, ""], [/ · draf draft-\d+ EXECUTED/g, ""], [/\bMOQ\b/g, "minimal beli"], [/ → /g, " jadi "], [/ @ /g, " harga "], [/Baca konteks outlet/g, "Baca data kedai"], [/Penawaran baru: /g, "Supplier baru: "],
  [/Ops menyiapkan draf PO (Rp[\d.]+) berstatus PENDING; belum ada PO sampai kamu menyetujuinya\./g, "Belanja $1 sudah disiapkan dan menunggu keputusanmu."],
  [/tetapi draf PO tidak punya supplier valid sehingga BLOCKED\. Turunkan target, ganti supplier, atau ubah batas belanja di Kebijakan\./g, "tetapi belanjanya tertahan karena bahannya belum punya supplier."],
  [/ganti supplier, atau ubah batas belanja di Kebijakan/g, "ganti supplier, atau ubah batas belanja di Menu & Supplier"],
  [/Ops dan Creative saya tahan\./g, "Cek stok dan poster saya tahan dulu."],
  [/agar Ops bisa menghitung/g, "supaya kebutuhannya bisa dihitung"],
  [/Pratinjau evaluasi/g, "Hasil sementara"], [/Simpan realisasi di halaman Evaluasi/g, "Simpan hasilnya di halaman Promo"],
  [/ ?Mode ini hanya membaca data; jalankan lewat HQ Orchestrator untuk membuat draf PO dan poster\./g, " Untuk menyiapkan belanja dan poster, tanyakan ke HQ."],
  [/HQ Orchestrator/g, "HQ"], [/Data Usaha/g, "Menu & Supplier"],
  [/PENDING, menunggu persetujuan pemilik/g, "menunggu keputusanmu"], [/\b(PENDING|AWAITING_APPROVAL)\b/g, "menunggu keputusan"],
  [/\bBLOCKED\b/g, "tertahan"], [/\bSTALE\b/g, "perlu dihitung ulang"], [/\bEXECUTED\b/g, "disetujui"], [/\bSUPERSEDED\b/g, "diganti versi baru"],
  [/ · CURRENT/g, ""], [/\bcopy WA\/IG\b/gi, "teks WA dan IG"], [/Copy pratinjau/g, "Contoh teks"],
  [/draf PO/gi, "belanja"], [/\bDraf\b/g, "Belanja"], [/\bdraf\b/g, "belanja"],
  [/margin kotor/g, "untung kotor"], [/Margin kotor/g, "Untung kotor"], [/\bMargin\b/g, "Untung"], [/\bmargin\b/g, "untung"],
  [/\bHPP\b/g, "Modal"], [/\/paket/g, " per porsi"], [/\bkomponen\b/g, "bahan"], [/\bguardrail\b/gi, "batas"], [/\blolos batas\b/g, "di atas batas"],
];
/** Persen untung dibulatkan ke bawah, supaya 34,9% tidak tampil sebagai 35% yang lolos batas. */
export const untungTeks = (pct: number) => `${Math.floor(pct)}%`;
export const ramah = (s: string) => GANTI.reduce((t, [a, b]) => t.replace(a, b), s.replace(/\b(?:Finance|Ops|Creative): (.)/g, (_, c: string) => c.toUpperCase()).replace(/\d+ draf PO menunggu persetujuan · \d+ draf diblokir\./g, (x) => antrean(x))).replace(/\bv\d+\b ?/g, "").replace(/(\d+),\d\d%/g, "$1%").replace(/ {2,}/g, " ").trim();

function antrean(s: string): string {
  const m = /(\d+) draf PO menunggu persetujuan · (\d+) draf diblokir/.exec(s);
  if (!m) return "";
  const [tunggu, tahan] = [Number(m[1]), Number(m[2])];
  if (!tunggu && !tahan) return "Tidak ada belanja yang menunggu.";
  return `${[tunggu && `${tunggu} belanja menunggu keputusanmu`, tahan && `${tahan} belanja tertahan`].filter(Boolean).join(", ")}.`;
}

/** Kejadian yang penting bagi pemilik, dalam kata-katanya. Kode lain memakai label audit bersama. */
const AKSI: Record<string, string> = {
  PLAN_CREATED: "Promo direncanakan", PLAN_CREATE_DENIED: "Buat promo ditolak", PLAN_MARGIN_FAILED: "Harga promo di bawah batas", PLAN_AWAITING_INPUT: "Promo menunggu data",
  GUARDRAIL_BLOCKED: "Permintaan melewati batas ditolak",
  PO_APPROVED: "Belanja disetujui", PO_APPROVE_REJECTED: "Persetujuan gagal", PO_APPROVE_DENIED: "Setujui belanja ditolak", PO_REJECTED: "Belanja ditolak", PO_REJECT_DENIED: "Tolak belanja ditolak", PO_REVISED: "Belanja diubah", PO_REVISE_DENIED: "Ubah belanja ditolak",
  EVALUATION_RECORDED: "Hasil promo dicatat", EVALUATION_RECORD_DENIED: "Catat hasil promo ditolak",
  ITEM_CREATED: "Bahan ditambahkan", ITEM_CREATE_DENIED: "Tambah bahan ditolak", ITEM_UPDATED: "Bahan diubah", ITEM_UPDATE_DENIED: "Ubah bahan ditolak",
  OFFER_CREATED: "Menu ditambahkan", OFFER_CREATE_DENIED: "Tambah menu ditolak", OFFER_UPDATED: "Menu diubah", OFFER_UPDATE_DENIED: "Ubah menu ditolak",
  QUOTE_CREATED: "Supplier ditambahkan", QUOTE_CREATE_DENIED: "Tambah supplier ditolak", QUOTE_UPDATED: "Harga supplier diubah", QUOTE_UPDATE_DENIED: "Ubah supplier ditolak",
  POLICY_UPDATED: "Batas usaha diubah", POLICY_UPDATE_DENIED: "Ubah batas ditolak",
  STAFF_INVITED: "Staf diundang", STAFF_INVITE_CANCELLED: "Undangan staf dibatalkan", STAFF_JOINED: "Staf bergabung", STAFF_REMOVED: "Akses staf dicabut",
  REPORT_EMAIL_ADDED: "Email laporan ditambahkan", REPORT_EMAIL_CONFIRMED: "Email laporan dikonfirmasi", REPORT_EMAIL_REMOVED: "Email laporan dihapus",
  AUTOMATION_UPDATED: "Jadwal laporan diubah", AUTOMATION_UPDATE_DENIED: "Ubah jadwal ditolak", AUTOMATION_RUN_DENIED: "Jalankan jadwal ditolak",
  TASK_CREATED: "Tugas dikirim ke staf", SALE_COMMITTED: "Penjualan kasir", SALE_VOIDED: "Transaksi dibatalkan", STOCK_RECEIVED: "Barang datang",
};
export const aksiTeks = (e: Pick<AuditEvent, "action">) => AKSI[e.action] ?? auditActionLabel(e.action);
export const PELAKU: Record<AuditEvent["actor"], string> = { OWNER: "Pemilik", STAFF: "Staf", AGENT: "HQ", SYSTEM: "Otomatis" };
