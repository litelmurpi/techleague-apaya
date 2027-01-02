import { expect, test } from "vitest";
import { presetKedaiKopiSenja, upsertQuote } from "./mesin/workspace-model";
import { linkWa, nomorSupplier, nomorWa } from "./wa";

const now = Date.parse("2026-12-28T10:00:00+07:00"), O = { role: "OWNER" as const, now };

test("nomor Indonesia dibaca ke bentuk internasional", () => {
  for (const x of ["0812 3456 7890", "+62 812-3456-7890", "6281234567890", "81234567890"]) expect(nomorWa(x)).toBe("6281234567890");
  for (const x of ["", "123", "nomor saya", "0812345678901234567"]) expect(nomorWa(x)).toBeNull();
});

test("pesan tidak bisa menambah parameter lain ke tautan", () => {
  const u = new URL(linkWa("Halo & pesan #1?\nBaris dua", "6281234567890"));
  expect([u.host, u.pathname, u.searchParams.get("text"), [...u.searchParams].length]).toEqual(["wa.me", "/6281234567890", "Halo & pesan #1?\nBaris dua", 1]);
});

test("nomor supplier berlaku untuk semua barangnya dan tidak membuat belanja jadi basi", () => {
  const w = presetKedaiKopiSenja(now), q = w.quotes.find((x) => x.supplierName === "FreshDairy")!;
  const a = upsertQuote(w, { ...q, whatsapp: "6281234567890" }, O).ws;
  const b = upsertQuote(a, { ...q, id: undefined, itemId: "susu", whatsapp: undefined }, O).ws;
  expect(b.quotes.filter((x) => x.supplierName === "FreshDairy").every((x) => x.whatsapp === "6281234567890")).toBe(true);
  expect(nomorSupplier(b, "freshdairy")).toBe("6281234567890");
  expect(nomorSupplier(upsertQuote(b, { ...q, whatsapp: undefined }, O).ws, "FreshDairy")).toBeUndefined();
});
