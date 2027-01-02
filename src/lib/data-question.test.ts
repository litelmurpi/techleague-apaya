import { describe, expect, it } from "vitest";
import { readDataQuestion } from "./data-question";

const named = (...names: string[]) => names.map((name) => ({ name }));

describe("readDataQuestion", () => {
  const menu = named("Cokelat", "Kopi Susu Senja"), items = named("Cokelat", "Biji Kopi House Blend", "Susu Oat");
  const asked = (text: string) => readDataQuestion(text, "2026-12-28", menu, items).items.map((i) => i.name).sort();

  it("keeps an ingredient that a menu is also named after", () => {
    expect(asked("stok Cokelat dan biji kopi berapa")).toEqual(["Biji Kopi House Blend", "Cokelat"]);
    expect(asked("stok biji kopi dan cokelat berapa")).toEqual(["Biji Kopi House Blend", "Cokelat"]);
  });

  it("does not read an ingredient out of a menu's name, or out of the sales part", () => {
    expect(asked("stok untuk kopi susu senja")).toEqual([]);
    expect(asked("penjualan cokelat kemarin dan stok biji kopi berapa")).toEqual(["Biji Kopi House Blend"]);
  });
});
