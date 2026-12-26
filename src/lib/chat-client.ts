// Browser client for /api/chat (API-CONTRACT §3). Types only from the server module, so no server code reaches the bundle.
import type { ChatEvent, RunStatus } from "./ai/chat-service";
import { ApiFailure, api } from "./api";

type Agent = "FINANCE" | "OPS" | "CREATIVE";
export type ChatRequest =
  | { conversationId: string | null; message: string; target?: { mode: "HQ" } | { mode: "PERSONAL"; agents: [Agent] } }
  | { conversationId: string; action: { type: "SELECT_PRICE"; planId: string; version: number; priceIdr: number } };

/** Feeds decoded text in any chunking; calls back once per complete SSE frame. */
export function createSseParser(onEvent: (event: ChatEvent) => void) {
  let buffer = "";
  return (chunk: string) => {
    buffer += chunk;
    const frames = buffer.split("\n\n");
    buffer = frames.pop()!;
    for (const frame of frames) {
      const data = frame.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
      if (data) onEvent(JSON.parse(data) as ChatEvent);
    }
  };
}

const POLL_MS = 3000;
/** Longer than the two minutes after which the server gives up on a run. */
const POLLS = 45;

/** The stream broke, but the server goes on: it stores the result with the run. */
async function waitForRun(runId: string): Promise<RunStatus> {
  for (let i = 0; i < POLLS; i++) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const run = await api<{ status: RunStatus }>(`/api/chat/runs/${runId}`).catch((e: unknown) => {
      if (e instanceof ApiFailure && e.status >= 400 && e.status < 500) throw e;
      return null; // still offline
    });
    if (run && run.status !== "RUNNING") return run.status;
  }
  throw new ApiFailure(0, "STREAM_INTERRUPTED", "Connection lost before the run finished.");
}

/**
 * Sends one turn and waits until its result is stored; the conversation is then read from the server.
 * shortcut: the events are only used to follow the run, because the runtime sends its steps together at the end. Show
 * them from here once it sends each step as it happens.
 */
export async function sendChat(body: ChatRequest & { clientMessageId: string }): Promise<{ runId: string; status: RunStatus }> {
  let response: Response;
  try {
    response = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new ApiFailure(0, "NETWORK", "Could not reach the server.");
  }
  if (!response.ok || !response.body) {
    const json = (await response.json().catch(() => null)) as { error?: { code: string; message: string; retryAt?: string } } | null;
    throw new ApiFailure(response.status, json?.error?.code ?? "UNKNOWN", json?.error?.message ?? `HTTP ${response.status}`, { retryAt: json?.error?.retryAt });
  }
  let runId = "";
  let status: RunStatus = "RUNNING";
  const push = createSseParser((event) => {
    runId = event.runId;
    if (event.type === "run.finished") status = event.status;
  });
  try {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    for (let part = await reader.read(); !part.done; part = await reader.read()) push(decoder.decode(part.value, { stream: true }));
  } catch {
    // Handled below, like a stream that ended early.
  }
  if (status !== "RUNNING") return { runId, status };
  if (!runId) throw new ApiFailure(0, "STREAM_INTERRUPTED", "Connection lost before the run started.");
  return { runId, status: await waitForRun(runId) };
}
