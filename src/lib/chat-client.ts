// Browser client for /api/chat (API-CONTRACT §3): SSE parsing, one run's state, and reload.
// Types only from the server module, so no server code reaches the bundle.
import type { ChatEvent, RunStatus, StoredMessage, StoredRun } from "./ai/chat-service";

export type ChatBody =
  | { conversationId: string | null; message: string; target?: { mode: "HQ" } | { mode: "PERSONAL"; agents: ["FINANCE" | "OPS" | "CREATIVE"] }; clientMessageId: string }
  | { conversationId: string; action: { type: "SELECT_PRICE"; planId: string; version: number; priceIdr: number }; clientMessageId: string };

export type ChatError = { code: string; message: string; retryAt?: string };
export type PendingPrice = NonNullable<StoredRun["pendingAction"]>;

export type Turn = {
  runId: string;
  conversationId: string;
  status: RunStatus;
  steps: StoredRun["trace"];
  cards: StoredMessage["cards"];
  text: string;
  pending: PendingPrice | null;
  finished: boolean;
};

export type ChatDeps = { fetch?: typeof fetch; signal?: AbortSignal; headers?: Record<string, string>; base?: string };

const EMPTY: Turn = { runId: "", conversationId: "", status: "RUNNING", steps: [], cards: [], text: "", pending: null, finished: false };

export function applyEvent(turn: Turn, event: ChatEvent): Turn {
  const next = { ...turn, runId: event.runId };
  switch (event.type) {
    case "run.started":
      return { ...next, conversationId: event.conversationId };
    case "tool.started":
      return { ...next, steps: [...turn.steps, { traceId: event.traceId, agent: event.agent, modelId: "", tool: event.tool, status: event.status, durationMs: 0 }] };
    case "tool.completed":
      return { ...next, steps: turn.steps.map((s) => (s.traceId === event.traceId ? { ...s, status: event.status, durationMs: event.durationMs } : s)) };
    case "card.upsert": {
      const card = { cardId: event.cardId, kind: event.kind, typedPayload: event.typedPayload, sourceRefs: event.sourceRefs };
      return { ...next, cards: [...turn.cards.filter((c) => c.cardId !== card.cardId), card] };
    }
    case "message.delta":
      return { ...next, text: turn.text + event.textDelta };
    case "run.updated":
      return { ...next, status: event.status, pending: event.pendingAction };
    case "run.finished":
      return { ...next, status: event.status, finished: true };
    case "run.error":
      return { ...next, status: "FAILED" };
    default:
      return next;
  }
}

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

async function errorOf(response: Response): Promise<ChatError> {
  try {
    const { error } = (await response.json()) as { error: ChatError };
    if (error?.code) return error;
  } catch {
    // Not our JSON envelope (proxy page, empty body).
  }
  return { code: "HTTP_ERROR", message: `HTTP ${response.status}` };
}

export type SendResult =
  | { ok: true; turn: Turn }
  /** `turn` is present when the run had started before the stream broke: it can be reloaded by runId. */
  | { ok: false; error: ChatError; turn?: Turn };

export async function sendChat(body: ChatBody, onTurn: (turn: Turn) => void, deps: ChatDeps = {}): Promise<SendResult> {
  let turn = EMPTY;
  try {
    const response = await (deps.fetch ?? fetch)(`${deps.base ?? ""}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...deps.headers },
      body: JSON.stringify(body),
      signal: deps.signal,
    });
    if (!response.ok || !response.body) return { ok: false, error: await errorOf(response) };
    const push = createSseParser((event) => {
      turn = applyEvent(turn, event);
      onTurn(turn);
    });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      push(decoder.decode(value, { stream: true }));
    }
  } catch {
    // Network drop or abort: handled below like a stream that ended early.
  }
  if (turn.finished) return { ok: true, turn };
  return { ok: false, error: { code: "STREAM_INTERRUPTED", message: "Connection lost before the run finished." }, ...(turn.runId ? { turn } : {}) };
}

export type History = { messages: StoredMessage[]; runs: Record<string, StoredRun> };

/** Persisted thread plus each run's trace and pending action, for reload and reconnect. */
export async function loadConversation(conversationId: string, deps: ChatDeps = {}): Promise<{ ok: true; history: History } | { ok: false; error: ChatError }> {
  const get = (path: string) => (deps.fetch ?? fetch)(`${deps.base ?? ""}${path}`, { headers: deps.headers, signal: deps.signal });
  try {
    const response = await get(`/api/chat/conversations/${encodeURIComponent(conversationId)}/messages`);
    if (!response.ok) return { ok: false, error: await errorOf(response) };
    const { data } = (await response.json()) as { data: { messages: StoredMessage[] } };
    const runs: History["runs"] = {};
    await Promise.all(
      [...new Set(data.messages.map((m) => m.runId))].map(async (id) => {
        const run = await get(`/api/chat/runs/${encodeURIComponent(id)}`);
        if (run.ok) runs[id] = ((await run.json()) as { data: StoredRun }).data;
      }),
    );
    return { ok: true, history: { messages: data.messages, runs } };
  } catch {
    return { ok: false, error: { code: "NETWORK", message: "Could not reach the server." } };
  }
}
