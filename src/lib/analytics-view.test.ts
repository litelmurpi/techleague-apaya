import { describe, expect, it } from "vitest";
import { activeHours, axisTicks, changeOf, compactRupiah, periodLabel, rangeDates, revenueShares } from "./analytics-view";

describe("analytics view", () => {
  it("turns presets into WIB dates, also just after midnight WIB", () => {
    const now = Date.parse("2026-12-24T17:30:00Z"); // 00.30 WIB on the 25th
    expect(rangeDates("today", now)).toEqual({ from: "2026-12-25", to: "2026-12-25" });
    expect(rangeDates("yesterday", now)).toEqual({ from: "2026-12-24", to: "2026-12-24" });
    expect(rangeDates("7d", now)).toEqual({ from: "2026-12-19", to: "2026-12-25" });
    expect(rangeDates("30d", now)).toEqual({ from: "2026-11-26", to: "2026-12-25" });
  });

  it("never invents a percentage", () => {
    expect(changeOf(100, undefined)).toBeNull();
    expect(changeOf(100, 0)).toBeNull();
    expect(changeOf(null, 40, "poin")).toBeNull();
    expect(changeOf(100, 100)).toEqual({ direction: "flat", text: "0,0%" });
    expect(changeOf(112.5, 100)).toEqual({ direction: "up", text: "12,5%" });
    expect(changeOf(80, 100)).toEqual({ direction: "down", text: "20,0%" });
    expect(changeOf(31.8, 30.9, "poin")).toEqual({ direction: "up", text: "0,9 poin" });
  });

  it("folds small products together without losing revenue", () => {
    const product = (name: string, revenueIdr: number) => ({ offerId: name, name, revenueIdr, units: 1, cogsIdr: 0, grossProfitIdr: revenueIdr });
    const shares = revenueShares([product("c", 10), product("a", 50), product("d", 10), product("b", 30), product("gratis", 0)], 2);
    expect(shares).toEqual([
      { name: "a", revenueIdr: 50, share: 0.5 },
      { name: "b", revenueIdr: 30, share: 0.3 },
      { name: "2 menu lain", revenueIdr: 20, share: 0.2 },
    ]);
    expect(revenueShares([], 2)).toEqual([]);
  });

  it("draws only the hours around the sales", () => {
    const hour = (h: number, units: number) => ({ at: `2026-12-24T${String(h).padStart(2, "0")}`, sales: { units, revenueIdr: 0, cogsIdr: 0, grossProfitIdr: 0 }, previous: null });
    const day = Array.from({ length: 24 }, (_, h) => hour(h, h === 9 || h === 12 ? 1 : 0));
    expect(activeHours(day).map((p) => p.at.slice(11))).toEqual(["08", "09", "10", "11", "12", "13"]);
    expect(activeHours(day.map((p) => ({ ...p, sales: null })))).toEqual([]);
  });

  it("uses clean axis steps that cover the highest day", () => {
    expect(axisTicks(0)).toEqual([0]);
    expect(axisTicks(730_000)).toEqual([0, 200_000, 400_000, 600_000, 800_000]);
    expect(axisTicks(800_000).at(-1)).toBe(800_000);
    expect([0, 200_000, 1_011_400, 1_500_000].map(compactRupiah)).toEqual(["Rp0", "Rp200 rb", "Rp1,01 jt", "Rp1,5 jt"]);
    expect(periodLabel({ from: "2026-12-18", to: "2026-12-24" })).toBe("18 Des – 24 Des 2026");
  });
});
