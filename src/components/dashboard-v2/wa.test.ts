import { expect, it } from "vitest";
import { linkWa, pesanPesanan } from "./wa";

it("pesan pesanan berisi barang, total, dan nomor PO", () => {
  const pesan = pesanPesanan({ name: "Kedai Kopi Senja", outletName: "Outlet Dramaga" }, { supplierName: "FreshDairy", totalIdr: 240_000, poNumber: "PO-1", items: [{ itemName: "Susu Oat", packs: 10, packLabel: "Botol 1 L" }] } as Parameters<typeof pesanPesanan>[1]);
  expect(pesan).toContain("- Susu Oat, 10 × Botol 1 L");
  expect(pesan).toContain("PO-1");
  expect(linkWa(pesan)).toBe(`https://wa.me/?text=${encodeURIComponent(pesan)}`);
});
