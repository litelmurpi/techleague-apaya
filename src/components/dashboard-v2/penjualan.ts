// Pembantu kasir dan rentang tanggal. Angka penjualannya sendiri selalu dari server.
import { normalizeQty } from "@/lib/umkm-engine";
import type { Workspace } from "./kedai";

export const HARI = 86_400_000, WIB = 7 * 3_600_000;
export const tgl = (ms: number) => new Date(ms + WIB).toISOString().slice(0, 10);
export type Keranjang = Record<string, number>;

/** Bahan yang terpakai untuk isi keranjang, dalam satuan dasar. */
export function pakaiBahan(ws: Pick<Workspace, "offers" | "items">, isi: Keranjang): Map<string, number> {
  const pakai = new Map<string, number>();
  for (const o of ws.offers) for (const c of isi[o.id] ? o.components : []) {
    const b = ws.items.find((x) => x.id === c.itemId);
    const q = b ? normalizeQty(c.qty, c.unit ?? b.baseUnit, b.baseUnit) : null;
    if (q?.ok) pakai.set(c.itemId, (pakai.get(c.itemId) ?? 0) + q.qty * isi[o.id]);
  }
  return pakai;
}

/** Berapa porsi lagi yang masih bisa dibuat setelah isi keranjang dikurangi dari stok. Server memeriksanya lagi saat transaksi disimpan. */
export function sisaPorsi(ws: Pick<Workspace, "offers" | "items">, offerId: string, isi: Keranjang): number {
  const sudah = pakaiBahan(ws, isi);
  const satu = [...pakaiBahan(ws, { [offerId]: 1 })];
  return satu.length ? Math.max(0, Math.min(...satu.map(([id, q]) => Math.floor(((ws.items.find((b) => b.id === id)?.stock ?? 0) - (sudah.get(id) ?? 0)) / q + 1e-9)))) : 0;
}

/** Pilihan cepat, atau rentang sendiri berbentuk "2026-12-01/2026-12-20". */
export type Periode = "hari" | "kemarin" | "7" | "30" | `${string}/${string}`;
export const PERIODE: { id: Periode; label: string; awal: string; banding: string }[] = [
  { id: "hari", label: "Hari ini", awal: "Hari ini", banding: "kemarin di jam yang sama" },
  { id: "kemarin", label: "Kemarin", awal: "Kemarin", banding: "hari sebelumnya" },
  { id: "7", label: "7 hari", awal: "7 hari terakhir", banding: "7 hari sebelumnya" },
  { id: "30", label: "30 hari", awal: "30 hari terakhir", banding: "30 hari sebelumnya" },
];
export const geser = (tanggal: string, hari: number) => new Date(Date.parse(tanggal) + hari * HARI).toISOString().slice(0, 10);
export function rentang(p: Periode, now: number): { dari: string; sampai: string } {
  const ini = tgl(now);
  const [dari, sampai] = p === "hari" ? [ini, ini] : p === "kemarin" ? [geser(ini, -1), geser(ini, -1)] : p === "7" ? [geser(ini, -6), ini] : p === "30" ? [geser(ini, -29), ini] : p.split("/");
  return { dari, sampai };
}
