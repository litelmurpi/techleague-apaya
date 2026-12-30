import { expect, test } from "vitest";
import { approveDraft, createCustomWorkspace, presetKedaiKopiSenja, recordEvaluation, reviseDraft, runHq, updatePolicy, type Workspace } from "./mesin/workspace-model";
import { jejakPromo, kerjaAgen, kesiapan, porsiMuat } from "./arah";
import { pakaiDataOri } from "./data-ori";
import { terimaBarang } from "./operasional";
import { jual } from "./penjualan";

const now = Date.parse("2026-12-28T10:00:00+07:00"), O = { role: "OWNER" as const, now }, S = { role: "STAFF" as const, now };
const kedai = () => pakaiDataOri(presetKedaiKopiSenja(now), now);
const keadaan = (w: Workspace) => jejakPromo(w, w.plans.at(-1)!).langkah.map((l) => l.keadaan).join(" ");
const lanjut = (w: Workspace) => jejakPromo(w, w.plans.at(-1)!).lanjut?.jenis;

test("jejak promo mengikuti catatan dari harga sampai hasil", () => {
  let w = runHq(kedai(), "Siapkan 50 Paket Wisuda harga Rp22.000", "HQ", O);
  expect([keadaan(w), lanjut(w)]).toEqual(["beres kini nanti nanti nanti", "tinjau"]);
  w = approveDraft(w, w.plans.at(-1)!.draftIds[0], { ...O, idempotencyKey: "a" }).ws;
  expect([keadaan(w), lanjut(w)]).toEqual(["beres beres kini nanti nanti", "pesan"]);
  w = terimaBarang(w, { poId: w.purchaseOrders[0].id, isi: { oat: 10_000 }, alasan: "lengkap" }, S).ws;
  expect([keadaan(w), lanjut(w)]).toEqual(["beres beres beres kini nanti", "jual"]);
  const p = w.plans.at(-1)!;
  w = jual(w, { "paket-wisuda": 2 }, { ...S, planId: p.id }).ws;
  expect(jejakPromo(w, p).langkah[3].isi).toBe("2 dari 50");
  w = recordEvaluation(w, p.id, 40, O).ws;
  expect([keadaan(w), lanjut(w)]).toEqual(["beres beres beres beres beres", "lagi"]);
});

test("bahan yang cukup melewati belanja dan barang datang", () => {
  const w = runHq(kedai(), "Siapkan 10 Paket Wisuda harga Rp22.000", "HQ", O);
  expect([keadaan(w), lanjut(w)]).toEqual(["beres beres beres kini nanti", "jual"]);
});

test("usaha baru mulai dari nol, kedai yang jalan tinggal promo", () => {
  const baru = createCustomWorkspace({ name: "Kopi Coba", businessType: "FNB", marginThresholdPct: 35, spendingLimitIdr: null }, "ws-custom-1", now);
  expect(kesiapan(baru).filter((x) => x.beres)).toEqual([]);
  expect(kesiapan(kedai()).filter((x) => !x.beres).map((x) => x.id)).toEqual(["promo"]);
});

test("hemat hanya dihitung dari belanja yang disetujui", () => {
  let w = runHq(kedai(), "Siapkan 50 Paket Wisuda harga Rp22.000", "HQ", O);
  expect(kerjaAgen(w, now).hemat).toBe(0);
  w = approveDraft(w, w.plans.at(-1)!.draftIds[0], { ...O, idempotencyKey: "a" }).ws;
  expect(kerjaAgen(w, now).hemat).toBe(20_000);
  expect(kerjaAgen(w, now + 8 * 86_400_000).hemat).toBe(0);
});

test("porsi yang disarankan memang yang terbanyak dan masuk batas", () => {
  const a = updatePolicy(kedai(), { spendingLimitIdr: 200_000 }, O).ws;
  const w = runHq(a, "Siapkan 50 Paket Wisuda harga Rp22.000", "HQ", O), d = w.drafts.at(-1)!;
  expect(d.status).toBe("BLOCKED");
  expect(porsiMuat(w, d)).toBe(43);
  const cek = (targetQty: number) => reviseDraft(w, d.id, { ...O, revision: { targetQty } }).ws.drafts.at(-1)!.status;
  expect([cek(43), cek(44)]).toEqual(["PENDING", "BLOCKED"]);
});
