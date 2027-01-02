// Asisten Staf: menjawab stok, porsi, promo aktif, dan tugas. Modal, untung, dan supplier tidak pernah ikut dibaca di sini.
import { partsOf } from "@/lib/data-question";
import { formatQty, formatRupiah } from "./mesin/umkm-engine";
import { parsePrompt, type Workspace } from "./mesin/workspace-model";
import type { Langkah } from "./alur";
import { TEMPO } from "./alur";
import { pantauan, type StokBahan } from "./operasional";
import { pakaiBahan, promoAktif, sisaPorsi } from "./penjualan";

export type Jawab = { teks: string; pikir: string[]; langkah: { id: string; judul: string; ringkas?: string; baris: string[] }[] };

/** "susu dan biji kopi" dibaca satu per satu, supaya nama yang lebih panjang tidak menang sendiri. */
export const cocokBahan = (stok: StokBahan[], teks: string) => [...new Set(partsOf(teks).flatMap((bagian) => cocokSatu(stok, bagian)))];

/** Bahan yang disebut dalam kalimat. Kata umum seperti "sirup" hanya menentukan kalau tidak ada yang lebih jelas. */
function cocokSatu(stok: StokBahan[], teks: string): StokBahan[] {
  const kata = teks.toLowerCase().match(/[a-z]{3,}/g) ?? [], umum = ["stok", "bahan", "cup", "sirup", "bubuk"];
  const nilai = (n: string) => { const isi = n.toLowerCase().split(/\W+/); return kata.filter((k) => isi.includes(k)).reduce((s, k) => s + (umum.includes(k) ? 0.4 : 1), 0); };
  const tertinggi = Math.max(0, ...stok.map((s) => nilai(s.nama)));
  return tertinggi >= 0.4 ? stok.filter((s) => nilai(s.nama) === tertinggi) : [];
}

export function jawabStaf(ws: Workspace, teks: string, now: number): Jawab {
  const t = teks.toLowerCase();
  if (/\b(omzet|laba|untung|modal|margin|hpp|supplier|pemasok|anggaran|gaji)\b/.test(t)) return { teks: "Itu bagian Pemilik. Aku bisa bantu soal stok, porsi, promo aktif, dan tugasmu.", pikir: ["Pertanyaan ini soal keuangan atau supplier. Akses Staf tidak sampai ke sana, jadi tidak kubuka."], langkah: [] };
  if (/tugas|kerjaan|kerjakan/.test(t)) {
    const buka = (ws.staffTasks ?? []).filter((x) => !x.selesaiAt);
    return { teks: buka.length ? `Ada ${buka.length} tugas:\n${buka.map((x) => `- ${x.judul}`).join("\n")}` : "Tidak ada tugas yang menunggu.", pikir: [`Kubaca daftar tugas yang belum selesai. Ada **${buka.length}**.`], langkah: [{ id: "tugas", judul: "Baca tugas", ringkas: `${buka.length} terbuka`, baris: buka.length ? buka.map((x) => x.judul) : ["Kosong"] }] };
  }
  if (/promo|diskon/.test(t)) {
    const p = promoAktif(ws).filter((x) => x.sisa > 0);
    return { teks: p.length ? `Promo yang jalan:\n${p.map((x) => `- ${x.plan.offerName} ${formatRupiah(x.plan.priceIdr)}, sisa ${x.sisa} porsi`).join("\n")}\nPilih promonya di Kasir saat memasukkan pesanan.` : "Belum ada promo yang aktif.", pikir: [`Promo aktif kalau bahannya sudah siap dan targetnya belum habis. Sekarang ada **${p.length}**.`], langkah: [{ id: "promo", judul: "Baca promo aktif", ringkas: `${p.length} promo`, baris: p.length ? p.map((x) => `${x.plan.offerName}: target ${x.plan.targetQty}, sisa ${x.sisa}`) : ["Kosong"] }] };
  }
  const aktif = ws.offers.filter((o) => o.active !== false);
  const minta = parsePrompt(teks, aktif);
  // "stok susu oat" menanyakan bahan, bukan Kopi Susu: nama menu harus utuh, atau jelas soal porsi tanpa menyebut nama bahan.
  const utuh = aktif.some((o) => t.includes(o.name.toLowerCase()));
  const soalPorsi = !!minta.targetQty || /porsi|bikin|buat|cukup/.test(t);
  const menu = utuh || (soalPorsi && !ws.items.some((b) => t.includes(b.name.toLowerCase()))) ? aktif.find((o) => o.id === minta.offerId) : undefined;
  if (menu) {
    const maks = sisaPorsi(ws, menu.id, {}), qty = minta.targetQty;
    const baris = [...pakaiBahan(ws, { [menu.id]: qty ?? 1 })].map(([id, q]) => { const b = ws.items.find((x) => x.id === id)!; return { b, q, kurang: q - (b.stock ?? 0) }; });
    const kurang = baris.filter((x) => x.kurang > 0);
    return {
      teks: qty ? (kurang.length ? `Belum cukup untuk ${qty} ${menu.name}. Kurang ${kurang.map((x) => `${x.b.name} ${formatQty(x.kurang, x.b.baseUnit)}`).join(" dan ")}. Sekarang bisa ${maks} porsi.` : `Cukup. Bahan untuk ${qty} ${menu.name} ada, paling banyak bisa ${maks} porsi.`) : `Sekarang bisa buat ${maks} porsi ${menu.name}.`,
      pikir: [qty ? `Kamu tanya bahan untuk **${qty} ${menu.name}**. Takaran satu porsi kukalikan ${qty}, lalu kubandingkan dengan stok.` : `Kucari berapa porsi **${menu.name}** yang bisa dibuat dari stok sekarang.`, kurang.length && qty ? `Yang kurang: ${kurang.map((x) => `**${x.b.name}**`).join(", ")}.` : `Bahan yang paling cepat habis menentukan batasnya: **${maks} porsi**.`],
      langkah: [{ id: "check_stock", judul: "Cek stok", ringkas: `bisa ${maks} porsi`, baris: baris.map((x) => `${x.b.name}: perlu ${formatQty(x.q, x.b.baseUnit)}, stok ${x.b.stock === null ? "belum dihitung" : formatQty(x.b.stock, x.b.baseUnit)}`) }],
    };
  }
  const stok = pantauan(ws, now);
  const cocok = cocokBahan(stok, t);
  const rendah = stok.filter((s) => s.status === "HABIS" || s.status === "MENIPIS");
  const pilih = cocok.length ? cocok : /stok|bahan|habis|menipis|kurang|cek|periksa/.test(t) ? rendah : null;
  if (!pilih) return { teks: "Aku bisa bantu soal stok, porsi, promo aktif, dan tugasmu. Coba tanya: cukup nggak bahan untuk 10 Kopi Susu Senja?", pikir: ["Aku belum menangkap maksudnya, jadi kutunjukkan apa yang bisa kubantu."], langkah: [] };
  const kata1 = (s: (typeof stok)[number]) => `${s.nama} ${s.status === "HABIS" ? "habis" : s.stok === null ? "belum dihitung" : `sisa ${formatQty(s.stok, s.unit)}`}${s.stok && s.hariLagi !== null ? `, cukup sekitar ${Math.floor(s.hariLagi)} hari` : ""}`;
  return {
    teks: pilih.length ? pilih.length === 1 ? `${kata1(pilih[0])}.` : pilih.map((s) => `- ${kata1(s)}`).join("\n") : "Semua bahan masih aman.",
    pikir: [cocok.length ? `Kamu tanya **${cocok.map((s) => s.nama).join(", ")}**. Kubaca stoknya, lalu kubagi dengan pemakaian rata-rata 7 hari terakhir.` : `Kucek ${stok.length} bahan dan kubandingkan dengan pemakaian 7 hari terakhir. Yang habis atau menipis ada **${rendah.length}**.`],
    langkah: [{ id: "check_stock", judul: "Baca stok", ringkas: cocok.length ? undefined : `${rendah.length} perlu diperhatikan`, baris: (pilih.length ? pilih : stok.slice(0, 4)).map(kata1) }],
  };
}

export const keAlur = (j: Jawab): Langkah[] => [
  { id: "pikir", type: "reasoning", sentences: j.pikir, durationSeconds: j.pikir.length * 2 * TEMPO },
  ...j.langkah.map((l): Langkah => ({ id: l.id, type: "step", primary: l.judul, secondary: l.ringkas, status: "completed", details: l.baris.map((text) => ({ text, tone: "muted" })) })),
];

/** Menambahkan pertanyaan dan jawaban ke utas Staf. Utasnya terpisah dari percakapan Pemilik. */
export function tanyaAsisten(input: Workspace, teks: string, now: number): Workspace {
  const ws = structuredClone(input);
  const j = jawabStaf(ws, teks, now);
  ws.chat.push({ id: `msg-${++ws.seq}`, role: "user", route: "OPS", text: teks, at: now, staf: true });
  ws.chat.push({ id: `msg-${++ws.seq}`, role: "agent", route: "OPS", text: j.teks, at: now, status: "COMPLETED", alur: keAlur(j), staf: true });
  return ws;
}
