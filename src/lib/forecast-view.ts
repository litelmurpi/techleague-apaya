import type { BaseUnit } from "./umkm-engine";

// What GET /api/forecasts returns (API-CONTRACT §2.26). Expected sales, never recorded ones.

export type ForecastHorizonKey = "1d" | "3d" | "7d";
/** BASELINE = calculated from the outlet's own recent days. UNAVAILABLE = see `unavailableReason`; the lists are empty. */
export type ForecastStatus = "BASELINE" | "UNAVAILABLE";
export type MenuForecast = {
  id: string;
  entityId: string;
  name: string;
  unit: "pcs";
  model: string;
  points: { date: string; value: number }[];
  units: number;
  /** Sold on as many closed days just before the forecast. */
  previousUnits: number;
};
export type IngredientForecast = {
  itemId: string;
  name: string;
  unit: BaseUnit;
  /** For the forecast sales that are still to come; what was sold today has left the stock already. */
  need: number;
  /** Ordered with an approved PO and not received yet. */
  incoming: number;
  /** null = never counted, so `shortage` is unknown (null) too. */
  stock: number | null;
  shortage: number | null;
  hasSupplier: boolean;
  /** An open purchase draft that already has this ingredient. */
  openDraftId: string | null;
};
export type Forecast = {
  asOf: string;
  sourceKind: "forecast";
  inputSourceKind: "actual" | "synthetic" | null;
  status: ForecastStatus;
  /** TOO_FEW_DAYS = fewer than `minDays` recorded days. NO_RECENT_SALES = enough days, but none of the last seven closed ones. */
  unavailableReason: "TOO_FEW_DAYS" | "NO_RECENT_SALES" | null;
  horizon: ForecastHorizonKey;
  /** Last closed day that was used; the forecast starts the day after. */
  cutoff: string;
  period: { from: string; to: string; timezone: string };
  observedDays: number;
  minDays: number;
  coverage: number;
  totals: { units: number; revenueIdr: number };
  daily: { date: string; units: number }[];
  items: MenuForecast[];
  ingredients: IngredientForecast[];
  nextCursor: null;
};
