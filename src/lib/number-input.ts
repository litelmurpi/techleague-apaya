/**
 * Reads a number typed the Indonesian way: "3.800" is 3800 and "12,5" is 12.5. A plain "0.3" or "12.5" still works.
 * Empty is null (not filled in); anything unreadable is NaN, so a typo is never taken for an empty field.
 */
export function parseNumber(value: unknown): number | null {
  const s = String(value ?? "").trim().replace(/^rp\.?\s*/i, "");
  if (s === "") return null;
  if (/^[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/.test(s)) return Number(s.replaceAll(".", "").replace(",", "."));
  return /^\d+([.,]\d+)?$/.test(s) ? Number(s.replace(",", ".")) : NaN;
}

/** A quantity as it is stored, in its base unit. `formatQty` drops digits ("1,25 kg" for 1.255 g), which would hide a small edit. */
export const exactQty = (qty: number, unit: string) => `${qty.toLocaleString("id-ID", { maximumFractionDigits: 4 })} ${unit}`;

/** The form `parseNumber` reads back as the same number. */
export const showNumber = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value).replace(".", ","));
