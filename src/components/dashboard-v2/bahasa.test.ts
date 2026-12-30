import { expect, test } from "vitest";
import { pakaiDataOri } from "./data-ori";
import { createAutomation, emailRapi, nextAutomationSlot, parsePrompt, presetKedaiKopiSenja, runHq, runPlanFromChat, triggerAutomationNow, updateAutomation, upsertQuote, approveDraft, type Workspace } from "./mesin/workspace-model";
import { hasilRamah, jadwalTeks, ramah, tafsirTugas, waktuTeks } from "./bahasa";

const TEKNIS = /\b(HPP|PENDING|BLOCKED|STALE|EXECUTED|SUPERSEDED|CURRENT|guardrail|HITL|draf|PO|Orchestrator|margin|Diblokir)\b/i;
const now = Date.parse("2026-12-28T10:00:00+07:00");
const O = { role: "OWNER", now } as const;
const rencana = (w: Workspace, harga = 22000) => runPlanFromChat(w, { offerId: "paket-wisuda", targetQty: 50, priceIdr: harga, budgetIdr: null }, "a", O);

test("hasil tugas otomatis memakai bahasa sehari-hari", () => {
  const w = presetKedaiKopiSenja(now);
  const baru = triggerAutomationNow(w, "automation-stock", O);
  expect(hasilRamah(baru.run!)).toBe("Susu Oat tinggal 5 L, perlu 15 L. Belanjanya sudah disiapkan.");
  const terkait = triggerAutomationNow(rencana(w), "automation-stock", O);
  expect(hasilRamah(terkait.run!)).toBe("Susu Oat tinggal 5 L, perlu 15 L. Belanja untuk bahan ini sudah ada.");
  expect(hasilRamah(triggerAutomationNow(w, "automation-margin", O).run!)).toBe("Paket Wisuda masih untung 43% di harga Rp22.000. Tidak ada belanja yang menunggu.");
  expect(hasilRamah(triggerAutomationNow(rencana(w), "automation-reminder", O).run!)).toBe("1 belanja menunggu keputusanmu.");
  const sedikit = updateAutomation(w, "automation-stock", { ...w.automations[0], prompt: "Periksa stok untuk 10 Paket Wisuda harga Rp22.000." }, O).ws;
  expect(hasilRamah(triggerAutomationNow(sedikit, "automation-stock", O).run!)).toBe("Stok cukup untuk 10 Paket Wisuda.");
});

test("balasan chat tidak membawa istilah teknis", () => {
  const w = presetKedaiKopiSenja(now);
  const chat = [rencana(w), rencana(w, 18000), runHq(w, "Hitung 20 cup Matcha Latte harga Rp25.000.", "HQ", O), runHq(w, "Cek 50 Paket Wisuda harga Rp22.000", "OPS", O), runHq(w, "Cek 50 Paket Wisuda harga Rp22.000", "FINANCE", O), runHq(w, "Buat poster 50 Paket Wisuda harga Rp22.000", "CREATIVE", O)]
    .flatMap((x) => x.chat).filter((m) => m.role === "agent");
  for (const m of chat) for (const s of [m.text, ...(m.steps ?? []).map((x) => x.summary)]) expect(ramah(s)).not.toMatch(TEKNIS);
});

test("mengisi supplier membuka belanja yang tertahan", () => {
  let w = runPlanFromChat(presetKedaiKopiSenja(now), { offerId: "kopi-karamel", targetQty: 20, priceIdr: 18000, budgetIdr: null }, "a", O);
  expect(w.drafts.at(-1)!.status).toBe("BLOCKED");
  w = upsertQuote(w, { supplierId: "baru", supplierName: "Manis Jaya", itemId: "caramel", packSize: 500, packLabel: "Botol 500 ml", pricePerPackIdr: 30000, moqPacks: 1, leadTimeDays: 2, isActive: true }, O).ws;
  expect(w.drafts.at(-1)!.status).toBe("STALE");
});

test("tugas tulisan sendiri: hari pilihan, pengingat bebas, dan tebakan pekerjaan", () => {
  const input = { name: "Bayar sewa", cadence: "daily", time: "09:00", agent: "HQ", destination: "inbox", prompt: "Bayar sewa kios", days: [2, 6], note: true } as const;
  const { ws, result } = createAutomation(presetKedaiKopiSenja(now), { ...input, days: [...input.days] }, O);
  expect(result.ok).toBe(true);
  const job = ws.automations.at(-1)!;
  expect(waktuTeks(nextAutomationSlot(job, now)!, now)).toBe("besok jam 09.00"); // 29 Des 2026 = Selasa
  expect(jadwalTeks(job)).toBe("Setiap Selasa dan Sabtu");
  expect(hasilRamah(triggerAutomationNow(ws, job.id, O).run!)).toBe("Bayar sewa kios");
  expect(createAutomation(ws, { ...input, days: [] }, O).result.ok).toBe(false);
  expect(createAutomation(ws, { ...input, days: [7] }, O).result.ok).toBe(false);
  expect(["Cek stok susu tiap malam", "Matcha masih untung nggak", "Ingatkan belanja yang belum diputuskan", "Ingatkan aku pesan bahan bangunan", "Bersihkan mesin kopi"].map(tafsirTugas)).toEqual(["OPS", "FINANCE", "HQ", "CATATAN", "CATATAN"]);
});

test("waktu relatif mengikuti hari WIB", () => {
  expect(waktuTeks(Date.parse("2026-12-27T21:00:00+07:00"), now)).toBe("kemarin jam 21.00");
  expect(waktuTeks(Date.parse("2026-12-29T00:30:00+07:00"), now)).toBe("besok jam 00.30");
});

test("jumlah dikenali tepat sebelum nama menu", () => {
  const { offers } = presetKedaiKopiSenja(now);
  expect(parsePrompt("Siapkan 20 Matcha Latte harga Rp25.000", offers)).toMatchObject({ offerId: "matcha-latte", targetQty: 20, priceIdr: 25000 });
  expect(parsePrompt("Siapkan Matcha Latte harga Rp25.000", offers).targetQty).toBeNull();
});

test("PO tetap ditolak untuk Staf", () => {
  const w = rencana(presetKedaiKopiSenja(now));
  expect(approveDraft(w, w.drafts.at(-1)!.id, { role: "STAFF", idempotencyKey: "x", now }).result.status).toBe(403);
});

test("laporan penjualan menyiapkan email untuk alamat yang diisi", () => {
  const w = pakaiDataOri(presetKedaiKopiSenja(now), now);
  const laporan = { name: "Laporan pagi", cadence: "daily", time: "07:00", agent: "FINANCE", destination: "inbox", prompt: "Kirim laporan penjualan.", report: true, email: ["rina@kedai.id"] } as const;
  const { ws } = createAutomation(w, { ...laporan, email: [...laporan.email] }, O), job = ws.automations.at(-1)!;
  const { run } = triggerAutomationNow(ws, job.id, O);
  expect(hasilRamah(run!)).toMatch(/^Omzet kemarin Rp[\d.]+, laba kotor Rp[\d.]+, dari \d+ porsi/);
  expect(run!.email).toEqual({ ke: ["rina@kedai.id"], judul: "Laporan pagi, Kedai Kopi Senja" });
  expect(createAutomation(w, { ...laporan, email: ["bukan-email"] }, O).result.status).toBe(400);
  expect(createAutomation(w, { ...laporan, email: ["rina@kedai.id"] }, { role: "STAFF", now }).result.status).toBe(403);
});

test("alamat email dirapikan, tanpa kembar, dan dibatasi", () => {
  expect(emailRapi([" Rina@Kedai.id ", "rina@kedai.id", ""])).toEqual({ ok: true, email: ["rina@kedai.id"] });
  expect(emailRapi(["a@b"]).ok).toBe(false);
  expect(emailRapi(Array.from({ length: 6 }, (_, i) => `a${i}@kedai.id`)).ok).toBe(false);
});
