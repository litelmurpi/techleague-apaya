"use client";

// Server-backed chat state for Chat HQ. The server persists every run, so this only caches what it returned.
import { useCallback, useEffect, useRef, useState } from "react";
import { loadConversation, sendChat, type ChatBody, type ChatError, type Turn } from "@/lib/chat-client";
import { formatRupiah } from "@/lib/umkm-engine";
import type { Role, Route, Workspace } from "@/lib/workspace-model";
import { errorText, toViewMessages, type ViewMessage } from "./server-chat-model";

type Live = { route: Route; userText: string; at: number; turn: Turn | null };
export type ServerChatError = { route: Route; text: string; retry: (() => void) | null };

const PREFIX = "hq-chat:";
const ROUTES: Route[] = ["HQ", "FINANCE", "OPS", "CREATIVE"];

/** Server mode is opt-in, and the server only knows the synthetic Senja outlet for now. */
export const serverChatEnabled = (ws: Workspace) => process.env.NEXT_PUBLIC_CHAT_API === "1" && ws.presetKey === "kedai-kopi-senja";

export function useServerChat(enabled: boolean, ws: Workspace, role: Role) {
  // Threads are tagged with their outlet and role, so switching either never shows the other's messages.
  const scope = `${PREFIX}${ws.id}:${role}:`;
  const [cache, setCache] = useState<{ scope: string; threads: Partial<Record<Route, ViewMessage[]>> }>({ scope, threads: {} });
  const threads = cache.scope === scope ? cache.threads : {};
  const [live, setLive] = useState<Live | null>(null);
  const [error, setError] = useState<ServerChatError | null>(null);
  const busy = useRef(false);
  const offers = useRef(ws.offers);
  useEffect(() => {
    offers.current = ws.offers;
  }, [ws.offers]);

  const key = useCallback((route: Route) => `${scope}${route}`, [scope]);

  /** Replaces one thread with the server's copy; returns false when it could not be read. */
  const reload = useCallback(async (route: Route, conversationId: string): Promise<boolean> => {
    const loaded = await loadConversation(conversationId);
    if (!loaded.ok) {
      if (loaded.error.code === "NOT_FOUND") sessionStorage.removeItem(key(route));
      setError({ route, text: errorText(loaded.error), retry: null });
      return false;
    }
    const messages = toViewMessages(loaded.history, route, offers.current);
    setCache((c) => ({ scope, threads: { ...(c.scope === scope ? c.threads : {}), [route]: messages } }));
    return true;
  }, [key, scope]);

  useEffect(() => {
    if (!enabled) return;
    for (const route of ROUTES) {
      const id = sessionStorage.getItem(key(route));
      // Deferred: the state updates belong to the server's answer, not to the effect body.
      if (id) queueMicrotask(() => void reload(route, id));
    }
  }, [enabled, key, reload]);

  async function run(route: Route, userText: string, body: ChatBody, onRejected?: () => void) {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    setLive({ route, userText, at: Date.now(), turn: null });
    const result = await sendChat(body, (turn) => {
      if (turn.conversationId) sessionStorage.setItem(key(route), turn.conversationId);
      setLive((l) => (l ? { ...l, turn } : l));
    });
    const conversationId = result.turn?.conversationId || sessionStorage.getItem(key(route)) || body.conversationId;
    const reloaded = conversationId ? await reload(route, conversationId) : false;
    if (!result.ok) {
      const code: ChatError["code"] = result.error.code;
      // Same clientMessageId: the server replays the run instead of running it twice.
      const retry = code === "STREAM_INTERRUPTED" || code === "RUN_IN_PROGRESS" ? () => void run(route, userText, body) : null;
      if (!result.turn && code !== "STALE_ACTION") onRejected?.();
      setError({ route, text: errorText(result.error), retry });
    } else if (result.turn.status === "FAILED") {
      // A failed run is replayed as failed, so retrying needs a new message id.
      setError({ route, text: "Agen gagal menyelesaikan permintaan. Tidak ada PO yang disetujui.", retry: () => void run(route, userText, { ...body, clientMessageId: crypto.randomUUID() }) });
    } else if (!reloaded) {
      setError({ route, text: "Balasan diterima tetapi riwayat gagal dimuat. Muat ulang halaman.", retry: null });
    }
    setLive(null);
    busy.current = false;
  }

  return {
    messages: ROUTES.flatMap((r) => threads[r] ?? []),
    live,
    error,
    send(route: Route, message: string, onRejected: () => void) {
      const target = role !== "OWNER" ? undefined : route === "HQ" || route === "ALL" ? ({ mode: "HQ" } as const) : ({ mode: "PERSONAL", agents: [route] } as const);
      void run(route, message, { conversationId: sessionStorage.getItem(key(route)), message, ...(target ? { target: target as Extract<ChatBody, { message: string }>["target"] } : {}), clientMessageId: crypto.randomUUID() }, onRejected);
    },
    choosePrice(priceIdr: number) {
      const conversationId = sessionStorage.getItem(key("HQ"));
      if (!conversationId || busy.current) return;
      void (async () => {
        // The pending plan id and version live on the server's latest run.
        const loaded = await loadConversation(conversationId);
        const last = loaded.ok ? loaded.history.messages.at(-1) : undefined;
        const pending = loaded.ok && last ? loaded.history.runs[last.runId]?.pendingAction : null;
        if (!pending) {
          setError({ route: "HQ", text: errorText({ code: loaded.ok ? "STALE_ACTION" : loaded.error.code, message: "" }), retry: null });
          return;
        }
        await run("HQ", `Pilih harga ${formatRupiah(priceIdr)}`, { conversationId, clientMessageId: crypto.randomUUID(), action: { type: "SELECT_PRICE", planId: pending.planId, version: pending.version, priceIdr } });
      })();
    },
    /** Forgets this browser's thread ids; the server keeps its history. */
    reset() {
      for (const route of ROUTES) sessionStorage.removeItem(key(route));
      setCache({ scope, threads: {} });
      setError(null);
    },
  };
}
