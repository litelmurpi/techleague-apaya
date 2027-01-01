import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { presetKedaiKopiSenja } from "../workspace-model";
import { createForecastRunner, createTimesFmSubprocessRunner, evaluateForecastBacktest, projectForecastIngredientNeed,
  type ForecastRequest } from "./forecast";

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
    expect(results).toHaveLength(5);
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
  it.each([1, 3, 7] as const)("backtest predictions at horizon %i never read values after their rolling origin", horizon => {
    // The last `horizon` days are only ever actuals, never history, for every origin. Shifting them by delta must
    // leave all predictions untouched, so bias drops by exactly delta * (1 + ... + horizon) / (splits * horizon).
    // Any prediction that peeked at those days would move with the 1e6 shift and break the equality.
    const delta = 1_000_000;
    const input = { ...request, horizon };
    const lastDays = new Set(series.slice(-horizon).map(p => p.date));
    const mutated = { ...input, series: series.map(p => lastDays.has(p.date) ? { ...p, qty: p.qty + delta } : p) };
    const base = evaluateForecastBacktest(input);
    const shifted = evaluateForecastBacktest(mutated);
    expect(shifted.map(r => r.method)).toEqual(base.map(r => r.method));
    for (const [i, result] of base.entries()) {
      const errorCount = result.splits * horizon;
      expect(shifted[i].splits).toBe(result.splits);
      expect(shifted[i].bias).toBeCloseTo(result.bias - delta * (horizon * (horizon + 1) / 2) / errorCount, 6);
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
      expect(fallback.modelUsed).toBe("weekday_mean_28d");
      expect(fallback.fallbackReason).toBeTruthy();
    }
    const short = await run({ ...input, series: series.slice(-7) });
    expect(short.modelUsed).toBe("moving_average_7d");
    expect(await run({ ...input, series: series.slice(-6) })).toMatchObject({
      status: "INSUFFICIENT_DATA", modelUsed: "moving_average_7d", fallbackReason: "INSUFFICIENT_HISTORY", predictions: [] });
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
    for (const method of ["weekday_mean_28d", "last_value", "moving_average_7d", "seasonal_naive_7d", "ridge_linear"] as const) {
      const zero = await run({ ...request, preferredModel: method, series: series.map(p => ({ ...p, qty: 0 })) });
      expect(zero.predictions.every(p => p.point === 0)).toBe(true);
    }
    for (const history of [[], series.slice(-6)]) {
      expect(await run({ ...request, series: history })).toMatchObject({ status: "INSUFFICIENT_DATA", predictions: [] });
    }
  });
  describe("weekday mean, the default from 14 recorded days on", () => {
    // Sunday 22 November to Saturday 19 December 2026: four full weeks. The forecast starts on a Sunday.
    const weeks = Array.from({ length: 28 }, (_, i) => ({ date: new Date(Date.UTC(2026, 10, 22 + i)).toISOString().slice(0, 10), qty: 10 * Math.floor(i / 7) + i % 7 }));
    const points = async (history: typeof weeks) => {
      const result = await run({ ...request, series: history });
      expect(result.modelUsed).toBe("weekday_mean_28d");
      return result.predictions.map(p => p.point);
    };
    it("averages the same weekday over four weeks and ignores what is older", async () => {
      expect(await points(weeks)).toEqual([15, 16, 17, 18, 19, 20, 21]);
      expect(await points([{ date: "2026-11-15", qty: 9999 }, ...weeks])).toEqual([15, 16, 17, 18, 19, 20, 21]);
    });
    it("expects nothing on a weekday recorded as closed, but never takes a missing one for closed", async () => {
      expect(await points(weeks.map((p, i) => i % 7 ? p : { ...p, qty: 0, isClosedDay: true }))).toEqual([0, 16, 17, 18, 19, 20, 21]);
      const ten = weeks.filter((_, i) => i % 7 !== 0).map(p => ({ ...p, qty: 10 }));
      const gap = await run({ ...request, series: ten });
      expect(gap.predictions.map(p => p.point)).toEqual(Array(7).fill(expect.closeTo(10, 9)));
      expect(gap.coverage).toMatchObject({ observedDays: 24, missingDays: 3 }); // the first Sunday is before the series
    });
    it("skips a single missing day", async () => {
      expect((await points(weeks.filter((_, i) => i !== 21)))[0]).toBe(10); // Sundays 0, 10 and 20 stay
    });
    it("uses the recent mean when a missing weekday passed only once", async () => {
      const short = weeks.slice(-8).filter(p => p.date !== "2026-12-13"); // Saturday 12 to 19 December without the Sunday
      const result = await run({ ...request, series: short, preferredModel: "weekday_mean_28d" });
      expect(result.predictions[0].point).toBeCloseTo(short.reduce((sum, p) => sum + p.qty, 0) / 7, 9);
    });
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
    expect(projectForecastIngredientNeed({ ...forecast, unit: "kg" }, fixture, scope)).toEqual({ status: "invalid_input" });
    expect(fixture).toEqual(before);
  });
});

describe("TimesFM subprocess runner", () => {
  // Fake bridges run under Node itself so these tests need no Python; the live test below uses the real venv.
  const dir = mkdtempSync(path.join(tmpdir(), "timesfm-fake-"));
  const script = (name: string, body: string) => {
    const file = path.join(dir, `${name}.js`);
    writeFileSync(file, `let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const r=JSON.parse(s);${body}});`);
    return file;
  };
  const fake = (scriptPath: string, timeoutMs?: number) =>
    createForecastRunner({ externalRunner: createTimesFmSubprocessRunner({ pythonPath: process.execPath, scriptPath, timeoutMs }) });
  const input = { ...request, horizon: 3 as const, preferredModel: "timesfm_2_5" as const };

  it("parses bridge output into dated predictions", async () => {
    const ok = script("ok", `const v=r.values.at(-1),n=Array(r.horizon).fill(v);
      console.log(JSON.stringify({ok:true,modelVersion:r.modelId,device:"cpu",durationMs:1,point:n,lower:n.map(x=>x-1),upper:n.map(x=>x+1)}))`);
    const result = await fake(ok)(input);
    const last = series.at(-1)!.qty;
    expect(result).toMatchObject({ status: "COMPLETED", modelUsed: "timesfm_2_5" });
    expect(result.fallbackReason).toBeUndefined();
    expect(result.predictions).toEqual(["2026-12-20", "2026-12-21", "2026-12-22"].map(date =>
      ({ date, point: last, lower: Math.max(0, last - 1), upper: last + 1 })));
  });

  it.each([
    ["missing interpreter", () => createForecastRunner({ externalRunner: createTimesFmSubprocessRunner({
      pythonPath: path.join(dir, "no-python.exe"), scriptPath: script("unused", "") }) }), "TIMESFM_UNAVAILABLE"],
    ["missing script", () => fake(path.join(dir, "absent.js")), "TIMESFM_UNAVAILABLE"],
    ["timeout", () => fake(script("hang", "setTimeout(()=>{},60000)"), 300), "TIMESFM_TIMEOUT"],
    ["bridge error", () => fake(script("err", `console.log(JSON.stringify({ok:false,error:"boom"}));process.exit(1)`)), "TIMESFM_FAILED"],
    ["invalid JSON", () => fake(script("junk", `console.log("not json")`)), "TIMESFM_FAILED"],
    ["wrong length", () => fake(script("short", `console.log(JSON.stringify({ok:true,modelVersion:r.modelId,device:"cpu",
      durationMs:1,point:[1],lower:[0],upper:[2]}))`)), "TIMESFM_FAILED"],
  ] as const)("falls back to the deterministic baseline on %s", async (_, make, reason) => {
    const result = await make()(input);
    expect(result).toMatchObject({ status: "COMPLETED", modelUsed: "weekday_mean_28d", fallbackReason: reason });
    expect(result.predictions).toHaveLength(3);
  });

  const venvPython = path.resolve("docs/local/forecast-benchmark/.venv", ...(process.platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python"]));
  it.skipIf(!existsSync(venvPython))("runs the local TimesFM 2.5 checkpoint when the private venv exists", async () => {
    const result = await createForecastRunner({ externalRunner: createTimesFmSubprocessRunner({ timeoutMs: 170_000 }) })(
      { ...request, preferredModel: "timesfm_2_5" });
    expect(result).toMatchObject({ status: "COMPLETED", modelUsed: "timesfm_2_5" });
    expect(result.fallbackReason).toBeUndefined();
    expect(result.predictions).toHaveLength(7);
    expect(result.predictions.every(p => Number.isFinite(p.point) && p.point >= 0 && p.lower! <= p.point && p.upper! >= p.point)).toBe(true);
  }, 180_000);
});
