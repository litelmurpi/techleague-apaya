import { describe, expect, it } from "vitest";
import { parseNumber, showNumber } from "./number-input";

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
