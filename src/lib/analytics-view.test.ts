import { describe, expect, it } from "vitest";
import { activeHours, periodLabel } from "./analytics-view";

describe("analytics view", () => {
  it("draws only the hours around the sales", () => {
    const hour = (h: number, units: number) => ({ at: `2026-12-24T${String(h).padStart(2, "0")}`, sales: { units, revenueIdr: 0, cogsIdr: 0, grossProfitIdr: 0, transactions: units }, previous: null });
    const day = Array.from({ length: 24 }, (_, h) => hour(h, h === 9 || h === 12 ? 1 : 0));
    expect(activeHours(day).map((p) => p.at.slice(11))).toEqual(["08", "09", "10", "11", "12", "13"]);
    expect(activeHours(day.map((p) => ({ ...p, sales: null })))).toEqual([]);
  });

  it("writes the year once in a period", () => {
    expect(periodLabel({ from: "2026-12-18", to: "2026-12-24" })).toBe("18 Des – 24 Des 2026");
  });
});
