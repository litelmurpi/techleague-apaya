import { describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { presetKedaiKopiSenja } from "../workspace-model";
import { createFixtureContext } from "./context";
import { createModelResolver, type ResolvedAgentModel } from "./models";
import { runFinanceCheck } from "./finance";
import { createPromoSession } from "./runtime";

const fixture = { synthetic: true, workspace: presetKedaiKopiSenja(0) };
const financeScope = { workspaceId: fixture.workspace.id, actorRole: "OWNER", agent: "FINANCE" } as const;

function mockToolModel(role: "HQ" | "FINANCE" | "OPS", toolName: string, priceIdr: number): ResolvedAgentModel {
  const provider = `mock-${role.toLowerCase()}`;
  const modelId = `${role.toLowerCase()}-test`;
  const model = new MockLanguageModelV4({
    provider,
    modelId,
    doGenerate: async () => ({
      content: [{ type: "tool-call", toolCallId: "margin-1", toolName,
        input: JSON.stringify({ offerId: "paket-wisuda", targetQty: 50, priceIdr }) }],
      finishReason: { unified: "tool-calls", raw: undefined },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 10, text: 10, reasoning: undefined },
      },
      warnings: [],
    }),
  });
  return { role, provider, modelId, quotaDomain: provider, model };
}

function mockFinanceModel(priceIdr: number): ResolvedAgentModel {
  return mockToolModel("FINANCE", "evaluate_margin", priceIdr);
}

describe("server model resolver", () => {
  it("selects model and separate quota domain per role, including explicit fallback", () => {
    const hq = new MockLanguageModelV4({ modelId: "hq-test" });
    const finance = new MockLanguageModelV4({ modelId: "finance-test" });
    const resolve = createModelResolver({
      AI_HQ_MODEL: "first:hq-test", AI_FINANCE_MODEL: "second:finance-test",
      AI_FINANCE_FALLBACK_MODEL: "first:hq-test",
    }, {
      first: { quotaDomain: "first-account", model: () => hq },
      second: { quotaDomain: "second-account", model: () => finance },
    });
    expect(resolve("HQ")).toMatchObject({ model: hq, quotaDomain: "first-account", modelId: "hq-test" });
    expect(resolve("FINANCE")).toMatchObject({ model: finance, quotaDomain: "second-account" });
    expect(resolve("FINANCE", "fallback")).toMatchObject({ model: hq, role: "FINANCE" });
  });

  it("fails closed for missing models, unregistered providers and missing Google credentials", () => {
    expect(() => createModelResolver({})("OPS")).toThrow("AI_OPS_MODEL is not configured");
    expect(() => createModelResolver({ AI_HQ_MODEL: "unknown:model" })("HQ")).toThrow("registered provider");
    expect(() => createModelResolver({ AI_FINANCE_MODEL: "google:gemini-test" })("FINANCE")).toThrow("credential is missing");
    expect(() => createModelResolver({ AI_FINANCE_MODEL: "google:gemini-test" })("FINANCE", "fallback")).toThrow("FALLBACK_MODEL");
  });

  it("creates the Google SDK model locally without making an API call", () => {
    const resolved = createModelResolver({ AI_FINANCE_MODEL: "google:gemini-test", GOOGLE_GENERATIVE_AI_API_KEY: "test-key" })("FINANCE");
    expect(resolved.model.modelId).toBe("gemini-test");
    expect(resolved.quotaDomain).toBe("google:default");
  });
});

describe("scoped synthetic business context", () => {
  it("rejects wrong workspace, different role, and non-synthetic input", () => {
    expect(() => createFixtureContext(fixture, { ...financeScope, workspaceId: "other" })).toThrow("workspace access denied");
    expect(() => createFixtureContext(fixture, { ...financeScope, actorRole: "STAFF" })).toThrow("Agent access denied");
    expect(() => createFixtureContext({ ...fixture, synthetic: false }, financeScope)).toThrow();
  });

  it("keeps staff view operational and refuses Finance access", () => {
    const context = createFixtureContext(fixture, { ...financeScope, actorRole: "STAFF", agent: "STAFF" });
    expect(context.getOutletContext()).not.toHaveProperty("policy");
    const related = context.getRelatedContext("paket-wisuda");
    expect(related).toMatchObject({ status: "ok", data: { components: [{ itemId: "oat", stock: 5000 }, expect.anything(), expect.anything()] } });
    expect(JSON.stringify(related)).not.toContain("unitCostIdr");
    expect(context.evaluateMargin({ offerId: "paket-wisuda", targetQty: 50, priceIdr: 18000 })).toEqual({ status: "forbidden" });
  });

  it("reports missing costs, unknown offers and invalid quantities without inventing values", () => {
    const context = createFixtureContext(fixture, financeScope);
    expect(context.evaluateMargin({ offerId: "matcha-latte", targetQty: 50, priceIdr: 18000 })).toMatchObject({ status: "missing_data" });
    expect(context.evaluateMargin({ offerId: "unknown", targetQty: 50, priceIdr: 18000 })).toEqual({ status: "not_found" });
    expect(context.evaluateMargin({ offerId: "paket-wisuda", targetQty: 0, priceIdr: 18000 })).toEqual({ status: "invalid_input" });
  });

  it("enforces the Ops margin gate and blocks supplier estimates above budget", () => {
    const limited = { ...fixture, workspace: { ...fixture.workspace, policy: { ...fixture.workspace.policy, spendingLimitIdr: 200000 } } };
    const ops = createFixtureContext(limited, { ...financeScope, agent: "OPS" });
    const request = { offerId: "paket-wisuda", targetQty: 50, priceIdr: 18000 };
    expect(ops.checkStock(request)).toMatchObject({ status: "blocked" });
    expect(ops.checkStock({ ...request, priceIdr: 22000 })).toMatchObject({ status: "blocked", data: { totalIdr: 240000, overLimit: true } });
    const staff = createFixtureContext(fixture, { ...financeScope, actorRole: "STAFF", agent: "STAFF" });
    expect(staff.checkStock({ ...request, priceIdr: 22000 })).toEqual({ status: "forbidden" });
  });
});

describe("Finance AI SDK tool invocation", () => {
  const context = createFixtureContext(fixture, financeScope);

  it("calls the engine through the SDK and waits on low margin", async () => {
    const result = await runFinanceCheck(mockFinanceModel(18000), context, "50 Paket Wisuda harga Rp18.000");
    expect(result).toMatchObject({ status: "AWAITING_INPUT", result: {
      status: "ok", data: { hppIdr: 12500, marginPctDisplay: 30.56, minPriceIdr: 19231, passes: false },
    }, trace: [{ agent: "FINANCE", provider: "mock-finance", tool: "evaluate_margin", status: "ok" }] });
  });

  it("recalculates the new price through a fresh tool invocation", async () => {
    const result = await runFinanceCheck(mockFinanceModel(22000), context, "50 Paket Wisuda harga Rp22.000");
    expect(result).toMatchObject({ status: "COMPLETED", result: {
      status: "ok", data: { hppIdr: 12500, marginPctDisplay: 43.18, passes: true },
    } });
  });

  it("returns a safe failure if the model fails", async () => {
    const configured = mockFinanceModel(18000);
    const model = new MockLanguageModelV4({ doGenerate: async () => { throw new Error("private upstream error"); } });
    const result = await runFinanceCheck({ ...configured, model }, context, "50 Paket Wisuda harga Rp18.000");
    expect(result).toEqual({ status: "FAILED", reason: "MODEL_OR_TOOL_FAILED", trace: [] });
  });
});

describe("HQ typed delegation and price continuation", () => {
  it("stops before Ops at 18k and routes fresh 22k margin and stock to distinct role models", async () => {
    let price = 18000;
    const invoked: string[] = [];
    const session = createPromoSession(() => fixture, fixture.workspace.id, role => {
      invoked.push(role);
      return mockToolModel(role, role === "HQ" ? "delegate_finance" : role === "FINANCE" ? "evaluate_margin" : "check_stock", price);
    });
    const first = await session.start("Siapkan 50 Paket Wisuda seharga Rp18.000.");
    expect(first).toMatchObject({ status: "AWAITING_INPUT", finance: { result: { data: { marginPctDisplay: 30.56 } } } });
    expect(invoked).toEqual(["HQ", "FINANCE"]);
    expect(first.trace.map(step => step.agent)).toEqual(["HQ", "FINANCE"]);
    if (!("pendingAction" in first) || !first.pendingAction) throw new Error("Expected pending price action");
    const { planId, version } = first.pendingAction;
    expect(await session.selectPrice({ type: "SELECT_PRICE", planId, version: version + 1, priceIdr: 22000 })).toMatchObject({ reason: "INVALID_OR_STALE_ACTION" });
    expect(await session.selectPrice({ type: "SELECT_PRICE", planId, version, priceIdr: 18000 })).toMatchObject({ reason: "INVALID_OR_STALE_ACTION" });
    price = 22000;
    const second = await session.selectPrice({ type: "SELECT_PRICE", planId, version, priceIdr: 22000 });
    expect(second).toMatchObject({ status: "COMPLETED", finance: { result: { data: { marginPctDisplay: 43.18 } } },
      stock: { status: "ok", data: { totalIdr: 240000, lines: expect.arrayContaining([{ itemId: "oat", need: 15000, stock: 5000, shortage: 10000, name: "Susu Oat", baseUnit: "ml", perUnit: 300, sufficient: false, isPerishable: true }]) } } });
    expect(invoked).toEqual(["HQ", "FINANCE", "FINANCE", "OPS"]);
    expect(second.trace.map(step => step.agent)).toEqual(["FINANCE", "OPS"]);
    expect(await session.selectPrice({ type: "SELECT_PRICE", planId, version, priceIdr: 22000 })).toMatchObject({ reason: "INVALID_OR_STALE_ACTION" });
  });

  it("rejects stale source and prevents cross-session price selection", async () => {
    let current = fixture;
    const resolve = (role: "HQ" | "FINANCE" | "OPS") => mockToolModel(role, role === "HQ" ? "delegate_finance" : "evaluate_margin", 18000);
    const session = createPromoSession(() => current, fixture.workspace.id, resolve);
    const other = createPromoSession(() => current, fixture.workspace.id, resolve);
    const first = await session.start("50 Paket Wisuda Rp18.000");
    if (!("pendingAction" in first) || !first.pendingAction) throw new Error("Expected pending price action");
    const action = { type: "SELECT_PRICE", planId: first.pendingAction.planId, version: first.pendingAction.version, priceIdr: 22000 };
    expect(await other.selectPrice(action)).toMatchObject({ reason: "INVALID_OR_STALE_ACTION" });
    current = { ...fixture, workspace: { ...fixture.workspace, policy: { ...fixture.workspace.policy, marginThresholdPct: 50 } } };
    expect(await session.selectPrice(action)).toMatchObject({ reason: "SOURCE_CHANGED_RESTART_REQUIRED" });
  });

  it("rejects a Finance model that changes the HQ delegated price", async () => {
    const invoked: string[] = [];
    const session = createPromoSession(() => fixture, fixture.workspace.id, role => {
      invoked.push(role);
      return mockToolModel(role, role === "HQ" ? "delegate_finance" : "evaluate_margin", role === "HQ" ? 18000 : 22000);
    });
    const result = await session.start("50 Paket Wisuda Rp18.000");
    expect(result.status).toBe("FAILED");
    expect(invoked).toEqual(["HQ", "FINANCE"]);
  });
});
