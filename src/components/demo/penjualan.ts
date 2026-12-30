// Penjualan kasir: catat, batalkan, dan ringkas per periode. Fungsi murni di atas Workspace; stok ikut bergerak.
import { calculateOfferHpp, normalizeQty } from "./mesin/umkm-engine";
import { refreshStaleness, type ActionResult, type Penjualan, type PromoPlan, type Role, type Workspace } from "./mesin/workspace-model";
import { pantauStok } from "./operasional";

export const HARI = 86_400_000, WIB = 7 * 3_600_000;
export const tgl = (ms: number) => new Date(ms + WIB).toISOString().slice(0, 10);
export type Keranjang = Record<string, number>;

/** Bahan yang terpakai untuk isi keranjang, dalam satuan dasar. */
export function pakaiBahan(ws: Workspace, isi: Keranjang): Map<string, number> {
  const pakai = new Map<string, number>();
  for (const o of ws.offers) for (const c of isi[o.id] ? o.components : []) {
    const b = ws.items.find((x) => x.id === c.itemId);
    const q = b ? normalizeQty(c.qty, c.unit ?? b.baseUnit, b.baseUnit) : null;
    if (q?.ok) pakai.set(c.itemId, (pakai.get(c.itemId) ?? 0) + q.qty * isi[o.id]);
  }
  return pakai;
}

/** Berapa porsi lagi yang masih bisa dibuat setelah isi keranjang dikurangi dari stok. */
export function sisaPorsi(ws: Workspace, offerId: string, isi: Keranjang): number {
  const sudah = pakaiBahan(ws, isi);
  const satu = [...pakaiBahan(ws, { [offerId]: 1 })];
  return satu.length ? Math.max(0, Math.min(...satu.map(([id, q]) => Math.floor(((ws.items.find((b) => b.id === id)?.stock ?? 0) - (sudah.get(id) ?? 0)) / q + 1e-9)))) : 0;
}

type PromoKasir = { plan: PromoPlan; sisa: number };
/** Promo yang belanjanya beres, beserta sisa targetnya. */
export function promoAktif(ws: Workspace): PromoKasir[] {
  return ws.plans.filter((p) => !p.automationId && (p.status === "READY" || p.status === "EXECUTED") && !ws.evaluations.some((e) => e.planId === p.id))
    .map((plan) => ({ plan, sisa: Math.max(0, plan.targetQty - terjualPromo(ws, plan.id)) }));
}
export const terjualPromo = (ws: Workspace, planId: string) =>
  (ws.sales ?? []).filter((s) => !s.batalAt).flatMap((s) => s.baris).filter((b) => b.planId === planId).reduce((n, b) => n + b.qty, 0);

export const gagal = (ws: Workspace, message: string, status: ActionResult["status"] = 400) => ({ ws, result: { ok: false, status, message } as ActionResult });
export const catat = (ws: Workspace, at: number, actor: Role, action: string, target: string, detail: string) => ws.audit.push({ id: `ev-${++ws.seq}`, at, actor, action, target, detail, outcome: "OK" });

export function jual(input: Workspace, isi: Keranjang, { role, now, planId }: { role: Role; now: number; planId?: string }): { ws: Workspace; result: ActionResult; penjualan?: Penjualan } {
  const ws = structuredClone(input);
  const promo = planId ? promoAktif(ws).find((p) => p.plan.id === planId) : undefined;
  if (planId && !promo) return gagal(input, "Promo ini sudah tidak aktif.", 409);
  const baris: Penjualan["baris"] = [];
  for (const [id, qty] of Object.entries(isi)) {
    if (!qty) continue;
    const o = ws.offers.find((x) => x.id === id);
    if (!o || o.active === false || !Number.isInteger(qty) || qty < 1) return gagal(input, "Isi pesanan tidak valid.");
    const pakaiPromo = promo?.plan.offerId === id;
    const harga = pakaiPromo ? promo.plan.priceIdr : o.priceIdr;
    const hpp = calculateOfferHpp(o, ws.items);
    if (!harga) return gagal(input, `Harga jual ${o.name} belum diisi.`);
    if (!hpp.ok) return gagal(input, `Resep ${o.name} belum lengkap.`);
    if (pakaiPromo && qty > promo.sisa) return gagal(input, `Promo tinggal ${promo.sisa} porsi.`, 409);
    baris.push({ offerId: id, nama: o.name, qty, hargaIdr: harga, modalIdr: hpp.hppIdr, ...(pakaiPromo ? { planId } : {}) });
  }
  if (!baris.length) return gagal(input, "Pesanan masih kosong.");
  const pakai = pakaiBahan(ws, isi);
  for (const b of ws.items) {
    const q = pakai.get(b.id) ?? 0;
    if (q && (b.stock ?? 0) < q) return gagal(input, `Stok ${b.name} tidak cukup.`, 409);
    if (q) b.stock = Math.round((b.stock! - q) * 1e4) / 1e4;
  }
  const penjualan: Penjualan = { id: `jual-${++ws.seq}`, at: now, kasir: role, baris, bahan: Object.fromEntries(pakai) };
  (ws.sales ??= []).push(penjualan);
  pantauStok(ws, now);
  catat(ws, now, role, "SALE_CREATED", penjualan.id, baris.map((b) => `${b.qty} ${b.nama}`).join(", "));
  return { ws: refreshStaleness(ws, now), result: { ok: true, status: 201, message: "Transaksi tersimpan." }, penjualan };
}

export function batalkan(input: Workspace, id: string, alasan: string, { role, now }: { role: Role; now: number }): { ws: Workspace; result: ActionResult } {
  if (role !== "OWNER") return gagal(input, "Hanya Pemilik yang bisa membatalkan transaksi.", 403);
  if (alasan.trim().length < 3) return gagal(input, "Tulis alasan minimal 3 huruf.");
  const ws = structuredClone(input);
  const s = ws.sales?.find((x) => x.id === id);
  if (!s) return gagal(input, "Transaksi tidak ditemukan.", 404);
  if (s.batalAt) return gagal(input, "Transaksi ini sudah dibatalkan.", 409);
  const kembali = s.bahan ? new Map(Object.entries(s.bahan)) : pakaiBahan(ws, Object.fromEntries(s.baris.map((b) => [b.offerId, b.qty])));
  for (const b of ws.items) if (kembali.has(b.id)) b.stock = Math.round(((b.stock ?? 0) + kembali.get(b.id)!) * 1e4) / 1e4;
  s.batalAt = now; s.alasanBatal = alasan.trim();
  pantauStok(ws, now);
  catat(ws, now, role, "SALE_VOIDED", s.id, alasan.trim());
  return { ws: refreshStaleness(ws, now), result: { ok: true, status: 200, message: "Transaksi dibatalkan." } };
}

/* ── ringkasan ── */
/** Pilihan cepat, atau rentang sendiri berbentuk "2026-12-01/2026-12-20". */
export type Periode = "hari" | "kemarin" | "7" | "30" | `${string}/${string}`;
export const PERIODE: { id: Periode; label: string; awal: string; banding: string }[] = [
  { id: "hari", label: "Hari ini", awal: "Hari ini", banding: "kemarin di jam yang sama" },
  { id: "kemarin", label: "Kemarin", awal: "Kemarin", banding: "hari sebelumnya" },
  { id: "7", label: "7 hari", awal: "7 hari terakhir", banding: "7 hari sebelumnya" },
  { id: "30", label: "30 hari", awal: "30 hari terakhir", banding: "30 hari sebelumnya" },
];
const geser = (tanggal: string, hari: number) => new Date(Date.parse(tanggal) + hari * HARI).toISOString().slice(0, 10);
function batasPeriode(p: Periode, now: number): { dari: string; sampai: string; hari: number } {
  const ini = tgl(now);
  const [dari, sampai] = p === "hari" ? [ini, ini] : p === "kemarin" ? [geser(ini, -1), geser(ini, -1)] : p === "7" ? [geser(ini, -6), ini] : p === "30" ? [geser(ini, -29), ini] : p.split("/");
  return { dari, sampai, hari: (Date.parse(sampai) - Date.parse(dari)) / HARI + 1 };
}
/** Satu hari atau satu jam. `lalu` = omzet di titik yang sama pada periode sebelumnya; `nanti` = belum terjadi; `berjalan` = belum selesai, jadi tidak ikut garis tren. */
type Titik = { at: string; omzet: number; modal: number; porsi: number; transaksi: number; lalu: number | null; nanti: boolean; berjalan: boolean };
export type Rangkum = { omzet: number; modal: number; laba: number; porsi: number; transaksi: number; menu: { nama: string; cup: number; omzet: number; laba: number; margin: number }[] };
export type Ringkas = Rangkum & { dari: string; sampai: string; margin: number; naikOmzet: number | null; naikLaba: number | null; perJam: boolean; titik: Titik[]; lalu: { omzet: number; modal: number; porsi: number; transaksi: number } | null };

const total = (list: Penjualan[]) => list.flatMap((s) => s.baris).reduce((t, b) => ({ omzet: t.omzet + b.qty * b.hargaIdr, modal: t.modal + b.qty * b.modalIdr, porsi: t.porsi + b.qty }), { omzet: 0, modal: 0, porsi: 0 });

/** Total dan rincian menu dari sekumpulan transaksi yang sah. */
export function rangkum(list: Penjualan[]): Rangkum {
  const t = total(list), menu = new Map<string, { nama: string; cup: number; omzet: number; laba: number }>();
  for (const b of list.flatMap((s) => s.baris)) {
    const m = menu.get(b.nama) ?? { nama: b.nama, cup: 0, omzet: 0, laba: 0 };
    m.cup += b.qty; m.omzet += b.qty * b.hargaIdr; m.laba += b.qty * (b.hargaIdr - b.modalIdr); menu.set(b.nama, m);
  }
  return { ...t, laba: t.omzet - t.modal, transaksi: list.length, menu: [...menu.values()].map((m) => ({ ...m, margin: m.laba / m.omzet })).sort((a, b) => b.laba - a.laba) };
}

export function ringkas(ws: Workspace, p: Periode, now: number): Ringkas {
  const semua = (ws.sales ?? []).filter((s) => !s.batalAt && s.at <= now);
  const { dari, sampai, hari: n } = batasPeriode(p, now), perJam = n === 1;
  const lDari = geser(dari, -n), lSampai = geser(dari, -1);
  const kini = semua.filter((s) => tgl(s.at) >= dari && tgl(s.at) <= sampai);
  // Pembanding dipotong di jam yang sama, supaya hari yang belum selesai tidak selalu tampak turun.
  const dulu = semua.length && tgl(semua[0].at) <= lDari ? semua.filter((s) => tgl(s.at) >= lDari && tgl(s.at) <= lSampai && s.at <= now - n * HARI) : null;
  const kunci = (at: number) => new Date(at + WIB).toISOString().slice(0, perJam ? 13 : 10);
  const kelompok = (list: Penjualan[]) => { const m = new Map<string, Penjualan[]>(); for (const s of list) m.set(kunci(s.at), [...(m.get(kunci(s.at)) ?? []), s]); return m; };
  const isi = kelompok(kini), isiLalu = dulu && kelompok(dulu), sekarang = kunci(now);
  const titik = Array.from({ length: perJam ? 15 : n }, (_, i): Titik => {
    const di = (awal: string) => (perJam ? `${awal}T${String(i + 7).padStart(2, "0")}` : geser(awal, i)), at = di(dari), list = isi.get(at) ?? [];
    return { at, ...total(list), transaksi: list.length, lalu: isiLalu ? total(isiLalu.get(di(lDari)) ?? []).omzet : null, nanti: at > sekarang, berjalan: at === sekarang };
  });
  const t = rangkum(kini), lalu = dulu && { ...total(dulu), transaksi: dulu.length };
  const naik = (a: number, b?: number) => (b ? a / b - 1 : null);
  return { dari, sampai, ...t, margin: t.omzet ? t.laba / t.omzet : 0, naikOmzet: naik(t.omzet, lalu?.omzet), naikLaba: naik(t.laba, lalu ? lalu.omzet - lalu.modal : undefined), perJam, titik, lalu };
}
