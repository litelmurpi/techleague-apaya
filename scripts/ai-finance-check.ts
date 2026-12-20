import { readFileSync } from "node:fs";
import { config } from "dotenv";
import { createFixtureContext } from "../src/lib/ai/context";
import { runFinanceCheck } from "../src/lib/ai/finance";
import { createModelResolver } from "../src/lib/ai/models";
import { createPromoSession } from "../src/lib/ai/runtime";

async function main() {
  const fixture = JSON.parse(readFileSync(
    new URL("../docs/local/data-science/synthetic/kedai-kopi-senja.json", import.meta.url), "utf8",
  ));
  const context = createFixtureContext(fixture, { workspaceId: "ws-kopi-senja", actorRole: "OWNER", agent: "FINANCE" });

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
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "Fixture check failed.");
  process.exitCode = 1;
});
