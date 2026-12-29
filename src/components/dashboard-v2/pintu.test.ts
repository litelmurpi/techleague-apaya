// Pintu dashboard dijalankan lewat rute API yang sebenarnya, di atas PGlite. Yang diuji: alamat, isi kiriman, versi, dan apa yang tampil sesudahnya.
import { readdirSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createPgliteDb } from "@/db/pglite";

vi.mock("@/db", async (asli) => {
  const db = createPgliteDb();
  return { ...(await asli<object>()), getDb: () => db };
});
// `after` hanya ada di dalam permintaan Next.js; pekerjaan latar tidak diuji di sini.
vi.mock("next/server", async (asli) => ({ ...(await asli<object>()), after: () => {} }));

const AKAR = "src/app/api";
const rute = readdirSync(AKAR, { recursive: true, encoding: "utf8" }).map((f) => f.replaceAll("\\", "/")).filter((f) => f.endsWith("/route.ts")).map((f) => f.slice(0, -"/route.ts".length))
  .sort((a, b) => Number(a.includes("[")) - Number(b.includes("[")));
let cookie = "";
/** Semua permintaan yang dikirim, untuk memastikan akun Staf tidak meminta data Pemilik. */
const dikirim: string[] = [];
/** Alamat yang sengaja tidak dijawab dengan baik: status galat, atau "DIAM" untuk yang tidak pernah menjawab. */
const rusak = new Map<string, number | "DIAM">();

async function keRute(path: string, init: RequestInit = {}) {
  const url = new URL(path, "http://localhost"), alamat = url.pathname.replace("/api/", "");
  const cocok = rute.map((r) => ({ r, m: alamat.match(new RegExp(`^${r.replace("[id]", "([^/]+)")}$`)) })).find((x) => x.m);
  if (!cocok) return new Response(null, { status: 404 });
  dikirim.push(`${init.method ?? "GET"} ${url.pathname}`);
  const status = rusak.get(url.pathname);
  if (status === "DIAM") return new Promise<Response>(() => {});
  if (status) return Response.json({ error: { code: "INTERNAL", message: "Sedang gangguan." } }, { status });
  const modul = await import(/* @vite-ignore */ `/${AKAR}/${cocok.r}/route.ts`);
  const res: Response = await modul[init.method ?? "GET"](new Request(url, { ...init, headers: { ...(init.headers as Record<string, string>), cookie } }), { params: Promise.resolve({ id: cocok.m![1] }) });
  cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  return res;
}

const { pintu, kedaiKini } = await import("./pintu");
const { kini, mulai } = await import("./server");
const OK = { ok: true };
const bahan = (nama: string) => kedaiKini().items.find((b) => b.name === nama)!;
const menu = (nama: string) => kedaiKini().offers.find((o) => o.name === nama)!;

beforeAll(async () => {
  vi.stubGlobal("fetch", keRute);
  expect(await pintu.mulaiDemo()).toMatchObject(OK);
});

describe("Pemilik: dari chat sampai hasil promo", () => {
  it("menolak harga di bawah batas, lalu menyiapkan belanja setelah harga dipilih", async () => {
    const tanya = await pintu.chat("HQ", null, { teks: "Siapkan 50 Paket Wisuda harga Rp18.000" });
    const kartu = tanya.ok ? tanya.pesan.at(-1)!.cards!.find((c) => c.type === "pricing") : undefined;
    if (kartu?.type !== "pricing") throw new Error("tidak ada pilihan harga");
    expect(kedaiKini().drafts).toEqual([]);
    const { offerId, offerName, targetQty, budgetIdr } = kartu;
    const pilih = await pintu.chat("HQ", null, { harga: { offerId, offerName, targetQty, priceIdr: 22000, budgetIdr: budgetIdr ?? null } });
    expect(pilih).toMatchObject({ ok: true, ulang: false });
    expect(kedaiKini().drafts).toMatchObject([{ status: "PENDING", totalIdr: 240000 }]);
  });

  it("menghitung ulang, menyetujui sekali, dan menerima barang sesuai pesanan", async () => {
    const lama = kedaiKini().drafts[0].id;
    expect(await pintu.ubahBelanja(lama, { targetQty: 40 })).toMatchObject(OK);
    const d = kedaiKini().drafts.find((x) => x.status === "PENDING")!;
    expect(d.id).not.toBe(lama);
    expect(await pintu.setujui(d.id)).toMatchObject(OK);
    expect(await pintu.setujui(d.id)).toMatchObject(OK); // kunci yang sama: tidak jadi dua PO
    expect(kedaiKini().purchaseOrders).toMatchObject([{ datang: "BELUM" }]);

    const [p] = kedaiKini().pesanan, b = p.baris[0], stok = bahan(b.nama).stock!;
    expect(await pintu.terimaBarang({ pesanan: p, isi: { [b.itemId]: 1000 }, alasan: "" })).toMatchObject(OK);
    expect(bahan(b.nama).stock).toBe(stok + 1000);
    expect(kedaiKini().purchaseOrders[0].datang).toBe("SEBAGIAN");
    expect(await pintu.terimaBarang({ pesanan: p, isi: { [b.itemId]: b.sisa - 1000 }, alasan: "" })).toMatchObject(OK);
    expect(kedaiKini().purchaseOrders[0].datang).toBe("LENGKAP");
  });

  it("menjual promo di kasir, mencatat hasilnya, dan membatalkan transaksi dengan alasan", async () => {
    const [promo] = kedaiKini().promoKasir;
    expect(await pintu.jual([{ offerId: promo.offerId, qty: 2, harga: promo.priceIdr }], promo)).toMatchObject(OK);
    const plan = kedaiKini().plans.find((p) => p.id === promo.planId)!;
    expect(plan.posSales).toMatchObject({ units: 2 });
    expect(await pintu.catatHasil(plan.id, 2, "POS", plan.posSales!.ref)).toMatchObject(OK);
    expect(kedaiKini().evaluations).toMatchObject([{ actualUnitsSold: 2 }]);

    const jual = kedaiKini().sales.find((s) => s.promo)!, stok = bahan("Susu Oat").stock!;
    expect(await pintu.batalkanTransaksi(jual, "Salah pesan")).toMatchObject(OK);
    expect(kedaiKini().sales.find((s) => s.id === jual.id)).toMatchObject({ batal: true, alasanBatal: "Salah pesan" });
    expect(bahan("Susu Oat").stock).toBe(stok + 600);
  });

  it("menolak harga kasir yang sudah berbeda", async () => {
    const m = menu("Es Americano");
    expect(await pintu.jual([{ offerId: m.id, qty: 1, harga: m.priceIdr! - 1000 }])).toMatchObject({ ok: false });
  });

  it("menolak belanja dengan alasan", async () => {
    expect(await pintu.buatRencana(menu("Paket Wisuda").id, 100, 22000)).toMatchObject(OK);
    const d = kedaiKini().drafts.find((x) => x.status === "PENDING" || x.status === "BLOCKED")!;
    const r = await pintu.tolak(d.id, "Tunda dulu");
    expect(r).toMatchObject(OK);
    expect(kedaiKini().drafts.find((x) => x.id === d.id)).toMatchObject({ status: "REJECTED", rejectReason: "Tunda dulu" });
  });
});

describe("Pemilik: data usaha", () => {
  it("menambah dan mengubah bahan, supplier, menu, dan batas", async () => {
    expect(await pintu.tambahBahan({ name: "Madu", kind: "RAW_MATERIAL", baseUnit: "ml", unitCostIdr: 50, stock: 1000, isPerishable: false })).toMatchObject(OK);
    expect(await pintu.ubahBahan(bahan("Madu"), { name: "Madu Hutan", unitCostIdr: 60, isPerishable: false }, { jadi: 900, alasan: "Dihitung ulang" })).toMatchObject(OK);
    const madu = bahan("Madu Hutan");
    expect(madu).toMatchObject({ unitCostIdr: 60, stock: 900 });

    const isi = { itemId: madu.id, supplierName: "Manis Jaya", packSize: 500, packLabel: "Botol 500 ml", pricePerPackIdr: 30000, moqPacks: 1, leadTimeDays: 2, isActive: true };
    expect(await pintu.simpanSupplier(undefined, isi)).toMatchObject(OK);
    const q = kedaiKini().quotes.find((x) => x.itemId === madu.id)!;
    expect(await pintu.simpanSupplier(q, { ...isi, pricePerPackIdr: 32000 })).toMatchObject(OK);
    expect(kedaiKini().quotes.find((x) => x.id === q.id)).toMatchObject({ pricePerPackIdr: 32000 });

    const baru = { name: "Kopi Madu", priceIdr: 20000, isBundle: false, active: true, components: [{ itemId: madu.id, qty: 20, unit: "ml" as const }] };
    expect(await pintu.simpanMenu(undefined, baru)).toMatchObject(OK);
    const m = menu("Kopi Madu");
    expect(await pintu.simpanMenu(m, { ...baru, priceIdr: 21000 })).toMatchObject(OK);
    expect(await pintu.simpanMenu(m, { ...baru, priceIdr: 25000 })).toMatchObject({ ok: false, status: 409 }); // formulirnya sudah lama
    expect(menu("Kopi Madu").priceIdr).toBe(21000);

    expect(await pintu.simpanBatas({ ...kedaiKini().policy, marginThresholdPct: 40 })).toMatchObject(OK);
    expect(kedaiKini().policy).toMatchObject({ marginThresholdPct: 40 });
  });

  it("mematikan jadwal laporan dan menandai kabar terbaca", async () => {
    const [j] = kedaiKini().jadwal;
    expect(await pintu.aturLaporan(j, false)).toMatchObject(OK);
    expect(kedaiKini().jadwal.find((x) => x.id === j.id)).toMatchObject({ nyala: false, berikut: null });
    await pintu.buatTugas({ judul: "Bersihkan mesin" });
    if (kedaiKini().kabar.length) expect(await pintu.bacaKabar(Math.max(...kedaiKini().kabar.map((k) => k.at)))).toMatchObject(OK);
    expect(kedaiKini().kabar.some((k) => k.baru)).toBe(false);
  });
});

describe("Staf", () => {
  it("menyelesaikan tugas hitung stok tanpa pernah meminta data Pemilik, dan selisihnya diputuskan Pemilik", async () => {
    const id = bahan("Susu Segar").id;
    expect(await pintu.buatTugas({ judul: "Hitung Susu Segar", itemId: id })).toMatchObject(OK);
    dikirim.length = 0;
    expect(await pintu.gantiAkun("STAFF")).toMatchObject(OK);
    expect(kedaiKini()).toMatchObject({ quotes: [], drafts: [], plans: [], audit: [], laporan: [], kabar: [] });
    expect(bahan("Susu Segar").unitCostIdr).toBeNull();
    const t = kedaiKini().staffTasks.find((x) => x.itemId === id && !x.selesaiAt)!, stok = bahan("Susu Segar").stock!;
    expect(await pintu.selesaikanTugas(t, { catatan: "Sudah", hitung: { jumlah: stok - 500, unit: "ml" } })).toMatchObject(OK);
    expect(await pintu.chat("OPS", null, { teks: "Tugasku apa saja?" })).toMatchObject({ ok: false, status: 503 });
    expect(dikirim.filter((x) => /supplier|policy|drafts|audit|reports|automations|inbox|analytics|purchase-orders|GET \/api\/plans$/.test(x))).toEqual([]);

    expect(await pintu.gantiAkun("OWNER")).toMatchObject(OK);
    const selesai = kedaiKini().staffTasks.find((x) => x.id === t.id)!;
    expect(selesai.hasil).toBe("BEDA");
    expect(await pintu.samakanStok({ itemId: id, hitung: selesai.hitung!, tercatat: selesai.tercatat ?? null, alasan: "Sesuai hitungan staf" })).toMatchObject(OK);
    expect(bahan("Susu Segar").stock).toBe(stok - 500);
    expect(kedaiKini().staffTasks.find((x) => x.id === t.id)!.hasil).toBe("BERES");
  });
});

describe("usaha", () => {
  it("berpindah, membuat usaha sendiri, dan mereset tanpa mencampur data", async () => {
    expect(await pintu.pindahUsaha("kedai-kopi-pagi")).toMatchObject(OK);
    expect(kedaiKini()).toMatchObject({ name: "Kedai Kopi Pagi", drafts: [], evaluations: [] });
    expect(await pintu.buatUsaha({ name: "Kedai Uji", businessType: "FNB", marginThresholdPct: 30, spendingLimitIdr: null })).toMatchObject(OK);
    expect(kedaiKini()).toMatchObject({ name: "Kedai Uji", presetKey: "custom", items: [], offers: [] });
    expect(await pintu.pulihkanDemo()).toMatchObject(OK);
    expect(kedaiKini().presetKey).toBe("kedai-kopi-senja");
  });
});

describe("sumber yang gagal", () => {
  const siap = () => { const k = kini(); if (k.tahap !== "SIAP") throw new Error(k.tahap); return k; };
  /** Seperti membuka halaman dari awal: tidak ada isi lama yang bisa dipakai. */
  const bukaBaru = async () => { await pintu.gantiAkun("OWNER"); await pintu.gantiAkun("STAFF"); };

  it("kasir staf tetap terbuka dan bisa menjual saat riwayat chat gagal", async () => {
    rusak.set("/api/plans/chat", 503);
    await bukaBaru();
    expect(siap()).toMatchObject({ belum: ["chat"], sesi: { actor: { role: "STAFF" } } });
    expect(siap().gagal.get("chat")).toBe("Sedang gangguan.");
    const m = kedaiKini().offers.find((o) => o.active && o.priceIdr && (o.maxQty ?? 0) > 0)!;
    expect(await pintu.jual([{ offerId: m.id, qty: 1, harga: m.priceIdr! }])).toMatchObject(OK);
    expect(siap().gagal.has("chat")).toBe(true); // bacaan lain yang berhasil tidak menutupi galatnya
    dikirim.length = 0;
    expect(await pintu.chat("HQ", null, { teks: "Tugasku apa saja?" })).toMatchObject({ ok: false, status: 503, message: expect.stringContaining("belum dikirim") });
    expect(dikirim.filter((x) => x.startsWith("POST"))).toEqual([]);

    rusak.clear();
    await pintu.segarkanChat();
    expect(siap()).toMatchObject({ belum: [] });
    expect(siap().gagal.size).toBe(0);
  });

  it("kasir tidak menunggu riwayat chat yang tidak menjawab", async () => {
    rusak.set("/api/plans/chat", "DIAM");
    void mulai();
    void pintu.gantiAkun("OWNER");
    await vi.waitFor(() => { expect(siap().sesi.actor.role).toBe("OWNER"); expect(siap().belum).toEqual(["chat"]); }, 10_000);
    expect(siap().gagal.size).toBe(0); // masih dibaca, belum gagal
    rusak.clear();
    await pintu.segarkanChat();
    expect(siap().belum).toEqual([]);
  });

  it("menyebut data yang gagal, dan baru menutup semuanya kalau tidak ada yang terbaca", async () => {
    rusak.set("/api/suppliers", 500);
    await bukaBaru();
    await pintu.gantiAkun("OWNER");
    expect(siap()).toMatchObject({ belum: ["supplier"] });
    rusak.clear();
    await pintu.segarkanHalaman(["supplier"]);
    expect(siap().belum).toEqual([]);
    expect(kedaiKini().quotes.length).toBeGreaterThan(0);

    rusak.set("/api/suppliers", 500); // sudah pernah terbaca: isi lama tetap dipakai
    await pintu.segarkanHalaman(["supplier"]);
    expect([siap().belum, siap().gagal.has("supplier"), kedaiKini().quotes.length > 0]).toEqual([[], true, true]);

    for (const a of ["inventory", "inventory/movements", "inventory/receipts", "pos/promos", "pos/sales", "tasks", "plans/chat", "catalog"]) rusak.set(`/api/${a}`, 503);
    await pintu.gantiAkun("STAFF");
    expect(kini()).toEqual({ tahap: "GALAT", pesan: "Sedang gangguan." });
    rusak.clear();
    await mulai();
    expect(siap().belum).toEqual([]);
  });
});
