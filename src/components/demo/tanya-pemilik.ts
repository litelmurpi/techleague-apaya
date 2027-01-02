// Pertanyaan data dari Pemilik: penjualan, stok, supplier, dan untung beberapa menu. Hanya membaca; rencana promo tetap ke mesin HQ.
// Bentuk jawabannya mengikuti catatan review PR 33: semua yang ditanya dijawab, yang tidak ada disebut, menu diberi nama, dan tanggal ditulis biasa.
// Saat tersambung, jawabannya datang dari agen lewat POST /api/chat.
import { STOCK_IS_NOW, STOCK_LABEL, UNKNOWN_PERIOD, isSalesPart, partsOf, readDataQuestion } from "@/lib/data-question";
import { calculateOfferHpp, evaluateMargin, formatRupiah } from "./mesin/umkm-engine";
import { parsePrompt, type AgentKey, type Workspace } from "./mesin/workspace-model";
import { cocokBahan, jawabStaf, keAlur, type Jawab } from "./asisten-staf";
import { untungTeks } from "./bahasa";
import { pantauan } from "./operasional";
import { ringkas, tgl } from "./penjualan";

const F_TGL = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "UTC" });
const tanggal = (t: string) => F_TGL.format(Date.parse(t));

function jualan(ws: Workspace, t: string, now: number): Jawab {
  const { period, menu } = readDataQuestion(t, tgl(now), ws.offers, []);
  if (!period) return { teks: UNKNOWN_PERIOD, pikir: ["Periode yang disebut belum bisa kuhitung, jadi tidak kuganti dengan periode lain."], langkah: [] };
  const nama = period.label, u = ringkas(ws, `${period.from}/${period.to}`, now), rentang = u.dari === u.sampai ? tanggal(u.dari) : `${tanggal(u.dari)} sampai ${tanggal(u.sampai)}`;
  const langkah = [{ id: "get_outlet_context", judul: "Baca penjualan", ringkas: rentang, baris: u.transaksi ? [`Omzet ${formatRupiah(u.omzet)}`, `Modal bahan ${formatRupiah(u.modal)}`, `Laba kotor ${formatRupiah(u.laba)}`] : ["Belum ada transaksi"] }];
  if (!u.transaksi) return { teks: `${nama} (${rentang}) belum ada penjualan yang tercatat.`, pikir: [`Kubaca transaksi **${rentang}**. Tidak ada yang tercatat.`], langkah };
  if (menu.length) {
    const baris = menu.map((o) => { const m = u.menu.find((x) => x.nama === o.name); return m ? `${o.name} terjual ${m.cup} porsi, omzet ${formatRupiah(m.omzet)} dan laba kotor ${formatRupiah(m.laba)}` : `${o.name} belum terjual`; });
    return { teks: baris.length === 1 ? `${nama} (${rentang}) ${baris[0]}.` : `${nama} (${rentang}):\n${baris.map((b) => `- ${b}`).join("\n")}`, pikir: [`Kujumlahkan penjualan **${menu.map((o) => o.name).join(", ")}** untuk **${rentang}**.`], langkah: [{ ...langkah[0], baris }] };
  }
  const laris = [...u.menu].sort((a, b) => b.cup - a.cup).slice(0, 3);
  const naik = u.naikOmzet === null || Math.abs(u.naikOmzet) < 0.005 ? "" : ` Omzetnya ${u.naikOmzet > 0 ? "naik" : "turun"} ${Math.round(Math.abs(u.naikOmzet) * 100)}% dari periode sebelumnya.`;
  return {
    teks: `${nama} (${rentang}) seluruh kedai: omzet ${formatRupiah(u.omzet)} dan laba kotor ${formatRupiah(u.laba)}, dari ${u.porsi.toLocaleString("id-ID")} porsi dan ${u.transaksi.toLocaleString("id-ID")} transaksi.${naik}${/\b(?:menu|laris|laku|favorit)\b/.test(t) ? `\n\nPaling laris:\n${laris.map((m) => `- ${m.nama}, ${m.cup} porsi`).join("\n")}` : ""}`,
    pikir: [`Kujumlahkan transaksi **${rentang}** yang tidak dibatalkan.`, `Omzet **${formatRupiah(u.omzet)}** dikurangi modal bahan **${formatRupiah(u.modal)}**, sisa laba kotor **${formatRupiah(u.laba)}**.`],
    langkah,
  };
}

function untungMenu(ws: Workspace, menu: Workspace["offers"]): Jawab {
  const baris = menu.map((o) => {
    const h = calculateOfferHpp(o, ws.items);
    if (!h.ok) return `${o.name}: belum bisa dihitung, data ${h.issues.map((i) => i.name).join(", ")} belum lengkap`;
    if (!o.priceIdr) return `${o.name}: modal ${formatRupiah(h.hppIdr)}, harga jualnya belum diisi`;
    const m = evaluateMargin(o.priceIdr, h.hppIdr, ws.policy.marginThresholdPct);
    return `${o.name}: untung ${untungTeks(m.marginPct)} di harga ${formatRupiah(o.priceIdr)}, modal ${formatRupiah(h.hppIdr)}${m.passes ? "" : ", di bawah batasmu"}`;
  });
  return { teks: `Batas untungmu ${untungTeks(ws.policy.marginThresholdPct)}.\n${baris.map((b) => `- ${b}`).join("\n")}`, pikir: [`Kuhitung modal per porsi dari resep **${menu.map((o) => o.name).join("** dan **")}**, lalu kubandingkan dengan harga jualnya.`], langkah: [{ id: "get_offer_cost", judul: "Hitung untung", ringkas: `${menu.length} menu`, baris }] };
}

function supplierBahan(ws: Workspace, t: string, now: number): Jawab {
  const stok = pantauan(ws, now), cocok = cocokBahan(stok, t), pilih = cocok.length ? cocok : stok.filter((s) => s.status === "HABIS" || s.status === "MENIPIS");
  if (!pilih.length) return { teks: "Sebut nama bahannya, misalnya: siapa supplier Susu Oat?", pikir: ["Bahannya belum disebut, dan tidak ada yang sedang menipis."], langkah: [] };
  const baris = pilih.map((s) => { const q = ws.quotes.filter((x) => x.isActive && x.itemId === s.itemId); return q.length ? `${s.nama}: ${q.map((x) => `${x.supplierName} ${formatRupiah(x.pricePerPackIdr)} per ${x.packLabel}, kirim ${x.leadTimeDays} hari`).join("; ")}` : `${s.nama}: belum punya supplier`; });
  return { teks: baris.length === 1 ? `Supplier ${baris[0]}.` : `Supplier:\n${baris.map((b) => `- ${b}`).join("\n")}`, pikir: [`Kubuka daftar supplier untuk **${pilih.map((s) => s.nama).join(", ")}**.`], langkah: [{ id: "compare_supplier_quotes", judul: "Baca supplier", ringkas: `${pilih.length} bahan`, baris }] };
}

/** null = bukan pertanyaan data, jadi diteruskan ke mesin rencana promo. */
export function jawabPemilik(ws: Workspace, teks: string, now: number): Jawab | null {
  const t = teks.toLowerCase().trim(), aktif = ws.offers.filter((o) => o.active !== false), minta = parsePrompt(teks, aktif);
  if (minta.injection || minta.ambiguousMoney || minta.targetQty || minta.priceIdr || minta.budgetIdr || minta.soldUnits !== null) return null;
  if (/^(?:tolong\s+)?(?:siapkan|buat(?:kan)?|rencanakan|jalankan|promo)\b|\b(?:promo|poster|evaluasi)\b/.test(t)) return null;
  const disebut = aktif.filter((o) => t.includes(o.name.toLowerCase()));
  const soalUntung = /\b(?:untung|margin|modal|hpp)(?:nya)?\b/.test(t);
  if (soalUntung && disebut.length > 1) return untungMenu(ws, disebut);
  const berkala = /\b(?:hari ini|kemarin|minggu|pekan|bulan|tahun|\d+ hari)\b/.test(t);
  const bagian: Jawab[] = [];
  const soalJual = /\b(?:omzet|omset|laba|penjualan|pendapatan|transaksi|laris|laku|favorit|terjual)(?:nya)?\b/.test(t);
  // "Laba Es Kopi Oat" tanpa periode menanyakan untung per porsi, jadi tetap dihitung dari resepnya.
  if (disebut.length ? soalJual && (berkala || !/\blaba/.test(t)) : soalJual || (soalUntung && berkala)) bagian.push(jualan(ws, t, now));
  const soalSupplier = /\b(?:supplier|pemasok)(?:nya)?\b/.test(t), potong = partsOf(t);
  const sisa = (potong.length > 1 ? potong.filter((p) => !isSalesPart(p)).join(" dan ") : t).replace(/\b(?:supplier|pemasok)(?:nya)?\b|\b(?:omzet|omset|laba|untung|modal|margin|hpp)(?:nya)?\b/g, " ");
  if (/\b(?:stok|stock|bahan|menipis|habis|kurang)(?:nya)?\b/.test(sisa)) {
    const stok = jawabStaf(ws, sisa, now), kepala = bagian.length ? STOCK_LABEL : readDataQuestion(t, tgl(now), ws.offers, ws.items).timed ? STOCK_IS_NOW : "";
    bagian.push(kepala ? { ...stok, teks: `${kepala}\n\n${stok.teks}` } : stok);
  }
  if (soalSupplier) bagian.push(supplierBahan(ws, t, now));
  if (bagian.length) return { teks: bagian.map((b) => b.teks).join("\n\n"), pikir: bagian.flatMap((b) => b.pikir), langkah: bagian.flatMap((b) => b.langkah) };
  if (!minta.offerId && !minta.ambiguousMenu && !soalUntung && !/\b(?:hitung|cek|periksa|harga|cukup|jual|batal\w*|setuju\w*|jangan)\b/.test(t)) return { teks: "Aku bisa bantu promo, penjualan, untung, stok, dan supplier. Coba tanya: berapa omzet kemarin?", pikir: ["Aku belum menangkap maksudnya, jadi kutunjukkan apa yang bisa kubantu."], langkah: [] };
  return null;
}

export function tanyaData(input: Workspace, teks: string, route: AgentKey, now: number): Workspace | null {
  const j = jawabPemilik(input, teks, now);
  if (!j) return null;
  const ws = structuredClone(input);
  ws.chat.push({ id: `msg-${++ws.seq}`, role: "user", route, text: teks.trim(), at: now });
  ws.chat.push({ id: `msg-${++ws.seq}`, role: "agent", route, text: j.teks, at: now, status: "COMPLETED", alur: keAlur(j) });
  return ws;
}
