// Operasional harian: barang datang, koreksi stok, tugas staf, pantauan stok, laporan terjadwal, dan kabar untuk Pemilik.
// Aturannya mengikuti kode utama (stock.ts, tasks.ts, dispatcher.ts, reports.ts, inbox.ts); semuanya fungsi murni di atas Workspace.
import { formatQty, formatRupiah, type BaseUnit } from "./mesin/umkm-engine";
import { refreshStaleness, type ActionResult, type PurchaseOrder, type Role, type Workspace } from "./mesin/workspace-model";
import { bahan, drafTerbuka } from "./belanja-model";
import { HARI, WIB, catat, gagal, rangkum, tgl, type Rangkum } from "./penjualan";

export type MutasiStok = { id: string; at: number; jenis: "DATANG" | "KOREKSI"; itemId: string; delta: number; alasan: string; oleh: Role };
export type TugasStaf = { id: string; judul: string; itemId?: string; dari: "OPS" | "OWNER"; dibuatAt: number; selesaiAt?: number; catatan?: string; hitung?: number; tercatat?: number | null; oleh?: Role; beres?: boolean };
/** Sama dengan `stockFindings` di GET /api/automations. `butuh` = pemakaian selama masa kirim, ditambah 1 hari cadangan dan 7 hari jualan. */
export type TemuanStok = { id: string; itemId: string; nama: string; unit: BaseUnit; stok: number; butuh: number; at: number; selesaiAt?: number };
export type JenisLaporan = "harian" | "bulanan";
type Aktor = { role: Role; now: number };
type Hasil = { ws: Workspace; result: ActionResult };

const bulat = (n: number) => Math.round(n * 1e4) / 1e4;
const sukses = (ws: Workspace, message: string): Hasil => ({ ws, result: { ok: true, status: 200, message } });
const satuan = (ws: Workspace, id: string): BaseUnit => ws.items.find((b) => b.id === id)?.baseUnit ?? "pcs";

/* ── stok ── */
type BarisPesanan = { itemId: string; nama: string; unit: BaseUnit; dipesan: number; datang: number; sisa: number };
/** Belanja yang sudah disetujui tetapi barangnya belum lengkap. */
export function pesananTerbuka(ws: Workspace): { po: PurchaseOrder; baris: BarisPesanan[] }[] {
  return ws.purchaseOrders.filter((po) => !po.receivedAt).flatMap((po) => {
    const d = ws.drafts.find((x) => x.id === po.draftId);
    const baris = (d?.items ?? []).map((i) => { const datang = po.diterima?.[i.itemId] ?? 0; return { itemId: i.itemId, nama: i.itemName, unit: i.baseUnit, dipesan: i.buyQty, datang, sisa: bulat(i.buyQty - datang) }; });
    return baris.length ? [{ po, baris }] : [];
  });
}

/** Staf dan Pemilik boleh mencatat barang datang, sebagian atau penuh, tetapi tidak lebih dari yang dipesan. */
export function terimaBarang(input: Workspace, { poId, isi, alasan }: { poId?: string; isi: Record<string, number>; alasan: string }, { role, now }: Aktor): Hasil {
  const ws = structuredClone(input);
  const masuk = Object.entries(isi).filter(([, q]) => q !== 0);
  if (!masuk.length) return gagal(input, "Isi jumlah barang yang datang.");
  if (masuk.some(([, q]) => !(q > 0) || !Number.isFinite(q))) return gagal(input, "Jumlahnya harus lebih dari 0.");
  if (alasan.trim().length < 3) return gagal(input, poId ? "Tulis catatannya, minimal 3 huruf." : "Tulis dari mana barangnya, minimal 3 huruf.");
  const pesanan = poId ? pesananTerbuka(ws).find((p) => p.po.id === poId) : undefined;
  if (poId && !pesanan) return gagal(input, "Pesanan ini sudah diterima semua.", 409);
  for (const [id, q] of masuk) {
    const b = ws.items.find((x) => x.id === id);
    if (!b) return gagal(input, "Bahan tidak ditemukan.", 404);
    if (pesanan) {
      const baris = pesanan.baris.find((x) => x.itemId === id);
      if (!baris || q > baris.sisa + 1e-6) return gagal(input, `${b.name} yang ditunggu tinggal ${formatQty(baris?.sisa ?? 0, b.baseUnit)}.`, 409);
      pesanan.po.diterima = { ...pesanan.po.diterima, [id]: bulat((pesanan.po.diterima?.[id] ?? 0) + q) };
    }
    b.stock = bulat((b.stock ?? 0) + q);
    (ws.stockMoves ??= []).push({ id: `mutasi-${++ws.seq}`, at: now, jenis: "DATANG", itemId: id, delta: q, alasan: [pesanan ? `Barang ${pesanan.po.poNumber}` : "", alasan.trim()].filter(Boolean).join(": "), oleh: role });
  }
  if (pesanan && !pesananTerbuka(ws).some((p) => p.po.id === poId && p.baris.some((b) => b.sisa > 1e-6))) pesanan.po.receivedAt = now;
  catat(ws, now, role, "STOCK_RECEIVED", pesanan?.po.poNumber ?? alasan.trim(), masuk.map(([id, q]) => `${ws.items.find((b) => b.id === id)!.name} +${formatQty(q, satuan(ws, id))}`).join(", "));
  pantauStok(ws, now);
  return sukses(refreshStaleness(ws, now), "Stok bertambah.");
}

/** Mengganti angka stok dengan hasil hitung fisik. Hanya Pemilik; staf melaporkan lewat tugas. */
export function koreksiStok(input: Workspace, { itemId, jadi, alasan, tugasId }: { itemId: string; jadi: number; alasan: string; tugasId?: string }, { role, now }: Aktor): Hasil {
  if (role !== "OWNER") return gagal(input, "Hanya Pemilik yang bisa mengoreksi stok.", 403);
  if (!(jadi >= 0) || !Number.isFinite(jadi)) return gagal(input, "Periksa lagi angka stoknya.");
  if (alasan.trim().length < 3) return gagal(input, "Tulis alasan koreksinya, minimal 3 huruf.");
  const ws = structuredClone(input);
  const b = ws.items.find((x) => x.id === itemId);
  if (!b) return gagal(input, "Bahan tidak ditemukan.", 404);
  const t = ws.staffTasks?.find((x) => x.id === tugasId);
  if (t && t.tercatat !== b.stock) return gagal(input, "Stok sudah berubah sejak dihitung. Minta staf menghitung ulang.", 409);
  if (b.stock === bulat(jadi)) return gagal(input, "Angkanya sama dengan stok sekarang.");
  const delta = bulat(jadi - (b.stock ?? 0));
  b.stock = bulat(jadi);
  if (delta) (ws.stockMoves ??= []).push({ id: `mutasi-${++ws.seq}`, at: now, jenis: "KOREKSI", itemId, delta, alasan: alasan.trim(), oleh: role });
  if (t) t.beres = true;
  catat(ws, now, role, "STOCK_ADJUSTED", b.name, `Jadi ${formatQty(b.stock, b.baseUnit)}. ${alasan.trim()}`);
  pantauStok(ws, now);
  return sukses(refreshStaleness(ws, now), `Stok ${b.name} dikoreksi.`);
}

export type BarisMutasi = { id: string; at: number; jenis: "TERJUAL" | "BATAL" | MutasiStok["jenis"]; itemId: string; nama: string; unit: BaseUnit; delta: number; sisa: number; alasan?: string };
/** Buku stok dari yang terbaru. Sisa dihitung mundur dari stok sekarang, jadi selalu cocok dengan angka di layar. */
export function bukuStok(ws: Workspace): BarisMutasi[] {
  const acara = [
    ...(ws.sales ?? []).flatMap((s) => Object.entries(s.bahan ?? {}).flatMap(([itemId, q]) => [
      { id: `${s.id}-${itemId}`, at: s.at, jenis: "TERJUAL" as const, itemId, delta: -q, alasan: undefined as string | undefined },
      ...(s.batalAt ? [{ id: `${s.id}-${itemId}-batal`, at: s.batalAt, jenis: "BATAL" as const, itemId, delta: q, alasan: s.alasanBatal }] : []),
    ])),
    ...(ws.stockMoves ?? []),
  ].sort((a, b) => b.at - a.at);
  const saldo = new Map(ws.items.map((b) => [b.id, b.stock ?? 0]));
  return acara.flatMap((a) => {
    const b = ws.items.find((x) => x.id === a.itemId);
    if (!b) return [];
    const sisa = saldo.get(a.itemId)!;
    saldo.set(a.itemId, bulat(sisa - a.delta));
    return [{ id: a.id, at: a.at, jenis: a.jenis, itemId: a.itemId, nama: b.name, unit: b.baseUnit, delta: a.delta, sisa, alasan: a.alasan }];
  });
}

export type StokBahan = { itemId: string; nama: string; unit: BaseUnit; stok: number | null; status: "HABIS" | "MENIPIS" | "KOSONG" | "AMAN"; hariLagi: number | null; perHari: number; kirim: number | null };
/** Menipis = habis sebelum kiriman tercepat bisa sampai, ditambah satu hari. Rata-rata dari 7 hari yang sudah tutup. */
export function pantauan(ws: Workspace, now: number): StokBahan[] {
  const hariIni = tgl(now), awal = tgl(now - 7 * HARI);
  const pakai = new Map<string, number>();
  for (const s of ws.sales ?? []) if (!s.batalAt && tgl(s.at) >= awal && tgl(s.at) < hariIni) for (const [id, q] of Object.entries(s.bahan ?? {})) pakai.set(id, (pakai.get(id) ?? 0) + q / 7);
  const urut = { HABIS: 0, MENIPIS: 1, KOSONG: 2, AMAN: 3 };
  return ws.items.map((b): StokBahan => {
    const kirim = Math.min(...ws.quotes.filter((q) => q.itemId === b.id && q.isActive).map((q) => q.leadTimeDays));
    const perHari = pakai.get(b.id) ?? 0;
    const hariLagi = b.stock !== null && perHari > 0 ? b.stock / perHari : null;
    return { itemId: b.id, nama: b.name, unit: b.baseUnit, stok: b.stock, hariLagi, perHari, kirim: Number.isFinite(kirim) ? kirim : null, status: b.stock === null ? "KOSONG" : b.stock <= 0 ? "HABIS" : hariLagi !== null && Number.isFinite(kirim) && hariLagi <= kirim + 1 ? "MENIPIS" : "AMAN" };
  }).sort((a, b) => urut[a.status] - urut[b.status] || (a.hariLagi ?? 1e9) - (b.hariLagi ?? 1e9) || a.nama.localeCompare(b.nama));
}

/** Satu tugas periksa untuk setiap bahan yang baru menipis; tidak berulang sampai bahannya sempat aman lagi. Mengubah `ws`. */
export function pantauStok(ws: Workspace, now: number): void {
  const rendah = (ws.lowStock ??= {}), temuan = (ws.temuanStok ??= []);
  for (const s of pantauan(ws, now)) {
    if (s.status === "AMAN" || s.status === "KOSONG") {
      const buka = temuan.find((t) => t.itemId === s.itemId && !t.selesaiAt);
      if (buka) buka.selesaiAt = now;
      delete rendah[s.itemId]; continue;
    }
    if (rendah[s.itemId]) continue;
    rendah[s.itemId] = now;
    temuan.push({ id: `temuan-${++ws.seq}`, itemId: s.itemId, nama: s.nama, unit: s.unit, stok: s.stok ?? 0, butuh: Math.round(s.perHari * ((s.kirim ?? 0) + 8)), at: now });
    if (!ws.staffTasks?.some((t) => t.itemId === s.itemId && !t.selesaiAt)) (ws.staffTasks ??= []).push({ id: `tugas-${++ws.seq}`, judul: `Periksa stok ${s.nama}`, itemId: s.itemId, dari: "OPS", dibuatAt: now });
  }
}

/* ── tugas staf ── */
export function buatTugas(input: Workspace, { judul, itemId }: { judul: string; itemId?: string }, { role, now }: Aktor): Hasil {
  if (role !== "OWNER") return gagal(input, "Hanya Pemilik yang bisa membuat tugas.", 403);
  if (judul.trim().length < 3) return gagal(input, "Tulis tugasnya, minimal 3 huruf.");
  const lama = itemId && input.staffTasks?.find((t) => t.itemId === itemId && !t.selesaiAt);
  if (lama) return gagal(input, `Bahan ini masih punya tugas: "${lama.judul}".`, 409);
  const ws = structuredClone(input);
  (ws.staffTasks ??= []).push({ id: `tugas-${++ws.seq}`, judul: judul.trim(), itemId: itemId || undefined, dari: "OWNER", dibuatAt: now });
  catat(ws, now, role, "TASK_CREATED", judul.trim(), "Dikirim ke staf");
  return sukses(ws, "Tugas dikirim ke staf.");
}

/** Hasil hitung staf dicatat sebagai laporan; stok baru berubah kalau Pemilik mengoreksinya. */
export function selesaikanTugas(input: Workspace, id: string, { catatan, hitung }: { catatan: string; hitung?: number }, { role, now }: Aktor): Hasil {
  if (catatan.trim().length < 3) return gagal(input, "Tulis hasilnya, minimal 3 huruf.");
  if (hitung !== undefined && (!Number.isFinite(hitung) || hitung < 0)) return gagal(input, "Periksa lagi hasil hitungnya.");
  const ws = structuredClone(input);
  const t = ws.staffTasks?.find((x) => x.id === id);
  if (!t) return gagal(input, "Tugas tidak ditemukan.", 404);
  if (t.selesaiAt) return gagal(input, "Tugas ini sudah selesai.", 409);
  Object.assign(t, { selesaiAt: now, catatan: catatan.trim(), oleh: role, ...(t.itemId && hitung !== undefined ? { hitung: bulat(hitung), tercatat: ws.items.find((b) => b.id === t.itemId)?.stock ?? null } : {}) });
  catat(ws, now, role, "TASK_COMPLETED", t.judul, catatan.trim());
  return sukses(ws, "Tugas selesai.");
}
export const bedaHitung = (t: TugasStaf) => t.hitung !== undefined && t.hitung !== t.tercatat && !t.beres;
/** Tindakan Pemilik atas hasil hitung yang berbeda. Kalau stok sudah bergerak (ada penjualan atau barang datang), angkanya tidak berlaku lagi. */
export function tindakHitung(ws: Workspace, t: TugasStaf): "SAMAKAN" | "ULANG" | null {
  // Satu bahan hanya punya satu tugas terbuka, jadi tugas bahan ini yang lebih baru berarti hitungan ini sudah diganti.
  if (!bedaHitung(t) || ws.staffTasks?.findLast((x) => x.itemId === t.itemId)?.id !== t.id) return null;
  return ws.items.find((b) => b.id === t.itemId)?.stock === t.tercatat ? "SAMAKAN" : "ULANG";
}

/* ── laporan ── */
export type Laporan = Rangkum & { id: string; jenis: JenisLaporan; dari: string; sampai: string; at: number; hari: number; hariTercatat: number; diulang: boolean };
const jam7 = (tanggal: string) => Date.parse(`${tanggal}T00:00:00Z`) - WIB + 7 * 3_600_000;
export function jadwalBerikut(jenis: JenisLaporan, now: number): number {
  const hariIni = tgl(now);
  if (jenis === "harian") return jam7(hariIni) > now ? jam7(hariIni) : jam7(tgl(now + HARI));
  const [y, m] = hariIni.split("-").map(Number), ini = jam7(`${hariIni.slice(0, 8)}01`);
  return ini > now ? ini : jam7(new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10));
}

/** Laporan harian 7 hari terakhir dan laporan bulan lalu, dihitung dari transaksi yang sah. Yang tanpa penjualan tidak dibuat. */
export function daftarLaporan(ws: Workspace, now: number): Laporan[] {
  const semua = ws.sales ?? [];
  if (!semua.length) return [];
  const slot: { jenis: JenisLaporan; at: number; dari: string; sampai: string }[] = Array.from({ length: 7 }, (_, i) => { const kemarin = tgl(now - (i + 1) * HARI); return { jenis: "harian", at: jam7(tgl(now - i * HARI)), dari: kemarin, sampai: kemarin }; });
  const [y, m] = tgl(now).split("-").map(Number);
  slot.push({ jenis: "bulanan", at: jam7(`${tgl(now).slice(0, 8)}01`), dari: new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10), sampai: new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10) });
  return slot.filter((s) => s.at <= now && s.at < (ws.reportsOff?.[s.jenis] ?? Infinity)).flatMap((s) => {
    const isi = semua.filter((x) => tgl(x.at) >= s.dari && tgl(x.at) <= s.sampai);
    if (!isi.length) return [];
    return [{ ...rangkum(isi.filter((x) => !x.batalAt)), ...s, id: `${s.jenis}-${s.dari}`, hari: (Date.parse(s.sampai) - Date.parse(s.dari)) / HARI + 1, hariTercatat: new Set(isi.map((x) => tgl(x.at))).size, diulang: isi.some((x) => x.batalAt && x.batalAt > s.at) }];
  }).sort((a, b) => b.at - a.at);
}
export function aturLaporan(input: Workspace, jenis: JenisLaporan, nyala: boolean, { role, now }: Aktor): Hasil {
  if (role !== "OWNER") return gagal(input, "Laporan hanya untuk Pemilik.", 403);
  const ws = structuredClone(input);
  ws.reportsOff = { ...ws.reportsOff, [jenis]: nyala ? undefined : now };
  catat(ws, now, role, "REPORT_SCHEDULE", `Laporan ${jenis}`, nyala ? "Dinyalakan" : "Dimatikan");
  return sukses(ws, "Jadwal laporan tersimpan.");
}

const F_HARI = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", weekday: "long", day: "numeric", month: "short" });
const F_BULAN = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", month: "long", year: "numeric" });
export const judulLaporan = (l: Pick<Laporan, "jenis" | "dari">) => (l.jenis === "harian" ? F_HARI : F_BULAN).format(Date.parse(l.dari));

/** Akhir pekan dibanding hari kerja; butuh minimal 28 hari yang sudah tutup. */
export function polaPekan(ws: Workspace, now: number): { pekan: number; kerja: number; hariPekan: number; hariKerja: number } | null {
  const perHari = new Map<string, number>();
  for (const s of ws.sales ?? []) if (tgl(s.at) < tgl(now)) perHari.set(tgl(s.at), (perHari.get(tgl(s.at)) ?? 0) + (s.batalAt ? 0 : s.baris.reduce((n, b) => n + b.qty, 0)));
  if (perHari.size < 28) return null;
  const isi = (pekan: boolean) => [...perHari].filter(([d]) => [0, 6].includes(new Date(d).getUTCDay()) === pekan).map(([, n]) => n);
  const rata = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
  return { pekan: rata(isi(true)), kerja: rata(isi(false)), hariPekan: isi(true).length, hariKerja: isi(false).length };
}

/* ── kabar ── */
export type Kabar = { id: string; jenis: "STOK" | "BELANJA" | "LAPORAN" | "TUGAS"; judul: string; isi: string; tunggu: boolean; at: number; draftId?: string };
/** Dibaca langsung dari sumbernya, jadi tidak pernah berbeda dengan halaman asalnya. */
export function daftarKabar(ws: Workspace, now: number): Kabar[] {
  const stok = new Map(pantauan(ws, now).map((s) => [s.itemId, s]));
  return [
    ...Object.entries(ws.lowStock ?? {}).flatMap(([id, at]): Kabar[] => { const s = stok.get(id); return s ? [{ id: `stok-${id}`, jenis: "STOK", judul: `${s.nama} ${s.status === "HABIS" ? "habis" : "menipis"}`, isi: s.status === "HABIS" ? "Tugas periksa sudah dikirim ke staf" : `Tersisa ${formatQty(s.stok ?? 0, s.unit)}, cukup sekitar ${Math.max(1, Math.floor(s.hariLagi ?? 1))} hari`, tunggu: true, at }] : []; }),
    ...drafTerbuka(ws).map((d): Kabar => ({ id: d.id, jenis: "BELANJA", judul: `Belanja ${bahan(d)}`, isi: `Untuk ${d.offerName}${d.items.length ? `, ${formatRupiah(d.totalIdr)}` : ""}. ${d.status === "PENDING" ? "Menunggu persetujuanmu" : d.status === "STALE" ? "Datanya berubah, hitung ulang dulu" : "Tertahan, periksa alasannya"}`, tunggu: true, at: d.createdAt, draftId: d.id })),
    ...daftarLaporan(ws, now).map((l): Kabar => ({ id: l.id, jenis: "LAPORAN", judul: `Laporan ${judulLaporan(l)}`, isi: `Omzet ${formatRupiah(l.omzet)}, laba kotor ${formatRupiah(l.laba)}`, tunggu: false, at: l.at })),
    ...(ws.staffTasks ?? []).filter((t) => t.selesaiAt).map((t): Kabar => ({ id: t.id, jenis: "TUGAS", judul: `Selesai: ${t.judul}`, isi: `${t.hitung !== undefined ? `Dihitung ${formatQty(t.hitung, satuan(ws, t.itemId!))}, tercatat ${t.tercatat == null ? "belum ada" : formatQty(t.tercatat, satuan(ws, t.itemId!))}. ` : ""}${t.catatan}`, tunggu: tindakHitung(ws, t) !== null, at: t.selesaiAt! })),
  ].sort((a, b) => b.at - a.at);
}
export const kabarBaru = (ws: Workspace, now: number) => daftarKabar(ws, now).filter((k) => k.at > (ws.inboxSeenAt ?? 0)).length;
