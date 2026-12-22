import { randomUUID } from "node:crypto";
import { z } from "zod";
import { normalizeQty } from "../umkm-engine";
import { parseScopedFixture } from "./context";
import type { AgentRole } from "./models";

const dayMs = 86_400_000;
const dateSchema = z.iso.date();
const quantity = z.number().finite().nonnegative();
const id = z.string().min(1);
export const forecastHorizonSchema = z.union([z.literal(1), z.literal(3), z.literal(7)]);
export const forecastModelKindSchema = z.enum(["timesfm_2_5", "seasonal_naive_7d", "moving_average_7d", "last_value", "ridge_linear"]);
export const dailySeriesPointSchema = z.strictObject({ date: dateSchema, qty: quantity, isClosedDay: z.boolean().optional() });
const identity = {
  workspaceId: id, outletId: id, entityType: z.enum(["offer", "item"]), entityId: id,
  unit: id, actualCutoff: dateSchema, horizon: forecastHorizonSchema,
};
export const forecastRequestSchema = z.strictObject({
  ...identity, series: z.array(dailySeriesPointSchema), sourceKind: z.enum(["actual", "synthetic"]),
  preferredModel: forecastModelKindSchema.optional(),
}).refine(({ series, actualCutoff }) =>
  new Set(series.map(p => p.date)).size === series.length && series.every(p => p.date <= actualCutoff),
  "Duplicate dates or observations after cutoff");

const predictionSchema = z.strictObject({ date: dateSchema, point: quantity, lower: quantity.optional(), upper: quantity.optional() })
  .refine(p => (p.lower === undefined || p.lower <= p.point) && (p.upper === undefined || p.upper >= p.point));
const backtestSchema = z.strictObject({ method: forecastModelKindSchema, splits: z.number().int().positive(), mae: quantity, bias: z.number().finite() });
export const forecastArtifactSchema = z.strictObject({
  ...identity, forecastId: id, modelUsed: forecastModelKindSchema, fallbackReason: id.optional(),
  status: z.enum(["COMPLETED", "INSUFFICIENT_DATA", "UNAVAILABLE"]), sourceKind: z.literal("forecast"),
  inputSourceKind: z.enum(["actual", "synthetic"]),
  coverage: z.strictObject({ observedDays: z.number().int().nonnegative(), expectedDays: z.number().int().nonnegative(),
    missingDays: z.number().int().nonnegative(), ratio: z.number().min(0).max(1) }),
  predictions: z.array(predictionSchema), backtest: backtestSchema.optional(),
}).refine(a => a.coverage.observedDays + a.coverage.missingDays === a.coverage.expectedDays &&
  a.coverage.ratio === (a.coverage.expectedDays ? a.coverage.observedDays / a.coverage.expectedDays : 0) &&
  (a.status === "COMPLETED" ? a.coverage.observedDays >= 7 && a.predictions.length === a.horizon &&
    a.predictions.every((p, i) => p.date === offset(a.actualCutoff, i + 1)) : a.predictions.length === 0));

export type ForecastHorizon = z.infer<typeof forecastHorizonSchema>;
export type ForecastModelKind = z.infer<typeof forecastModelKindSchema>;
export type DailySeriesPoint = z.infer<typeof dailySeriesPointSchema>;
export type ForecastRequest = z.infer<typeof forecastRequestSchema>;
export type ForecastArtifact = z.infer<typeof forecastArtifactSchema>;
type Prediction = z.infer<typeof predictionSchema>;
type Baseline = Exclude<ForecastModelKind, "timesfm_2_5">;
const baselines = ["last_value", "moving_average_7d", "seasonal_naive_7d", "ridge_linear"] as const;
const offset = (date: string, days: number) => new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
const mean = (values: number[]) => values.reduce((sum, value) => sum + value / values.length, 0);
const ordered = (series: DailySeriesPoint[]) => [...series].sort((a, b) => a.date.localeCompare(b.date));

// Solve the five-coefficient ridge normal equations with an unpenalized intercept.
function ridgeCoefficients(rows: number[][], targets: number[]) {
  const n = 5;
  const matrix = Array.from({ length: n }, (_, i) => Array.from({ length: n + 1 }, (_, j) =>
    rows.reduce((sum, row, k) => sum + row[i] * (j === n ? targets[k] : row[j]), 0) + (i === j && i !== 0 ? 1 : 0)));
  for (let i = 0; i < n; i++) {
    const pivot = matrix[i][i];
    matrix[i] = matrix[i].map(value => value / pivot);
    for (let j = 0; j < n; j++) {
      if (i !== j) {
        const factor = matrix[j][i];
        matrix[j] = matrix[j].map((value, k) => value - factor * matrix[i][k]);
      }
    }
  }
  return matrix.map(row => row[n]);
}

function predict(request: ForecastRequest, model: Baseline): Prediction[] {
  const series = ordered(request.series);
  const values = new Map(series.map(p => [p.date, p.qty]));
  const average = mean(series.slice(-7).map(p => p.qty));
  const first = Date.parse(series[0].date);
  const features = (date: string, lag1: number, lag7: number) =>
    [1, (Date.parse(date) - first) / dayMs, Number([0, 6].includes(new Date(date).getUTCDay())), lag1, lag7];
  const rows: number[][] = [];
  const targets: number[] = [];
  if (model === "ridge_linear") {
    for (const p of series) {
      const lag1 = values.get(offset(p.date, -1));
      const lag7 = values.get(offset(p.date, -7));
      if (lag1 !== undefined && lag7 !== undefined) {
        rows.push(features(p.date, lag1, lag7));
        targets.push(p.qty);
      }
    }
  }
  // shortcut: sparse history without complete lag features uses the observed mean, until more history is available.
  const coefficients = rows.length ? ridgeCoefficients(rows, targets) : undefined;
  return Array.from({ length: request.horizon }, (_, i) => {
    const date = offset(request.actualCutoff, i + 1);
    const lag7 = values.get(offset(date, -7)) ?? average;
    let point = average;
    if (model === "last_value") point = series.at(-1)!.qty;
    if (model === "seasonal_naive_7d") point = lag7;
    if (model === "ridge_linear" && coefficients) {
      const row = features(date, values.get(offset(date, -1)) ?? average, lag7);
      point = coefficients.reduce((sum, coefficient, j) => sum + coefficient * row[j], 0);
    }
    point = Math.max(0, Number.isFinite(point) ? point : average);
    values.set(date, point);
    return { date, point };
  });
}

export function evaluateForecastBacktest(input: ForecastRequest) {
  const request = forecastRequestSchema.parse(input);
  const series = ordered(request.series);
  const values = new Map(series.map(p => [p.date, p.qty]));
  const splits = series.slice(6).flatMap((origin, i) => {
    const actual = Array.from({ length: request.horizon }, (_, j) => values.get(offset(origin.date, j + 1)));
    if (actual.some(value => value === undefined)) return [];
    return [{ request: { ...request, actualCutoff: origin.date, series: series.slice(0, i + 7) }, actual: actual as number[] }];
  });
  if (!splits.length) return [];
  return baselines.map(method => {
    const errors = splits.flatMap(split => predict(split.request, method).map((p, i) => p.point - split.actual[i]));
    return { method, splits: splits.length, mae: mean(errors.map(Math.abs)), bias: mean(errors) };
  });
}

type ExternalRunner = (request: ForecastRequest) => Promise<Prediction[]> | Prediction[];
export function createForecastRunner({ externalRunner }: { externalRunner?: ExternalRunner } = {}) {
  return async (input: ForecastRequest): Promise<ForecastArtifact> => {
    const { series, sourceKind, preferredModel, ...identity } = forecastRequestSchema.parse(input);
    const sorted = ordered(series);
    const observedDays = sorted.length;
    const expectedDays = observedDays ? (Date.parse(identity.actualCutoff) - Date.parse(sorted[0].date)) / dayMs + 1 : 0;
    const coverage = { observedDays, expectedDays, missingDays: expectedDays - observedDays, ratio: expectedDays ? observedDays / expectedDays : 0 };
    const fallback = observedDays >= 14 ? "seasonal_naive_7d" : "moving_average_7d";
    let modelUsed = preferredModel ?? fallback;
    const base = { ...identity, forecastId: randomUUID(), sourceKind: "forecast" as const, inputSourceKind: sourceKind, coverage };
    if (observedDays < 7) return forecastArtifactSchema.parse({ ...base, modelUsed, status: "INSUFFICIENT_DATA", predictions: [] });
    const request = { ...identity, series: sorted, sourceKind, preferredModel };
    let fallbackReason: string | undefined;
    if (modelUsed === "timesfm_2_5") {
      if (externalRunner && coverage.missingDays === 0) {
        try {
          const predictions = (await externalRunner(request)).map(p => ({
            ...p, point: Math.max(0, p.point),
            ...(p.lower === undefined ? {} : { lower: Math.max(0, p.lower) }),
            ...(p.upper === undefined ? {} : { upper: Math.max(0, p.upper) }),
          }));
          return forecastArtifactSchema.parse({ ...base, modelUsed, status: "COMPLETED", predictions });
        } catch {
          fallbackReason = "TimesFM runner failed or returned invalid predictions";
        }
      } else fallbackReason = externalRunner ? "TimesFM requires complete daily history" : "TimesFM runner unavailable";
      modelUsed = fallback;
    }
    return forecastArtifactSchema.parse({ ...base, modelUsed, fallbackReason, status: "COMPLETED", predictions: predict(request, modelUsed) });
  };
}

export function projectForecastIngredientNeed(artifact: ForecastArtifact, fixture: unknown,
  scope: { workspaceId: string; outletId: string; agent: AgentRole; actorRole: "OWNER" | "STAFF" }) {
  if (scope.actorRole !== "OWNER" || !["OPS", "FINANCE", "HQ"].includes(scope.agent)) return { status: "forbidden" as const };
  const forecast = forecastArtifactSchema.parse(artifact);
  if (forecast.workspaceId !== scope.workspaceId || forecast.outletId !== scope.outletId) return { status: "forbidden" as const };
  const { workspace } = parseScopedFixture(fixture, scope);
  if (forecast.status !== "COMPLETED" || forecast.entityType !== "offer") return { status: "invalid_input" as const };
  const offer = workspace.offers.find(o => o.id === forecast.entityId);
  if (!offer) return { status: "not_found" as const };
  const total = forecast.predictions.reduce((sum, p) => sum + p.point, 0);
  const needs = new Map<string, number>();
  for (const component of offer.components) {
    const item = workspace.items.find(i => i.id === component.itemId);
    if (!item) return { status: "missing_data" as const };
    const normalized = normalizeQty(component.qty, component.unit ?? item.baseUnit, item.baseUnit);
    if (!normalized.ok) return { status: "missing_data" as const };
    needs.set(item.id, (needs.get(item.id) ?? 0) + normalized.qty * total);
  }
  const lines = [...needs].map(([itemId, need]) => {
    const item = workspace.items.find(i => i.id === itemId)!;
    return { itemId, unit: item.baseUnit, need, stock: item.stock, shortage: item.stock === null ? null : Math.max(0, need - item.stock) };
  });
  return { status: lines.some(l => l.stock === null) ? "missing_data" as const : "ok" as const,
    sourceKind: "forecast" as const, advisoryOnly: true as const, forecastId: forecast.forecastId, lines };
}
