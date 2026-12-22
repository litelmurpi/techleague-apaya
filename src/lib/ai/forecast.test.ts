import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { presetKedaiKopiSenja } from "../workspace-model";
import { createForecastRunner, evaluateForecastBacktest, projectForecastIngredientNeed, type ForecastRequest } from "./forecast";

const fixture = { synthetic: true, workspace: presetKedaiKopiSenja(0) };
const scope = { workspaceId: fixture.workspace.id, outletId: fixture.workspace.id, actorRole: "OWNER", agent: "OPS" } as const;
const csv = "docs/local/data-science/synthetic/daily-sales.csv";
const series = existsSync(csv)
  ? readFileSync(csv, "utf8").trim().split(/\r?\n/).slice(1).map(row => row.split(","))
    .filter(row => row[1] === "paket-wisuda").map(row => ({ date: row[0], qty: Number(row[3]) }))
  : Array.from({ length: 32 }, (_, i) => ({ date: new Date(Date.UTC(2026, 10, 18 + i)).toISOString().slice(0, 10), qty: i % 7 }));
const request: ForecastRequest = { workspaceId: scope.workspaceId, outletId: scope.outletId, entityType: "offer",
  entityId: "paket-wisuda", unit: "pcs", actualCutoff: "2026-12-19", horizon: 7, series, sourceKind: "synthetic" };
const run = createForecastRunner();

describe("numeric forecast", () => {
  it.each([1, 3, 7] as const)("evaluates all baselines at horizon %i with identical rolling origins", async horizon => {
    expect(series).toHaveLength(32);
    const input = { ...request, horizon };
    const results = evaluateForecastBacktest(input);
    expect(results).toHaveLength(4);
    for (const result of results) {
      expect(result.splits).toBe(26 - horizon);
      expect(Number.isFinite(result.mae)).toBe(true);
      expect(Number.isFinite(result.bias)).toBe(true);
      const forecast = await run({ ...input, preferredModel: result.method });
      expect(forecast.predictions).toHaveLength(horizon);
      expect(forecast.predictions.every(p => p.point >= 0 && p.date > input.actualCutoff)).toBe(true);
      const cutoff = series[20].date;
      const prefix = { ...input, preferredModel: result.method, actualCutoff: cutoff, series: series.slice(0, 21) };
      const expected = await run(prefix);
      const changedFuture = series.map(p => p.date > cutoff ? { ...p, qty: 99999 } : p);
      const actual = await run({ ...prefix, series: changedFuture.filter(p => p.date <= cutoff) });
      expect(actual.predictions).toEqual(expected.predictions);
    }
  });
  it("invokes TimesFM and records fallback when unavailable, failing or invalid", async () => {
    const externalRunner = vi.fn(() => [{ date: "2026-12-20", point: -1 }]);
    const input = { ...request, horizon: 1 as const, preferredModel: "timesfm_2_5" as const };
    const result = await createForecastRunner({ externalRunner })(input);
    expect(externalRunner).toHaveBeenCalledOnce();
    expect(result.modelUsed).toBe("timesfm_2_5");
    expect(result.predictions[0].point).toBe(0);
    for (const runner of [run, createForecastRunner({ externalRunner: () => { throw Error("offline"); } }),
      createForecastRunner({ externalRunner: () => [] })]) {
      const fallback = await runner(input);
      expect(fallback.modelUsed).toBe("seasonal_naive_7d");
      expect(fallback.fallbackReason).toBeTruthy();
    }
    const short = await run({ ...input, series: series.slice(-7) });
    expect(short.modelUsed).toBe("moving_average_7d");
  });
  it("rejects future, invalid and duplicate dates", async () => {
    for (const date of ["2026-12-20", "2026-02-30", "2026-99-99", series[0].date]) {
      await expect(run({ ...request, series: [...series, { date, qty: 1 }] })).rejects.toThrow();
    }
  });
  it("distinguishes missing days, closed days and zeros", async () => {
    const result = await run({ ...request, series: series.slice(1).filter((_, i) => i !== 4).map(p => ({ ...p, qty: 0, isClosedDay: true })) });
    expect(result.coverage).toEqual({ observedDays: 30, missingDays: 1, expectedDays: 31, ratio: 30 / 31 });
    expect(result.predictions.every(p => p.point === 0)).toBe(true);
    for (const method of ["last_value", "moving_average_7d", "seasonal_naive_7d", "ridge_linear"] as const) {
      const zero = await run({ ...request, preferredModel: method, series: series.map(p => ({ ...p, qty: 0 })) });
      expect(zero.predictions.every(p => p.point === 0)).toBe(true);
    }
    for (const history of [[], series.slice(-6)]) {
      expect(await run({ ...request, series: history })).toMatchObject({ status: "INSUFFICIENT_DATA", predictions: [] });
    }
  });
  it("projects canonical BOM without mutation and denies unauthorized scope", async () => {
    const forecast = await run({ ...request, preferredModel: "last_value", series: series.map(p => ({ ...p, qty: 10 })) });
    const before = structuredClone(fixture);
    for (const agent of ["OPS", "FINANCE", "HQ"] as const) {
      expect(projectForecastIngredientNeed(forecast, fixture, { ...scope, agent })).toMatchObject({
        status: "ok", advisoryOnly: true, sourceKind: "forecast", lines: [
          { itemId: "oat", need: 21000, stock: 5000, shortage: 16000 },
          { itemId: "espresso", need: 70, stock: 100, shortage: 0 },
          { itemId: "cup", need: 70, stock: 100, shortage: 0 },
        ],
      });
    }
    for (const agent of ["STAFF", "CREATIVE"] as const) {
      expect(projectForecastIngredientNeed(forecast, fixture, { ...scope, agent })).toEqual({ status: "forbidden" });
    }
    expect(projectForecastIngredientNeed(forecast, fixture, { ...scope, outletId: "other" })).toEqual({ status: "forbidden" });
    expect(projectForecastIngredientNeed(forecast, fixture, { ...scope, actorRole: "STAFF" })).toEqual({ status: "forbidden" });
    expect(fixture).toEqual(before);
  });
});
