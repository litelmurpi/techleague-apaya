import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { PresetKey } from "@/db/presets";
import { catalogOffers, inventorySnapshots, saleLines, sales, stockMovements, stockOperations } from "@/db/schema";
import type { Executor } from "@/db/types";
import { calculateOfferHpp, type HppLine } from "@/lib/umkm-engine";
import { loadOutletData } from "./outlet-data";
import { usageOf } from "./pos";
import { round4, type MovementKind } from "./stock";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WIB = 7 * HOUR;
const DAYS = 35;

type Operation = { day: number; hour: number; kind: "RECEIPT" | "ADJUSTMENT"; item: string; delta: number; reason: string };
type History = {
  menu: { name: string; weekday: number; weekend: number; lastDay?: number }[];
  operations: Operation[];
  /** First sale of the day and the hours it stays open after that; the opening count is a good hour earlier. */
  opens: number;
  hours: number;
  voided: { day: number; index: number; reason: string };
};

// Five synthetic weeks per coffee shop: enough closed days for a demand pattern. Day 0 is 35 days ago, day 34 is yesterday; hours are WIB.
const SENJA_MENU: History["menu"] = [
  { name: "Kopi Susu Senja", weekday: 7, weekend: 11 },
  { name: "Es Teh Melati", weekday: 5, weekend: 8 },
  { name: "Es Americano", weekday: 4, weekend: 5 },
  { name: "Es Kopi Gula Aren", weekday: 4, weekend: 5 },
  { name: "Vanilla Latte", weekday: 3, weekend: 4 },
  { name: "Oat Latte Gula Aren", weekday: 3, weekend: 4 },
  { name: "Caramel Oat Latte", weekday: 2, weekend: 2, lastDay: 30 }, // the syrup runs out, hence stock 0 today
];
/** The deliveries of each of the first three weeks; the last two are written out below. */
const SENJA_WEEKLY: Operation[] = [
  { day: 1, hour: 7.6, kind: "RECEIPT", item: "Susu Segar", delta: 6_000, reason: "Belanja FreshDairy, 6 botol 1L" },
  { day: 2, hour: 7.5, kind: "RECEIPT", item: "Cup Dingin & Tutup", delta: 200, reason: "Belanja KemasJaya, 4 slop" },
  { day: 3, hour: 7.5, kind: "RECEIPT", item: "Susu Oat", delta: 7_000, reason: "Belanja FreshDairy, 7 botol 1L" },
  { day: 4, hour: 7.4, kind: "RECEIPT", item: "Biji Kopi House Blend", delta: 2_000, reason: "Belanja KopiSupply, 2 kantong 1kg" },
  { day: 5, hour: 7.5, kind: "RECEIPT", item: "Susu Segar", delta: 5_000, reason: "Belanja FreshDairy, 5 botol 1L" },
];
const SENJA_OPERATIONS: Operation[] = [
  ...[0, 7, 14].flatMap((week) => SENJA_WEEKLY.map((o) => ({ ...o, day: week + o.day }))),
  { day: 22, hour: 7.6, kind: "RECEIPT", item: "Susu Segar", delta: 6_000, reason: "Belanja FreshDairy, 6 botol 1L" },
  { day: 23, hour: 7.5, kind: "RECEIPT", item: "Cup Dingin & Tutup", delta: 150, reason: "Belanja KemasJaya, 3 slop" },
  { day: 24, hour: 7.5, kind: "RECEIPT", item: "Susu Oat", delta: 5_000, reason: "Belanja FreshDairy, 5 botol 1L" },
  { day: 25, hour: 7.4, kind: "RECEIPT", item: "Biji Kopi House Blend", delta: 2_000, reason: "Belanja KopiSupply, 2 kantong 1kg" },
  { day: 26, hour: 7.5, kind: "RECEIPT", item: "Susu Segar", delta: 6_000, reason: "Belanja FreshDairy, 6 botol 1L" },
  { day: 29, hour: 7.5, kind: "RECEIPT", item: "Susu Segar", delta: 6_000, reason: "Belanja FreshDairy, 6 botol 1L" },
  { day: 30, hour: 7.5, kind: "RECEIPT", item: "Biji Kopi House Blend", delta: 2_000, reason: "Belanja KopiSupply, 2 kantong 1kg" },
  { day: 31, hour: 7.6, kind: "RECEIPT", item: "Susu Oat", delta: 5_000, reason: "Belanja FreshDairy, 5 botol 1L" },
  { day: 32, hour: 7.4, kind: "RECEIPT", item: "Susu Segar", delta: 6_000, reason: "Belanja FreshDairy, 6 botol 1L" },
  { day: 32, hour: 15.2, kind: "RECEIPT", item: "Cup Dingin & Tutup", delta: 100, reason: "Belanja KemasJaya, 2 slop" },
  { day: 33, hour: 10.7, kind: "ADJUSTMENT", item: "Susu Segar", delta: -350, reason: "Susu tumpah saat steaming" },
  { day: 34, hour: 21, kind: "ADJUSTMENT", item: "Gula Cair", delta: -60, reason: "Selisih hitung fisik tutup toko" },
];
const BASKET = [1, 2, 1, 3, 1, 2]; // cups per transaction, repeating

/** Kedai Kopi Pagi sells to commuters, so weekdays are the busy days, and it closes in the afternoon. The beans of PRD §8 are what the last week left. */
const PAGI_WEEKLY: Operation[] = [
  { day: 0, hour: 5.8, kind: "RECEIPT", item: "Biji Kopi", delta: 1_000, reason: "Belanja Grosir Biji Nusa, 1 kantong 1kg" },
  { day: 2, hour: 5.6, kind: "RECEIPT", item: "Es Batu", delta: 12_000, reason: "Es kristal 12 kg" },
  { day: 2, hour: 5.8, kind: "RECEIPT", item: "Biji Kopi", delta: 1_000, reason: "Belanja Grosir Biji Nusa, 1 kantong 1kg" },
  { day: 3, hour: 5.9, kind: "RECEIPT", item: "Susu UHT", delta: 6_000, reason: "Belanja Susu Lembah, 6 kotak 1L" },
  { day: 4, hour: 5.7, kind: "RECEIPT", item: "Croissant", delta: 24, reason: "Belanja Dapur Roti Fajar, 2 boks" },
  { day: 5, hour: 15.5, kind: "RECEIPT", item: "Cup & Kemasan", delta: 100, reason: "Belanja Kemas Pagi, 2 slop" },
];
const PAGI: History = {
  menu: [
    { name: "Americano Regular", weekday: 6, weekend: 3 },
    { name: "Kopi Susu Aren", weekday: 5, weekend: 4 },
    { name: "Croissant Mentega", weekday: 4, weekend: 3 },
    { name: "Cappuccino", weekday: 3, weekend: 2 },
    { name: "Americano Large", weekday: 3, weekend: 1 },
    { name: "Paket Sarapan", weekday: 3, weekend: 1 },
    { name: "Cokelat Susu", weekday: 2, weekend: 3 },
  ],
  operations: [
    ...[0, 7, 14, 21, 28].flatMap((week) => PAGI_WEEKLY.map((o) => ({ ...o, day: week + o.day }))),
    { day: 29, hour: 5.7, kind: "RECEIPT", item: "Croissant", delta: 12, reason: "Belanja Dapur Roti Fajar, 1 boks" },
    ...[1, 8, 15, 22].map((day): Operation => ({ day, hour: 5.7, kind: "RECEIPT", item: "Croissant", delta: 24, reason: "Belanja Dapur Roti Fajar, 2 boks" })),
    ...[6, 13, 20].map((day): Operation => ({ day, hour: 5.9, kind: "RECEIPT", item: "Susu UHT", delta: 6_000, reason: "Belanja Susu Lembah, 6 kotak 1L" })),
    ...[1, 14, 27].map((day): Operation => ({ day, hour: 15.4, kind: "RECEIPT", item: "Air Mineral", delta: 19_000, reason: "Isi ulang galon 19 L" })),
    { day: 30, hour: 9.4, kind: "ADJUSTMENT", item: "Croissant", delta: -2, reason: "Croissant penyok, tidak dijual" },
    { day: 33, hour: 15.6, kind: "ADJUSTMENT", item: "Susu UHT", delta: -200, reason: "Sisa kotak susu dibuang" },
  ],
  opens: 6.5,
  hours: 8,
  voided: { day: 32, index: 3, reason: "Pelanggan salah ukuran cup" },
};

const HISTORIES: Partial<Record<PresetKey, History>> = {
  "kedai-kopi-senja": { menu: SENJA_MENU, operations: SENJA_OPERATIONS, opens: 8.2, hours: 12, voided: { day: 31, index: 4, reason: "Pelanggan ganti pesanan" } },
  "kedai-kopi-pagi": PAGI,
};

type Step = { at: number; kind: MovementKind; deltas: Map<string, number>; saleId?: string; operationId?: string; actorId: string };

const chunked = <T,>(rows: T[], size = 200) => Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));

/**
 * Gives a fresh demo outlet a believable past: opening count, deliveries, sales, waste and one void.
 * Movements are derived from the recipes, and the opening count is worked out backwards, so the ledger ends exactly
 * at the preset's stock (PRD §8). No outbox events are written: nothing here is news for the automations.
 */
export async function seedDemoHistory(
  ex: Executor,
  demo: { outletId: string; ownerId: string; staffId: string },
  presetKey: PresetKey,
  now: Date
): Promise<void> {
  const history = HISTORIES[presetKey];
  if (!history) return;
  const { outletId, ownerId, staffId } = demo;
  const data = await loadOutletData(ex, outletId);
  const offers = await ex.select().from(catalogOffers).where(eq(catalogOffers.outletId, outletId));
  const itemId = (name: string) => data.items.find((i) => i.name === name)!.id;
  const today = Math.floor((now.getTime() + WIB) / DAY) * DAY - WIB; // 00.00 WIB
  const at = (day: number, hour: number) => today + (day - DAYS) * DAY + Math.round(hour * 3600) * 1000;

  const steps: Step[] = [];
  const saleRows: (typeof sales.$inferInsert)[] = [];
  const lineRows: (typeof saleLines.$inferInsert)[] = [];
  const operationRows: (typeof stockOperations.$inferInsert)[] = [];

  for (let day = 0; day < DAYS; day++) {
    const weekday = new Date(at(day, 12) + WIB).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const cups = history.menu.flatMap((m, i) => {
      if (m.lastDay !== undefined && day > m.lastDay) return [];
      const wobble = m.lastDay === undefined ? ((day * 2 + i + 1) % 3) - 1 : 0;
      const count = (weekend ? m.weekend : m.weekday) + wobble;
      return Array.from({ length: count }, (_, n) => ({ name: m.name, slot: (n + (i + 1) / 8) / count }));
    }).sort((a, b) => a.slot - b.slot);

    const baskets: string[][] = [];
    for (let i = 0; i < cups.length; ) {
      const size = BASKET[baskets.length % BASKET.length];
      baskets.push(cups.slice(i, i + size).map((c) => c.name));
      i += size;
    }

    baskets.forEach((basket, index) => {
      const lines = [...new Set(basket)].map((name) => {
        const offer = offers.find((o) => o.name === name)!;
        const hpp = calculateOfferHpp(data.offers.find((o) => o.id === offer.id)!, data.items);
        if (!hpp.ok || offer.priceIdr === null) throw new Error(`Demo history: ${name} cannot be sold`);
        return { offer, priceIdr: offer.priceIdr, qty: basket.filter((n) => n === name).length, hppIdr: hpp.hppIdr, recipe: hpp.lines as HppLine[] };
      });
      const id = randomUUID();
      const soldAt = at(day, history.opens + (history.hours * index) / baskets.length + ((index * 7) % 5) / 20);
      const voided = day === history.voided.day && index === history.voided.index;
      const voidedAt = soldAt + 4 * 60_000;
      saleRows.push({
        id,
        outletId,
        cashierId: staffId,
        status: voided ? "VOIDED" : "COMMITTED",
        version: voided ? 2 : 1,
        totalIdr: lines.reduce((s, l) => s + l.priceIdr * l.qty, 0),
        totalHppIdr: lines.reduce((s, l) => s + l.hppIdr * l.qty, 0),
        idempotencyKey: `demo-history-${id}`,
        requestHash: "demo-history",
        isSynthetic: true,
        createdAt: new Date(soldAt),
        ...(voided ? { voidedAt: new Date(voidedAt), voidedBy: ownerId, voidReason: history.voided.reason } : {}),
      });
      lines.forEach((l, i) =>
        lineRows.push({
          saleId: id,
          offerId: l.offer.id,
          lineNo: i + 1,
          offerName: l.offer.name,
          offerVersion: l.offer.offerVersion,
          qty: l.qty,
          unitPriceIdr: l.priceIdr,
          lineTotalIdr: l.priceIdr * l.qty,
          unitHppIdr: l.hppIdr,
          recipeJson: l.recipe,
        })
      );
      const used = usageOf(lines);
      steps.push({ at: soldAt, kind: "SALE", saleId: id, actorId: staffId, deltas: new Map([...used].map(([k, v]) => [k, -v])) });
      if (voided) steps.push({ at: voidedAt, kind: "VOID", saleId: id, actorId: ownerId, deltas: used });
    });
  }

  const operation = (kind: "RECEIPT" | "ADJUSTMENT", time: number, reason: string, deltas: Map<string, number>) => {
    const id = randomUUID();
    operationRows.push({ id, outletId, kind, reason, idempotencyKey: `demo-history-${id}`, requestHash: "demo-history", createdBy: ownerId, createdAt: new Date(time) });
    steps.push({ at: time, kind, operationId: id, actorId: ownerId, deltas });
  };
  for (const o of history.operations) operation(o.kind, at(o.day, o.hour), o.reason, new Map([[itemId(o.item), o.delta]]));

  // Opening count = today's stock minus everything that happened since.
  const opening = new Map<string, number>();
  for (const item of data.items) {
    const net = steps.reduce((s, step) => s + (step.deltas.get(item.id) ?? 0), 0);
    const start = round4((item.stock ?? 0) - net);
    if (start > 0) opening.set(item.id, start);
  }
  operation("ADJUSTMENT", at(0, history.opens - 1.2), "Stok awal hasil hitung fisik", opening);

  steps.sort((a, b) => a.at - b.at);
  const balance = new Map<string, { qty: number; count: number; at: number }>();
  const movementRows: (typeof stockMovements.$inferInsert)[] = [];
  for (const step of steps) {
    for (const [id, delta] of step.deltas) {
      const before = balance.get(id) ?? { qty: 0, count: 0, at: 0 };
      const after = { qty: round4(before.qty + delta), count: before.count + 1, at: step.at };
      balance.set(id, after);
      movementRows.push({
        outletId,
        inventoryItemId: id,
        kind: step.kind,
        deltaBaseUnit: delta.toFixed(4),
        balanceAfter: after.qty.toFixed(4),
        saleId: step.saleId ?? null,
        operationId: step.operationId ?? null,
        actorId: step.actorId,
        createdAt: new Date(step.at),
      });
    }
  }

  await ex.insert(sales).values(saleRows);
  for (const rows of chunked(lineRows)) await ex.insert(saleLines).values(rows);
  await ex.insert(stockOperations).values(operationRows);
  for (const rows of chunked(movementRows)) await ex.insert(stockMovements).values(rows);
  for (const [id, last] of balance) {
    await ex
      .update(inventorySnapshots)
      .set({ version: last.count + 1, updatedAt: new Date(last.at) })
      .where(eq(inventorySnapshots.inventoryItemId, id));
  }
}
