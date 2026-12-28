import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "./ai/chat-service";
import { errorText, followRun, stepStatus, toCards, type LiveRun } from "./ai-chat-view";
import { ApiFailure } from "./api";
import { createSseParser, sendChat } from "./chat-client";

const frame = (event: Record<string, unknown>) => `event: ${event.type}\ndata: ${JSON.stringify({ runId: "r1", seq: 0, createdAt: "2026-12-26T00:00:00Z", ...event })}\n\n`;
const started = frame({ type: "run.started", conversationId: "k1", status: "RUNNING" });
const body = { conversationId: null, message: "Halo", clientMessageId: "c-1" };
const answers = (...list: (Response | Error)[]) => {
  const fetch = vi.fn(async (...args: unknown[]) => {
    void args;
    const next = list.shift()!;
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("chat client", () => {
  it("parses frames split at any point", () => {
    const got: unknown[] = [];
    const push = createSseParser((e) => got.push(e));
    for (const ch of 'event: a\ndata: {"n":1}\n\nevent: b\ndata: {"n":2}\n\n') push(ch);
    expect(got).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("gives the run and how it ended", async () => {
    answers(new Response(started + frame({ type: "run.finished", status: "AWAITING_INPUT", messageId: "m", resultRefs: [] })));
    expect(await sendChat(body)).toEqual({ runId: "r1", status: "AWAITING_INPUT" });
  });

  it("follows the run on the server when the stream breaks, also through a moment without network", async () => {
    vi.useFakeTimers();
    const fetch = answers(new Response(started), new Error("offline"), Response.json({ data: { status: "RUNNING" } }), Response.json({ data: { status: "COMPLETED" } }));
    const sent = sendChat(body);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await sent).toEqual({ runId: "r1", status: "COMPLETED" });
    expect(fetch.mock.calls.slice(1).map((c) => c[0])).toEqual(Array(3).fill("/api/chat/runs/r1"));
  });

  it("tells a refusal from an unknown outcome", async () => {
    answers(Response.json({ error: { code: "RATE_LIMITED", message: "x", retryAt: "2026-12-26T03:30:00Z" } }, { status: 429 }), new Error("offline"), new Response(""));
    const refused = (await sendChat(body).catch((e: unknown) => e)) as ApiFailure;
    expect(refused).toMatchObject({ status: 429, code: "RATE_LIMITED" });
    expect(errorText(refused)).toContain("10.30");
    await expect(sendChat(body)).rejects.toMatchObject({ status: 0 });
    await expect(sendChat(body)).rejects.toMatchObject({ status: 0 });
  });
});

describe("steps of a run that is going on", () => {
  it("shows what is running now and keeps what ended", () => {
    const meta = { runId: "r1", seq: 0, createdAt: "2026-12-27T00:00:00Z" };
    const tool = (traceId: string, name: string): ChatEvent => ({ type: "tool.started", traceId, agent: "OPS", tool: name, status: "running", ...meta });
    const end = (traceId: string, status: string): ChatEvent => ({ type: "tool.completed", traceId, resultRef: { entityType: "trace", id: traceId }, safeSummary: "", durationMs: 4, status, ...meta });
    const states: LiveRun[] = [];
    const list: ChatEvent[] = [{ type: "agent.started", subRunId: "s", agent: "OPS", modelId: "m", ...meta }, tool("a", "check_stock"), tool("b", "get_inventory_status"), end("a", "ok"), end("b", "blocked"), end("b", "ok")];
    list.reduce((live, event) => (states.push(followRun(live, event)), states.at(-1)!), { ended: [], now: [] } as LiveRun);
    expect(states.map((s) => [s.ended.map((x) => `${x.tool}:${x.status}`), s.now.map((x) => x.tool)])).toEqual([
      [[], ["model.generate"]],
      [[], ["check_stock"]],
      [[], ["check_stock", "get_inventory_status"]],
      [["check_stock:ok"], ["get_inventory_status"]],
      [["check_stock:ok", "get_inventory_status:wait"], []],
      [["check_stock:ok", "get_inventory_status:wait"], []],
    ]);
  });

  it("hands every event over as it arrives", async () => {
    const seen: string[] = [];
    answers(new Response(started + frame({ type: "run.finished", status: "COMPLETED", messageId: "m", resultRefs: [] })));
    await sendChat(body, (e) => seen.push(e.type));
    expect(seen).toEqual(["run.started", "run.finished"]);
  });
});

describe("cards of an AI reply", () => {
  it("maps tool statuses", () => {
    expect(["ok", "blocked", "missing_data", "FAILED", "upstream_error"].map(stepStatus)).toEqual(["ok", "wait", "warn", "fail", "fail"]);
  });

  it("says what is missing when a tool gave no data, also for a tool it does not know", () => {
    const read = (tool: string, status: string, data: unknown) => toCards([{ cardId: "c", kind: "tool_result", typedPayload: { tool, status, data }, sourceRefs: [] }], [], null)[0];
    expect(read("get_offer_cost", "not_found", null)).toMatchObject({ type: "facts", rows: [], note: expect.stringContaining("Tidak ditemukan") });
    expect(read("something_new", "ok", { a: 1 })).toMatchObject({ type: "facts", rows: [], note: "Berhasil" });
    const value = { weekendMean: 38.8, weekdayMean: 27.72, relativeLiftPct: 39.971 };
    expect(read("get_demand_pattern", "ok", { value, sampleCount: 35, periodStart: "2026-11-19", periodEndExclusive: "2026-12-24" })).toMatchObject({
      rows: [{ value: "38,8 porsi per hari" }, { value: "27,7 porsi per hari" }, { value: "+40,0%" }],
      note: expect.stringContaining("19 Nov sampai 23 Des"),
    });
    expect(read("get_sales_summary", "missing_data", { units: 3, revenueIdr: 60_000, cogsIdr: 30_000, grossProfitIdr: 30_000, start: "2026-12-20", endExclusive: "2026-12-27", observedDays: 6 })).toMatchObject({
      title: "Penjualan 20 Des sampai 26 Des",
      note: expect.stringContaining("6 dari 7 hari"),
    });
  });
});
