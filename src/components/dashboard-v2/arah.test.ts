import { expect, test } from "vitest";
import { jejakPromo, kesiapan } from "./arah";
import type { PromoPlan, Workspace } from "./kedai";

const NOW = 1_800_000_000_000;
const promo = { id: "p", offerId: "o", offerName: "Es Kopi Oat", targetQty: 50, priceIdr: 22_000, margin: { passes: true }, stock: { lines: [] }, draftIds: ["d"], createdAt: NOW } as unknown as PromoPlan;
const jual = (qty: number, x: object = {}) => ({ id: `s${qty}`, at: NOW + 1, baris: [{ qty }], promoId: "p", batal: false, ...x });
const kedai = (x: object) => ({ plans: [promo], drafts: [{ id: "d", planId: "p", status: "PENDING", items: [{ itemName: "Susu Oat" }], unsourced: [] }], purchaseOrders: [], sales: [], evaluations: [], items: [], offers: [], quotes: [], ...x }) as unknown as Workspace;
const keadaan = (w: Workspace) => jejakPromo(w, promo).langkah.map((l) => l.keadaan).join(" ");
const po = (datang: string) => ({ drafts: [{ id: "d", planId: "p", status: "EXECUTED", items: [], unsourced: [] }], purchaseOrders: [{ id: "x", draftId: "d", datang }] });

test("jejak promo mengikuti keputusan, kiriman, dan penjualan dari server", () => {
  expect(keadaan(kedai({}))).toBe("beres kini nanti nanti nanti");
  expect(keadaan(kedai({ drafts: [{ id: "d", status: "REJECTED", items: [], unsourced: [] }] }))).toBe("beres henti nanti nanti nanti");
  expect(jejakPromo(kedai(po("SEBAGIAN")), promo).langkah[2]).toMatchObject({ keadaan: "kini", isi: "Baru sebagian" });
  const w = kedai({ ...po("LENGKAP"), sales: [jual(2), jual(3, { batal: true }), jual(4, { promoId: null })] });
  expect(jejakPromo(w, promo).lanjut).toEqual({ jenis: "jual" });
  expect(jejakPromo(w, promo).langkah[3].isi).toBe("2 dari 50");
  expect(keadaan(kedai({ ...po("LENGKAP"), evaluations: [{ planId: "p", actualUnitsSold: 40 }] }))).toBe("beres beres beres beres beres");
});

test("jumlah terjual tidak ditebak kalau daftar transaksinya terpotong", () => {
  const w = kedai({ ...po("LENGKAP"), sales: Array.from({ length: 200 }, () => jual(1)) });
  expect(jejakPromo(w, promo).langkah[3]).toMatchObject({ isi: "Sedang dijual", keadaan: "kini" });
});

test("usaha baru mulai dari nol", () => expect(kesiapan(kedai({ plans: [] })).filter((x) => x.beres)).toEqual([]));
