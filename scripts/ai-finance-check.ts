import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { config } from "dotenv";
import { MockLanguageModelV4 } from "ai/test";
import { createFixtureContext } from "../src/lib/ai/context";
import { runFinanceCheck } from "../src/lib/ai/finance";
import { createModelResolver } from "../src/lib/ai/models";
import { createPromoSession } from "../src/lib/ai/runtime";

async function main() {
  const fixture = JSON.parse(readFileSync(
    new URL("../docs/local/data-science/synthetic/kedai-kopi-senja.json", import.meta.url), "utf8",
  ));
  const [header, ...salesRows] = readFileSync(new URL("../docs/local/data-science/synthetic/daily-sales.csv", import.meta.url), "utf8").trim().split(/\r?\n/);
  assert.equal(header, "date,offerId,variant,qtySold,priceIdr,hppPerUnitIdr,revenueIdr,cogsIdr,grossProfitIdr,source");
  fixture.history = { workspaceId: "ws-kopi-senja", rows: salesRows.map(line => {
    const fields = line.split(",");
    assert.equal(fields.length, 10);
    const [date, offerId, , qtySold, , , revenueIdr, cogsIdr, , source] = fields;
    return { date, offerId, qtySold: Number(qtySold), revenueIdr: Number(revenueIdr), cogsIdr: Number(cogsIdr), source };
  }) };
  const context = createFixtureContext(fixture, { workspaceId: "ws-kopi-senja", actorRole: "OWNER", agent: "FINANCE" });

  if (process.argv[2] === "--mock-hq") {
    let priceIdr = 18000;
    const session = createPromoSession(() => fixture, "ws-kopi-senja", role => {
      const toolName = role === "HQ" ? "delegate_finance" : role === "FINANCE" ? "evaluate_margin" : "check_stock";
      const model = new MockLanguageModelV4({ modelId: `mock-${role.toLowerCase()}`, doGenerate: async () => ({
        content: [{ type: "tool-call", toolCallId: `tool-${role}`, toolName, input: JSON.stringify({ offerId: "paket-wisuda", targetQty: 50, priceIdr }) }],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: { inputTokens: { total: 0, noCache: 0, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 0, text: 0, reasoning: undefined } },
        warnings: [],
      }) });
      return { role, provider: `mock-${role.toLowerCase()}`, modelId: model.modelId, quotaDomain: `mock-${role.toLowerCase()}`, model };
    });
    const first = await session.start("Siapkan 50 Paket Wisuda dengan harga Rp18.000.");
    assert.equal(first.status, "AWAITING_INPUT");
    assert("pendingAction" in first && first.pendingAction);
    const { planId, version } = first.pendingAction;
    priceIdr = 22000;
    const second = await session.selectPrice({ type: "SELECT_PRICE", planId, version, priceIdr });
    assert.equal(second.status, "COMPLETED");
    assert("stock" in second && second.stock?.status === "ok");
    assert.equal(second.stock.data?.totalIdr, 240000);
    console.log(JSON.stringify({ first, second }, null, 2));
    return;
  }

  if (process.argv[2] === "--hq-live") {
    config({ path: ".env.local", quiet: true });
    const session = createPromoSession(() => fixture, "ws-kopi-senja", createModelResolver());
    const result = await session.start(process.argv.slice(3).join(" ") || "Siapkan 50 Paket Wisuda dengan harga Rp18.000.");
    console.log(JSON.stringify(result, null, 2));
    if (result.status === "FAILED") process.exitCode = 1;
    return;
  }

  if (process.argv[2] === "--live") {
    config({ path: ".env.local", quiet: true });
    const model = createModelResolver()("FINANCE");
    const prompt = process.argv.slice(3).join(" ") || "Cek margin 50 Paket Wisuda dengan harga Rp18.000.";
    const result = await runFinanceCheck(model, context, prompt);
    console.log(JSON.stringify(result, null, 2));
    if (result.status === "FAILED") process.exitCode = 1;
    return;
  }

  for (const priceIdr of [18000, 22000]) {
    const result = context.evaluateMargin({ offerId: "paket-wisuda", targetQty: 50, priceIdr });
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== "ok") process.exitCode = 1;
  }
  const ops = createFixtureContext(fixture, { workspaceId: "ws-kopi-senja", actorRole: "OWNER", agent: "OPS" });
  const blocked = ops.checkStock({ offerId: "paket-wisuda", targetQty: 50, priceIdr: 18000 });
  const stock = ops.checkStock({ offerId: "paket-wisuda", targetQty: 50, priceIdr: 22000 });
  console.log(JSON.stringify({ blocked, stock }, null, 2));
  if (blocked.status !== "blocked" || stock.status !== "ok") process.exitCode = 1;
  const summary = context.getSalesSummary("2026-11-18", "2026-12-20");
  assert.equal(summary.status, "ok");
  assert.equal(summary.data?.units, 1891);
  assert.equal(summary.data?.revenueIdr, 46918000);
  assert.equal(summary.data?.grossProfitIdr, 32154160);
  console.log(JSON.stringify(summary, null, 2));
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "Fixture check failed.");
  process.exitCode = 1;
});
