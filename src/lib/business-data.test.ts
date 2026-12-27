import { describe, expect, it } from "vitest";
import { mergeBusinessData, type BusinessData } from "./business-data";
import { parseNumber, showNumber } from "./number-input";
import { presetKedaiKopiSenja, runHq } from "./workspace-model";

describe("numbers typed in a form", () => {
  it("reads Indonesian and plain notation, and never takes a typo for an empty field", () => {
    const cases: [string, number | null][] = [["", null], ["  ", null], ["0", 0], ["3800", 3800], ["3.800", 3800], ["1.250.000", 1_250_000], ["Rp 22.000", 22_000], ["1.250,5", 1250.5], ["12,5", 12.5], ["12.5", 12.5], ["0.300", 0.3], ["0,3", 0.3]];
    for (const [text, value] of cases) expect(parseNumber(text), text).toBe(value);
    for (const text of ["abc", "-5", "1,2,3", "12.34.5", "5 kg", "1e5", ","]) expect(parseNumber(text), text).toBeNaN();
  });

  it("shows stored numbers in a form that reads back the same", () => {
    for (const n of [0, 24, 3800, 12.5, 0.0625, 1.125, 1_250_000]) expect(parseNumber(showNumber(n))).toBe(n);
    expect(showNumber(null)).toBe("");
  });
});

describe("server data in the browser workspace", () => {
  const data: BusinessData = {
    items: [{ id: "i1", name: "Susu Oat", kind: "RAW_MATERIAL", baseUnit: "ml", unitCostIdr: 26, stock: 900, isPerishable: true, version: 2, stockVersion: 7 }],
    offers: [
      { id: "o1", name: "Paket Wisuda", isBundle: true, priceIdr: 20_000, active: true, version: 3, components: [{ itemId: "i1", qty: 300, unit: "ml" }] },
      { id: "o2", name: "Menu Lama", isBundle: false, priceIdr: null, active: false, version: 1, components: [{ itemId: "i1", qty: 1 }] },
    ],
    quotes: [],
    policy: { marginThresholdPct: 40, spendingLimitIdr: null, version: 2 },
  };

  it("replaces the preset figures, leaves out inactive menus and keeps plans on their menu item", () => {
    const simulated = runHq(presetKedaiKopiSenja(0), "Siapkan 50 Paket Wisuda harga Rp22.000.", "HQ", { role: "OWNER", now: 0 });
    const ws = mergeBusinessData(simulated, data, 1);
    expect(ws.policy).toEqual({ marginThresholdPct: 40, spendingLimitIdr: null });
    expect(ws.offers.map((o) => o.name)).toEqual(["Paket Wisuda"]);
    expect(ws.items).toHaveLength(1);
    expect(ws.plans[0].offerId).toBe("o1");
    expect(ws.drafts[0].status).toBe("STALE"); // the simulated draft was computed from other figures
    expect(simulated.drafts[0].status).toBe("PENDING");
  });
});
