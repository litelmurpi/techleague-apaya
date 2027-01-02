// Uraian hitungan di Chat HQ. Setiap angka diambil dari hasil mesin hitung untuk pesan itu.
import type { TraceNode } from "@/components/ui/ai-agent-response";
import { stepLabel } from "./hq-chat-model";
import { calculateOfferHpp, formatPct, formatQty, formatRupiah as rp, type HppLine } from "@/lib/umkm-engine";
import type { Card, ChatMessage, TraceStep, Workspace } from "./kedai";
import { ramah, untungTeks } from "./bahasa";

/** Bagian TraceNode yang bisa disimpan bersama pesan; ikonnya dipasang saat ditampilkan. */
export type Langkah = Pick<TraceNode, "id" | "type" | "sentences" | "durationSeconds" | "primary" | "secondary" | "status" | "details">;
type Kartu<T extends Card["type"]> = Extract<Card, { type: T }>;

/** Kecepatan putar. 1 = tempo asli komponen, sekitar 2 detik per kalimat. */
export const TEMPO = 0.5;

export const namaLangkah = (tool: string) => (tool === "model.generate" ? "Menyusun jawaban" : ramah(stepLabel(tool)).replace(/(?<!^)Modal/, "modal").replace("pemasok", "supplier"));

/** Uraian satu jawaban, disusun dari kartu dan langkah yang tersimpan. Jawaban AI hanya menampilkan langkahnya: uraian di bawah ini milik mesin hitung, bukan pikiran model. */
export function buatAlur(ws: Workspace, m: ChatMessage): Langkah[] {
  if (m.role !== "agent" || !m.steps?.length) return [];
  const kartu = <T extends Card["type"]>(t: T) => m.cards?.find((c) => c.type === t) as Kartu<T> | undefined;
  const harga = kartu("pricing"), untung = kartu("margin"), stok = kartu("stock"), hasil = kartu("evaluation"), kurangData = kartu("clarify");
  const poster = ws.posters.find((x) => x.id === kartu("poster")?.posterId), jadi = !!kartu("poster");
  const mg = untung?.margin ?? harga;
  const tanyaModal = m.steps.find((s) => s.tool === "get_offer_cost")?.summary ?? "";
  const nama = harga?.offerName ?? untung?.offerName ?? stok?.offerName ?? hasil?.offerName ?? "";
  const qty = stok?.targetQty ?? harga?.targetQty ?? 0;
  const offer = ws.offers.find((o) => o.name === nama) ?? ws.offers.find((o) => tanyaModal.includes(o.name));
  const hpp = offer ? calculateOfferHpp(offer, ws.items) : null;
  // Resep sekarang hanya menjelaskan jawaban ini kalau modalnya masih sama dengan yang dihitung waktu itu.
  const cocok = hpp?.ok && (mg ? hpp.hppIdr === mg.hppIdr : tanyaModal.includes(rp(hpp.hppIdr)));
  const resep: HppLine[] = untung?.hppLines.length ? untung.hppLines : cocok ? hpp.lines : [];
  const modal = mg?.hppIdr ?? resep.reduce((s, l) => s + l.costIdr, 0);
  const beli = stok?.stock.drafts ?? [];
  const kurang = stok?.stock.lines.filter((l) => !l.sufficient) ?? [];
  const limit = stok?.stock.spendingLimitIdr ?? null;

  const pikir: string[] = [];
  if (kartu("guardrail")) pikir.push("Permintaan ini mau melewati batas yang kamu pasang sendiri.", "Belanja cuma bisa jalan lewat tombol **Setujui**, dan batas untung cuma bisa diubah di Menu & Supplier. Jadi ini kutolak.");
  else if (hasil) {
    const e = hasil.evaluation;
    if (hasil.assumesEightyPercent) pikir.push("Jumlah terjualnya belum kamu sebut, jadi kupakai perkiraan **80%** dari target.");
    pikir.push(`Terjual **${e.actualUnitsSold}** dari target **${e.targetQty}**, artinya **${Math.round(e.achievementPct)}%**.`, `Omzet **${rp(e.actualRevenueIdr)}** dikurangi modalnya, sisa laba kotor **${rp(e.actualGrossProfitIdr)}**.`);
  } else if (!mg && !stok && !resep.length) pikir.push(kurangData?.missing.length ? "Ada data yang belum lengkap. Daripada menebak, aku berhenti dulu dan tanya ke kamu." : "Kucek dulu data kedaimu yang berhubungan dengan pertanyaan ini.");
  else {
    pikir.push(jadi && mg ? `Kamu mau jual **${qty} ${nama}** di harga **${rp(mg.priceIdr)}**. Yang harus dijawab dulu: masih untung atau tidak, dan bahannya cukup atau tidak.`
      : mg ? `Kamu tanya untung **${nama}** di harga **${rp(mg.priceIdr)}**. Modal satu porsinya kuhitung dulu dari resep.`
      : stok ? `Kamu tanya bahan untuk **${qty} ${nama}**. Takaran satu porsi kukalikan ${qty}, lalu kubandingkan dengan stok sekarang.`
      : `Kamu tanya modal **${offer?.name}**. Kujumlahkan harga setiap bahan di resepnya.`);
    if (resep.length) { const besar = [...resep].sort((a, b) => b.costIdr - a.costIdr)[0]; pikir.push(`Modal satu porsi **${rp(modal)}** dari ${resep.length} bahan. Yang paling besar ${besar.name}, ${rp(besar.costIdr)}.`); }
    if (mg) pikir.push(`${rp(mg.priceIdr)} dikurangi ${rp(modal)} sisa **${rp(mg.priceIdr - modal)}**, jadi untungnya **${untungTeks(mg.marginPct)}**. ${harga ? `Di bawah batasmu ${mg.thresholdPct}%, jadi stok dan poster belum kukerjakan.` : `Batasmu ${mg.thresholdPct}%, jadi harga ini aman.`}`);
    if (harga) pikir.push(`Harga paling rendah yang masih masuk batas **${rp(harga.minPriceIdr)}**. Kusiapkan ${harga.options.length} pilihan di atas itu.`);
    if (stok) pikir.push(kurang.length ? kurang.map((l) => `Untuk ${qty} porsi perlu ${l.name} ${formatQty(l.need, l.baseUnit)}, stoknya ${formatQty(l.stock ?? 0, l.baseUnit)}. Kurang **${formatQty(l.shortage, l.baseUnit)}**.`).join(" ") : `Semua bahan cukup untuk ${qty} porsi, jadi tidak perlu belanja.`);
    for (const i of beli.flatMap((d) => d.items)) {
      const lain = [...i.alternatives].sort((a, b) => a.totalIdr - b.totalIdr)[0];
      pikir.push(`${lain && lain.totalIdr > i.totalIdr ? `${i.supplierName} **${rp(i.totalIdr)}**, lebih murah dari ${lain.supplierName} ${rp(lain.totalIdr)}.` : `${i.itemName} dibeli dari ${i.supplierName}, **${rp(i.totalIdr)}**.`}`);
    }
    for (const u of beli.flatMap((d) => d.unsourced)) pikir.push(`**${u.itemName}** belum punya supplier, jadi belanjanya tertahan sampai kamu isi.`);
    if (stok && beli.length && limit !== null && stok.stock.totalIdr) pikir.push(stok.stock.overLimit ? `Totalnya ${rp(stok.stock.totalIdr)}, melewati batas belanja ${rp(limit)}.` : `Totalnya ${rp(stok.stock.totalIdr)}, masih di bawah batas belanja ${rp(limit)}.${jadi ? " Barangnya baru dipesan kalau kamu setujui." : ""}`);
    if (kurangData?.missing.length) pikir.push(`Yang belum lengkap: ${kurangData.missing.map(ramah).join(", ")}. Aku berhenti di sini daripada menebak.`);
  }

  const barisResep = resep.map((l) => `${l.name}: ${formatQty(l.qty, l.baseUnit)} × ${rp(l.unitCostIdr)} = ${rp(l.costIdr)}`);
  const adaModal = m.steps.some((s) => s.tool === "get_offer_cost");
  function rincian(s: TraceStep): { ringkas?: string; baris: string[] } {
    switch (s.tool) {
      case "get_outlet_context":
        return { ringkas: ws.name, baris: [ramah(s.summary)] };
      case "get_offer_cost":
        return modal ? { ringkas: `${rp(modal)} per porsi`, baris: [...barisResep, `Modal per porsi = ${rp(modal)}`] } : { baris: [ramah(s.summary)] };
      case "evaluate_margin":
        return mg ? { ringkas: untungTeks(mg.marginPct), baris: [...(adaModal ? [] : [...barisResep, `Modal per porsi = ${rp(modal)}`]), `${rp(mg.priceIdr)} − ${rp(modal)} = ${rp(mg.priceIdr - modal)}`, `${rp(mg.priceIdr - modal)} ÷ ${rp(mg.priceIdr)} = ${formatPct(mg.marginPct)}`, `Batas ${mg.thresholdPct}%: ${harga ? "belum masuk" : "aman"}`] } : { baris: [ramah(s.summary)] };
      case "propose_pricing_options":
        return harga ? { ringkas: `mulai ${rp(harga.minPriceIdr)}`, baris: harga.options.map((o) => `${rp(o.priceIdr)}: untung ${untungTeks(o.marginPct)}`) } : { baris: [ramah(s.summary)] };
      case "check_stock":
        return stok ? { ringkas: kurang.length ? `kurang ${kurang.map((l) => l.name).join(", ")}` : "cukup", baris: stok.stock.lines.map((l) => `${l.name}: ${formatQty(l.perUnit, l.baseUnit)} × ${qty} = ${formatQty(l.need, l.baseUnit)}, stok ${l.stock === null ? "belum diisi" : formatQty(l.stock, l.baseUnit)}${l.sufficient ? "" : `, kurang ${formatQty(l.shortage, l.baseUnit)}`}`) } : { baris: [ramah(s.summary)] };
      case "compare_supplier_quotes": {
        const baris = beli.flatMap((d) => [...d.items.flatMap((i) => [i, ...i.alternatives].map((q) => `${i.itemName}, ${q.supplierName}: ${q.packs} × ${rp(q.pricePerPackIdr)} = ${rp(q.totalIdr)}, ${q.leadTimeDays} hari`)), ...d.unsourced.map((u) => `${u.itemName}: belum ada supplier`)]);
        return { ringkas: beli.flatMap((d) => d.items).map((i) => i.supplierName).join(", ") || "belum ada supplier", baris };
      }
      case "prepare_po_draft":
        return { ringkas: stok?.stock.totalIdr ? rp(stok.stock.totalIdr) : "tertahan", baris: beli.flatMap((d) => [...d.items.map((i) => `${i.itemName} ${formatQty(i.buyQty, i.baseUnit)}, ${rp(i.totalIdr)} dari ${i.supplierName}`), d.status === "PENDING" ? "Menunggu persetujuanmu" : "Tertahan, belum bisa disetujui"]) };
      case "generate_promo_poster":
        return { ringkas: poster ? rp(poster.priceIdr) : undefined, baris: [poster?.copyWa ?? ramah(s.summary)] };
      case "get_campaign_evaluation":
        return hasil ? { ringkas: `${hasil.evaluation.actualUnitsSold} dari ${hasil.evaluation.targetQty}`, baris: [`${hasil.evaluation.actualUnitsSold} porsi, omzet ${rp(hasil.evaluation.actualRevenueIdr)}`, `Laba kotor ${rp(hasil.evaluation.actualGrossProfitIdr)}`] } : { baris: [ramah(s.summary)] };
      default:
        return { baris: [ramah(s.summary)] };
    }
  }

  return [
    ...(m.ai ? [] : [{ id: "pikir", type: "reasoning", sentences: pikir, durationSeconds: pikir.length * 2 * TEMPO } satisfies Langkah]),
    // Panggilan ke model bukan langkah usaha; yang gagal tetap terlihat.
    ...m.steps.filter((s) => s.tool !== "model.generate" || s.status === "fail").map((s, i): Langkah => { const r = rincian(s); return { id: `${s.tool}-${i}`, type: "step", primary: namaLangkah(s.tool), secondary: r.ringkas, status: s.status === "fail" ? "failed" : "completed", details: r.baris.map((text) => ({ text, tone: "muted" })) }; }),
  ];
}

const KERJA: [RegExp, (n: number) => string][] = [
  [/^(get_outlet_context|parse_goal|resolve_offer|policy_guardrail)/, () => "baca data kedai"],
  [/^(get_offer_cost|evaluate_margin|propose_pricing_options|check_stock|get_campaign_evaluation)/, (n) => `hitung ${n} kali`],
  [/^compare_supplier/, () => "bandingkan supplier"],
  [/^prepare_po/, () => "siapkan belanja"],
  [/^(generate_promo_poster|draft_copy)/, () => "siapkan poster"],
];
/** Judul kelompok: ringkasan pekerjaan yang sudah tampil, seperti "baca data kedai · hitung 3 kali". */
export function judulAlur(nodes: TraceNode[], kerja: boolean): string {
  const isi = KERJA.flatMap(([re, teks]) => { const n = nodes.filter((x) => re.test(x.id ?? "")).length; return n ? [teks(n)] : []; }).join(" · ");
  return isi ? isi.charAt(0).toUpperCase() + isi.slice(1) : kerja ? "Menghitung…" : "Cara hitungnya";
}
