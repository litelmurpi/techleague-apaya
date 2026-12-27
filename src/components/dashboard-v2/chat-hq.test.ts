import { describe, expect, it } from "vitest";
import { pilihHargaHq, rencanaTerbuka, tanyaHq } from "./chat-hq";
import { pakaiDataOri } from "./data-ori";
import { presetKedaiKopiSenja, presetTokoRitelKaryaLokal, type Card } from "./mesin/workspace-model";
import { jual } from "./penjualan";

const now = Date.parse("2026-12-28T10:00:00+07:00"), O = { role: "OWNER" as const, now };
const kedai = () => pakaiDataOri(presetKedaiKopiSenja(now), now);
const kartu = <T extends Card["type"]>(w: ReturnType<typeof kedai>, t: T) => w.chat.at(-1)!.cards?.find((c) => c.type === t) as Extract<Card, { type: T }> | undefined;

describe("rencana di chat", () => {
  it("menyimpan rencana pertama, tetapi bertanya sebelum mengganti yang masih terbuka", () => {
    const a = tanyaHq(kedai(), "Siapkan 50 Paket Wisuda harga Rp22.000", "HQ", O);
    expect(rencanaTerbuka(a, "paket-wisuda")).toMatchObject({ targetQty: 50, priceIdr: 22_000 });
    const b = tanyaHq(a, "Siapkan 55 Paket Wisuda harga Rp23.000", "HQ", O);
    expect(b.plans).toEqual(a.plans);
    expect(b.drafts).toEqual(a.drafts);
    expect(b.posters).toEqual(a.posters);
    const c = kartu(b, "replace")!;
    expect(c).toMatchObject({ targetQty: 55, priceIdr: 23_000, replaces: { targetQty: 50, priceIdr: 22_000 } });
    expect(b.chat.at(-1)!.steps!.map((s) => s.tool)).not.toContain("prepare_po_draft");
    const g = pilihHargaHq(b, c, O);
    expect(g.plans.map((p) => p.status)).toEqual(["SUPERSEDED", "AWAITING_APPROVAL"]);
    expect(g.drafts.filter((d) => d.status === "PENDING")).toHaveLength(1);
  });
  it("harga di bawah batas tidak menjatuhkan rencana yang sedang berjalan", () => {
    const a = tanyaHq(kedai(), "Siapkan 50 Paket Wisuda harga Rp22.000", "HQ", O);
    const b = tanyaHq(a, "Siapkan 50 Paket Wisuda harga Rp15.000", "HQ", O);
    expect(b.plans).toEqual(a.plans);
    expect(b.drafts.map((d) => d.status)).toEqual(["PENDING"]);
    expect(kartu(b, "pricing")!.replaces).toMatchObject({ targetQty: 50 });
  });
  it("meminta satu menu saat dua menu disebut, dan tidak menyimpan apa pun", () => {
    const w = kedai(), h = tanyaHq(w, "Siapkan 10 Vanilla Latte dan 20 Kopi Susu Senja harga Rp22.000", "HQ", O);
    expect(h.plans).toHaveLength(0);
    expect(h.chat.at(-1)!.status).toBe("AWAITING_INPUT");
    expect(kartu(h, "clarify")!.missing[0]).toMatch(/satu menu/i);
  });
});

it("produk Toko Ritel punya harga dan bisa dijual", () => {
  const w = presetTokoRitelKaryaLokal(now);
  expect(jual(w, { "bundling-kampus": 1 }, { role: "STAFF", now }).penjualan!.baris[0].hargaIdr).toBe(100_000);
});
