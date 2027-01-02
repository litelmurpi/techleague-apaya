// Menerjemahkan teks mesin (HPP, PENDING, guardrail) ke bahasa pemilik kedai. Tidak ada hitungan bisnis di sini.
// ponytail: pemetaan teks; pindah ke field terstruktur bila mesin nanti mengirim hasil per kolom.
import type { AgentKey, AuditEvent, AutomationJob, AutomationRun, PlanStatus } from "./mesin/workspace-model";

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

const NAMA_HARI = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const POLA = { daily: "Setiap hari", weekdays: "Senin sampai Jumat", weekly: "Setiap Senin", monthly: "Setiap tanggal 1" };
/** "Setiap Selasa, Kamis dan Sabtu", diurutkan mulai Senin. */
export function jadwalTeks({ cadence, days }: Pick<AutomationJob, "cadence" | "days">): string {
  if (!days) return POLA[cadence];
  if (days.length === 7) return POLA.daily;
  const n = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => NAMA_HARI[d]);
  return `Setiap ${n.length > 1 ? `${n.slice(0, -1).join(", ")} dan ${n.at(-1)}` : n[0]}`;
}

/** Menebak pekerjaan dari tulisan bebas. Yang tidak dikenali menjadi pengingat biasa, bukan janji yang tidak bisa dikerjakan. */
export function tafsirTugas(teks: string): "OPS" | "FINANCE" | "HQ" | "CATATAN" | "LAPORAN" {
  const t = teks.toLowerCase();
  if (/belanja|keputusan|persetujuan/.test(t) && /ingat|belum|menunggu|tunggu/.test(t)) return "HQ";
  if (/^\s*(tolong\s+)?ingat/.test(t)) return "CATATAN";
  if (/\blaporan\b|\bomzet\b|\bpenjualan\b|\brekap\b/.test(t)) return "LAPORAN";
  if (/\bstok\b|\bbahan\b|\brestok\b|\bhabis\b|\bmenipis\b/.test(t)) return "OPS";
  if (/\buntung\b|\bmodal\b|\bmargin\b|\brugi\b/.test(t)) return "FINANCE";
  return "CATATAN";
}

const TUGAS: Record<string, string> = { "automation-stock": "Cek stok", "automation-margin": "Cek untung menu", "automation-reminder": "Ingatkan belanja" };
export const judulTugas = (job?: Pick<AutomationJob, "id" | "name">) => (job ? (TUGAS[job.id] ?? job.name) : "Tugas yang sudah dihapus");

function antrean(s: string): string {
  const m = /(\d+) draf PO menunggu persetujuan · (\d+) draf diblokir/.exec(s);
  if (!m) return "";
  const [tunggu, tahan] = [Number(m[1]), Number(m[2])];
  if (!tunggu && !tahan) return "Tidak ada belanja yang menunggu.";
  return `${[tunggu && `${tunggu} belanja menunggu keputusanmu`, tahan && `${tahan} belanja tertahan`].filter(Boolean).join(", ")}.`;
}

/** Hasil satu tugas otomatis dalam satu atau dua kalimat. */
export function hasilRamah(run: Pick<AutomationRun, "summary" | "status">): string {
  const s = run.summary;
  if (s.startsWith("Pengingat: ")) return s.slice(11);
  const cukup = /^(.+) · Stok cukup untuk (\d+) paket/.exec(s);
  if (cukup) return `Stok cukup untuk ${cukup[2]} ${cukup[1]}.`;
  const kurang = [...s.matchAll(/([^.·]+?) · stok (.+?) dari (.+?) dibutuhkan\./g)].map((m) => `${m[1].trim()} tinggal ${m[2]}, perlu ${m[3]}.`);
  if (kurang.length) {
    const lanjut = run.status === "drafted" ? (/Diblokir/.test(s) ? "Belanjanya tertahan dan perlu kamu cek." : "Belanjanya sudah disiapkan.")
      : run.status === "linked" ? "Belanja untuk bahan ini sudah ada." : /Lengkapi HPP/.test(s) ? "Lengkapi modalnya di Menu & Supplier supaya belanjanya bisa disiapkan." : "";
    return [...kurang, lanjut].filter(Boolean).join(" ");
  }
  const untung = /^(.+?) · HPP (Rp[\d.]+)\/paket\. Margin ([\d,]+)% pada (Rp[\d.]+) \((lolos batas|di bawah batas)\)/.exec(s);
  if (untung) return `${untung[1]} ${untung[5] === "lolos batas" ? "masih untung" : "untungnya di bawah batasmu, cuma"} ${untung[3].replace(/,\d+$/, "")}% di harga ${untung[4]}. ${antrean(s)}`.trim();
  return antrean(s) && /^\d+ draf/.test(s) ? antrean(s) : ramah(s);
}

const AKSI: Record<string, string> = {
  PO_APPROVED: "Belanja disetujui", PO_RECEIVED: "Barang datang", PO_RECEIVE: "Catat barang datang gagal", PO_REJECTED: "Belanja ditolak", PO_REVISED: "Belanja diubah", PO_DRAFT_CREATED: "Belanja disiapkan",
  PO_DRAFT_STALE: "Belanja perlu dihitung ulang", PO_APPROVE: "Persetujuan gagal", PO_REJECT: "Penolakan gagal", PO_REVISE: "Perubahan belanja gagal",
  PLAN_CREATED: "Promo direncanakan", PLAN_MARGIN_FAILED: "Harga promo di bawah batas", PLAN_AWAITING_INPUT: "Promo menunggu data", PLAN_RECALCULATE: "Hitung ulang gagal",
  ITEM_CREATED: "Bahan ditambahkan", ITEM_UPDATED: "Bahan diubah", ITEM_CREATE: "Tambah bahan gagal", ITEM_UPDATE: "Ubah bahan gagal",
  OFFER_CREATED: "Menu ditambahkan", OFFER_CREATE: "Tambah menu gagal", OFFER_UPDATED: "Menu diubah", OFFER_UPDATE: "Ubah menu gagal", QUOTE_CREATED: "Supplier ditambahkan", QUOTE_UPDATED: "Harga supplier diubah", QUOTE_UPSERT: "Simpan supplier gagal",
  POLICY_UPDATED: "Batas usaha diubah", POLICY_UPDATE: "Ubah batas gagal", EVALUATION_RECORDED: "Hasil promo dicatat", EVALUATION_RECORD: "Catat hasil gagal",
  AUTOMATION_CREATE: "Tugas otomatis ditambahkan", AUTOMATION_UPDATE: "Tugas otomatis diubah", AUTOMATION_DELETE: "Tugas otomatis dihapus", AUTOMATION_TOGGLE: "Tugas otomatis dinyalakan atau dimatikan", AUTOMATION_RUN: "Tugas otomatis dijalankan",
  STOCK_RECEIVED: "Barang datang", STOCK_ADJUSTED: "Stok dikoreksi", TASK_CREATED: "Tugas dikirim ke staf", TASK_COMPLETED: "Tugas staf selesai", REPORT_SCHEDULE: "Jadwal laporan diubah",
  SALE_CREATED: "Penjualan kasir", SALE_VOIDED: "Transaksi dibatalkan",
  GUARDRAIL_BLOCKED: "Permintaan melewati batas ditolak", WORKSPACE_CREATED: "Usaha dibuat",
};
export const aksiTeks = (e: Pick<AuditEvent, "action">) => AKSI[e.action] ?? kapital(e.action.toLowerCase().replaceAll("_", " "));
export const PELAKU: Record<AuditEvent["actor"], string> = { OWNER: "Pemilik", STAFF: "Staf", AGENT: "HQ", SYSTEM: "Otomatis" };
