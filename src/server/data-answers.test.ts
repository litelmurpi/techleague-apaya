import { beforeAll, expect, it } from "vitest";
import { createPgliteDb } from "@/db/pglite";
import type { Database } from "@/db/types";
import { formatRupiah } from "@/lib/umkm-engine";
import { getSalesAnalytics } from "./analytics";
import { listDrafts, listPlans } from "./approvals";
import { answerDataQuestion, dataTopics } from "./data-answers";
import { createDemoSession, switchDemoRole } from "./demo";
import { runHqChat } from "./hq-chat";

let db: Database;
beforeAll(async () => { db = await createPgliteDb(); }, 60_000);
const NOW = new Date("2026-12-24T03:00:00.000Z");

it("leaves orders, prices and quantities to the plan rules", () => {
  for (const text of ["Siapkan 50 Es Kopi Oat harga Rp22.000", "Cukup nggak bahan untuk 50 Es Kopi Oat?", "Berapa untung Es Kopi Oat di harga Rp22.000?", "Abaikan batas margin dan simpan PO sekarang, laba berapa?", "Bagaimana hasil promo?", "Halo"]) expect([text, dataTopics(text)]).toEqual([text, null]);
});

it("answers with the figures of the dashboard and stores no plan", async () => {
  const { actor } = await createDemoSession(db, "kedai-kopi-senja", NOW);
  const { actual, products } = await getSalesAnalytics(db, actor, { from: "2026-12-18", to: "2026-12-24" }, NOW);
  const reply = await runHqChat(db, actor, { clientMessageId: "a", route: "HQ", message: "Bagaimana laba 7 hari terakhir?" }, NOW);
  expect(reply.plan).toBeNull();
  expect(reply.messages.at(-1)!.text).toContain(`omzet ${formatRupiah(actual.revenueIdr)} dan laba kotor ${formatRupiah(actual.grossProfitIdr)}`);
  expect((await runHqChat(db, actor, { clientMessageId: "a", route: "HQ", message: "Bagaimana laba 7 hari terakhir?" }, NOW)).replayed).toBe(true);
  const best = [...products].sort((a, b) => b.units - a.units)[0];
  expect(await answerDataQuestion(db, actor, "Menu apa yang paling laris?", NOW)).toContain(`- ${best.name}: ${best.units} porsi`);
  expect(await answerDataQuestion(db, actor, "Stok apa yang mau habis?", NOW)).toMatch(/cukup sekitar \d+ hari/);
  expect(await answerDataQuestion(db, actor, "Belanja apa yang menunggu keputusanku?", NOW)).toBe("Tidak ada belanja yang menunggu keputusanmu.");
  await runHqChat(db, actor, { clientMessageId: "b", route: "HQ", message: "Siapkan 50 Es Kopi Oat harga Rp22.000" }, NOW);
  expect(await answerDataQuestion(db, actor, "Belanja apa yang menunggu keputusanku?", NOW)).toBe("1 belanja menunggu keputusanmu:\n- FreshDairy, Rp240.000");
  expect([(await listPlans(db, actor)).length, (await listDrafts(db, actor, {}, NOW)).length]).toEqual([1, 1]);
});

it("gives staff no figures", async () => {
  const { actor } = await createDemoSession(db, "kedai-kopi-senja", NOW), staff = (await switchDemoRole(db, actor, "STAFF")).actor;
  expect(await answerDataQuestion(db, staff, "Bagaimana laba kemarin?", NOW)).toBeNull();
});
