import { and, eq } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { createPgliteDb } from "@/db/pglite";
import { catalogOffers } from "@/db/schema";
import type { Database } from "@/db/types";
import { STOCK_IS_NOW, STOCK_LABEL, UNKNOWN_PERIOD, readDataQuestion } from "@/lib/data-question";
import { formatRupiah } from "@/lib/umkm-engine";
import { getSalesAnalytics } from "./analytics";
import { listDrafts, listPlans } from "./approvals";
import { answerDataQuestion, dataTopics } from "./data-answers";
import { createDemoSession, switchDemoPreset, switchDemoRole } from "./demo";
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

it("reads the period of the question and never swaps it for another one", () => {
  const period = (text: string) => { const p = readDataQuestion(text, "2026-12-24", [{ name: "Kopi Pagi" }], []).period; return p && [p.from, p.to]; };
  const cases: [string, [string, string] | null][] = [
    ["omzet", ["2026-12-18", "2026-12-24"]], ["selamat pagi, omzet hari ini?", ["2026-12-24", "2026-12-24"]], ["laba kemarin", ["2026-12-23", "2026-12-23"]],
    ["omzet minggu ini", ["2026-12-21", "2026-12-24"]], ["omzet minggu lalu", ["2026-12-14", "2026-12-20"]], ["omzet minggu kemarin", ["2026-12-14", "2026-12-20"]],
    ["laba bulan ini", ["2026-12-01", "2026-12-24"]], ["laba bulan lalu", ["2026-11-01", "2026-11-30"]], ["omzet tahun ini", ["2026-01-01", "2026-12-24"]], ["laba tahun lalu", ["2025-01-01", "2025-12-31"]],
    ["omzet 90 hari terakhir", ["2026-09-26", "2026-12-24"]], ["penjualan kopi pagi kemarin", ["2026-12-23", "2026-12-23"]],
    ["omzet 2 minggu terakhir", null], ["omzet tahun 2025", null], ["omzet 5 mei", null], ["omzet november", null], ["omzet hari senin", null], ["omzet hari minggu", null],
    ["omzet hari ini dan kemarin", null], ["omzet 3 hari lalu", null], ["omzet 400 hari terakhir", null], ["omzet 0 hari terakhir", null], ["omzet kuartal ini", null], ["omzet tadi malam", null],
  ];
  for (const [text, expected] of cases) expect([text, period(text)]).toEqual([text, expected]);
});

it("answers the period, the menu and the ingredient that were asked", async () => {
  const { actor } = await createDemoSession(db, "kedai-kopi-senja", NOW), ask = async (text: string) => (await answerDataQuestion(db, actor, text, NOW))!;
  const week = await getSalesAnalytics(db, actor, { from: "2026-12-14", to: "2026-12-20" }, NOW);
  expect(await ask("omzet minggu lalu")).toContain(`Minggu lalu (14 Des sampai 20 Des) seluruh kedai: omzet ${formatRupiah(week.actual.revenueIdr)}`);

  const quarter = await getSalesAnalytics(db, actor, { from: "2026-09-26", to: "2026-12-24" }, NOW), long = await ask("omzet 90 hari terakhir");
  expect(long).toContain(`90 hari terakhir (26 Sep sampai 24 Des) seluruh kedai: omzet ${formatRupiah(quarter.actual.revenueIdr)}`);
  expect(quarter.actual.observedDays).toBeLessThan(90);
  expect(long).toContain(`Catatan penjualan baru ada untuk ${quarter.actual.observedDays} dari 90 hari itu.`);
  expect(await ask("laba tahun lalu")).toBe("Tahun lalu (1 Jan sampai 31 Des) belum ada penjualan yang tercatat.");
  for (const text of ["omzet 2 minggu terakhir", "omzet tahun 2025", "penjualan hari senin"]) expect(await ask(text)).toBe(UNKNOWN_PERIOD);

  const now = await getSalesAnalytics(db, actor, { from: "2026-12-21", to: "2026-12-24" }, NOW), oat = now.products.find((p) => p.name === "Es Kopi Oat");
  const product = await ask("penjualan es kopi oat minggu ini");
  expect(product).toContain(oat ? `Es Kopi Oat terjual ${oat.units} porsi, omzet ${formatRupiah(oat.revenueIdr)}` : "Es Kopi Oat belum terjual");
  expect(product).not.toContain("seluruh kedai");

  const beans = await ask("stok biji kopi sisa berapa");
  expect(beans).toMatch(/^Biji Kopi[^\n]* sisa /);
  // Each name of a joined question is read on its own, in any order.
  for (const text of ["stok susu dan biji kopi berapa", "stok biji kopi, susu berapa", "sisa stok susu sama biji kopi"]) {
    const both = await ask(text);
    expect([text, both]).toEqual([text, expect.stringMatching(/^- Biji Kopi[^\n]* sisa /m)]);
    expect([text, both]).toEqual([text, expect.stringMatching(/^- Susu[^\n]* sisa /m)]);
  }
  expect(await ask("omzet kopi susu kemarin dan stok biji kopi berapa")).not.toMatch(/^- Susu/m);
  expect(beans).not.toMatch(/Sirup|Susu/);
  expect((await ask("stok susu berapa")).split("\n").slice(1).every((line) => line.includes("Susu"))).toBe(true);
  expect(await ask("stok keju sisa berapa")).toMatch(/^Stok bahan:\n(- .+\n?){3,}$/);
});

it("keeps an inactive menu that was asked, and never gives the stock of now as that of another time", async () => {
  const { actor } = await createDemoSession(db, "kedai-kopi-senja", NOW), ask = async (text: string) => (await answerDataQuestion(db, actor, text, NOW))!;
  await db.insert(catalogOffers).values({ outletId: actor.outletId, name: "Kopi Tubruk", isActive: false });
  expect(await ask("penjualan kopi tubruk minggu lalu")).toBe("Minggu lalu (14 Des sampai 20 Des) Kopi Tubruk belum terjual, dan menu ini sedang nonaktif.");
  const [sold] = (await getSalesAnalytics(db, actor, { from: "2026-12-14", to: "2026-12-20" }, NOW)).products;
  await db.update(catalogOffers).set({ isActive: false }).where(and(eq(catalogOffers.outletId, actor.outletId), eq(catalogOffers.name, sold.name)));
  expect(await ask(`penjualan ${sold.name} minggu lalu`)).toContain(`${sold.name} terjual ${sold.units} porsi`);

  const now = await ask("stok biji kopi sisa berapa");
  expect(now).not.toContain(STOCK_IS_NOW);
  expect(await ask("stok biji kopi hari ini berapa")).toBe(now);
  for (const text of ["stok biji kopi kemarin berapa", "sisa stok biji kopi minggu lalu", "stok biji kopi berapa 3 hari lalu", "sisa stok biji kopi 7 hari terakhir"]) expect([text, await ask(text)]).toEqual([text, `${STOCK_IS_NOW}\n\n${now}`]);
  expect(await ask("stok apa yang habis kemarin")).toContain(STOCK_IS_NOW);
  const both = await ask("omzet kemarin dan stok biji kopi berapa");
  expect(both).toContain("Kemarin (23 Des)");
  expect(both).toContain(`${STOCK_LABEL}\n\n${now}`); // the time belongs to the sales
  expect(await ask("omzet hari ini dan stok biji kopi kemarin berapa")).toBe(`${UNKNOWN_PERIOD}\n\n${STOCK_LABEL}\n\n${now}`);
});

it("tells an owner with an account to leave it before opening a demo", async () => {
  const { actor } = await createDemoSession(db, "kedai-kopi-senja", NOW);
  await expect(switchDemoPreset(db, { ...actor, isDemo: false }, "kedai-kopi-senja", NOW)).rejects.toThrow("Keluar dulu dari dashboard");
});
