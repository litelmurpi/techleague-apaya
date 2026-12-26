import { afterEach, describe, expect, it, vi } from "vitest";
import { errorText, stepStatus, toCards } from "./ai-chat-view";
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

describe("cards of an AI reply", () => {
  it("maps tool statuses", () => {
    expect(["ok", "blocked", "missing_data", "FAILED", "upstream_error"].map(stepStatus)).toEqual(["ok", "wait", "warn", "fail", "fail"]);
  });

  it("says what is missing when a tool gave no data, also for a tool it does not know", () => {
    const read = (tool: string, status: string, data: unknown) => toCards([{ cardId: "c", kind: "tool_result", typedPayload: { tool, status, data }, sourceRefs: [] }], [], null)[0];
    expect(read("get_offer_cost", "not_found", null)).toMatchObject({ type: "facts", rows: [], note: expect.stringContaining("Tidak ditemukan") });
    expect(read("something_new", "ok", { a: 1 })).toMatchObject({ type: "facts", rows: [], note: "Berhasil" });
    expect(read("get_sales_summary", "missing_data", { units: 3, revenueIdr: 60_000, cogsIdr: 30_000, grossProfitIdr: 30_000, start: "2026-12-20", endExclusive: "2026-12-27", observedDays: 6 })).toMatchObject({
      title: "Penjualan 20 Des sampai 26 Des",
      note: expect.stringContaining("6 dari 7 hari"),
    });
  });
});
