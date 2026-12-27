"use client";

// Chat HQ: a full-screen agent workspace (rail, thread list, thread pane). Threads are the routing targets.
// Replies come from the server: from the AI agents (POST /api/chat) when it has models, else from the rules
// (POST /api/plans/chat). Both store a viable plan as PO drafts, so the draft cards here are the ones in Persetujuan.
// The server keeps the conversation too, so a reload shows it again. A usaha without a server session of its own falls
// back to the browser simulation (runHq / runPlanFromChat).
import Link from "next/link";
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowLeft,
  ArrowUp,
  BellDot,
  Calculator,
  Check,
  CircleAlert,
  ClipboardCheck,
  ClipboardList,
  FolderOpen,
  Image as ImageIcon,
  LayoutDashboard,
  Lock,
  ListChecks,
  Megaphone,
  MessagesSquare,
  Minus,
  Package,
  Paintbrush,
  Plus,
  RotateCcw,
  Search,
  ShoppingBasket,
  ShieldAlert,
  ShieldCheck,
  Square,
  TrendingUp,
  TriangleAlert,
  Workflow,
  X,
} from "lucide-react";
import { formatPct, formatQty, formatRupiah } from "@/lib/umkm-engine";
import {
  priceChoiceText,
  quickPrompts,
  runHq,
  runPlanFromChat,
  type AgentKey,
  type Card,
  type ChatMessage,
  type OpenPlan,
  type PriceQuestion,
  type PromoPlan,
  type Route,
  type Workspace,
} from "@/lib/workspace-model";
import { ApiFailure, api } from "@/lib/api";
import { errorText, followRun, type LiveRun } from "@/lib/ai-chat-view";
import { sendChat, type ChatRequest } from "@/lib/chat-client";
import { loadChatHistory, readChatHistory } from "@/lib/chat-history";
import { closeWrite, isRefusal, openWrite } from "@/lib/pending-writes";
import { loadServerDrafts, useOpenDrafts, useServerDrafts } from "@/lib/server-drafts";
import { currentSession, startDemoSession } from "@/lib/session-role";
import { actions, getState, activeWorkspace } from "@/lib/workspace-store";
import { onDemoReset, resetDemoSession } from "@/lib/demo-reset";
import { PoDraftCard } from "./po-draft-card";
import { PosterSvg } from "./poster";
import { messageOf } from "./server-data";
import { NoticeBar } from "./shell";
import { ThemeToggle } from "./theme-toggle";
import { Btn, Meter, StatusBadge, cx, numCls, tdCls, thCls, useWorkspace } from "./ui";
import { AGENT_NAME, STAFF_THREADS, STEP_STATUS, THREADS, dayStamp, draftsForCard, searchThreads, stepLabel, stepSummary, threadMessages, threadNeedsAction, type ChatView, type ThreadDef } from "./hq-chat-model";
import "./hq-chat.css";

const STEP_MS = 420;
const AGENT_ICON: Record<AgentKey | "STAFF", typeof Workflow> = { STAFF: ListChecks, HQ: Workflow, FINANCE: Calculator, OPS: Package, CREATIVE: Paintbrush };

function Avatar({ agent, size = 36 }: { agent: AgentKey | "STAFF"; size?: number }) {
  const Icon = AGENT_ICON[agent];
  return (
    <span className="hqc-av" data-agent={agent} style={{ width: size, height: size }} aria-hidden="true">
      <Icon size={Math.round(size * 0.5)} strokeWidth={2} />
    </span>
  );
}

/** A reply being revealed step by step; it reaches the chat when it finishes. The AI reports its steps itself (`live`),
 *  so its reply is not revealed again. `commit` is null while the server
 *  still computes it. Only a simulated run can be stopped: the server may already have stored its drafts. */
type Run = { route: Route; userText: string; at: number; preview: ChatMessage[]; shown: number; commit: (() => void) | null; restore: string | null; onServer?: true; live?: LiveRun };
/** One turn for the rules on the server (`body`), for the AI (`ai`), and as a pure transition for the simulation. */
type Turn = { route: Route; userText: string; body: Record<string, unknown>; ai?: ChatRequest; compute: Compute; restore: string | null };
/** A turn the AI did not answer. `text` says why when nothing of it is in the conversation. */
type Unanswered = { turn: Turn; text: string | null };
/** A run stopped before it finished: shown locally, never written to the workspace. */
type Stopped = { id: string; route: Route; userText: string; at: number; steps: ChatMessage["steps"]; shown: number };

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

const STAFF_PROMPTS = [
  { id: "tasks", label: "Tugas saya", prompt: "Tugas apa yang belum selesai?" },
  { id: "promo", label: "Promo aktif", prompt: "Promo apa yang aktif hari ini?" },
];

type Compute = (w: Workspace, role: "OWNER" | "STAFF", now: number) => Workspace;

/** Computes the reply on the current state for preview; the same pure transition is committed later. */
function prepareRun(route: Route, userText: string, compute: Compute, restore: string | null): Run | null {
  const now = Date.now();
  const before = activeWorkspace(getState());
  const after = compute(before, getState().role, now);
  if (after === before) return null;
  return { route, userText, at: now, preview: after.chat.slice(before.chat.length), shown: 0, restore, commit: () => actions.apply((w, rl, t) => compute(w, rl, t)) };
}

/** Shows the owner's message at once, while the server computes the reply. */
function waitForServer({ route, userText, restore }: Turn): Run {
  const at = Date.now();
  return { route, userText, at, preview: [{ id: `run-${at}`, role: "user", route, text: userText, at }], shown: 0, commit: null, restore, onServer: true };
}

export function ChatWorkspace() {
  const { ws, role } = useWorkspace();
  const reduced = usePrefersReducedMotion();
  const uid = useId();
  const [picked, setRoute] = useState<Route>("HQ");
  /** Whether the server answers with the AI. It tells with every history it sends. */
  const [aiOn, setAiOn] = useState(false);
  const staff = role === "STAFF";
  const threads = staff ? STAFF_THREADS : THREADS;
  const route = staff ? "HQ" : picked;
  const [pane, setPane] = useState<"list" | "thread">("thread");
  const [query, setQuery] = useState("");
  const [onlyAction, setOnlyAction] = useState(false);
  const [groupOpen, setGroupOpen] = useState(true);
  const [texts, setTexts] = useState<Partial<Record<Route, string>>>({});
  const [run, setRun] = useState<Run | null>(null);
  const [stopped, setStopped] = useState<Stopped[]>([]);
  const [openSteps, setOpenSteps] = useState<Set<string>>(new Set());
  const [announce, setAnnounce] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const resetRef = useRef<HTMLDialogElement>(null);
  const [now] = useState(() => Date.now());
  const server = useServerDrafts(ws.presetKey);
  const view: ChatView = { chat: ws.chat, drafts: [...server.drafts, ...ws.drafts] };
  /** A turn that waits for a demo session, because the server had none. */
  const [waiting, setWaiting] = useState<Turn | null>(null);
  /** A turn that turned out to be answered already, above. Only the owner decides to ask it again. */
  const [repeated, setRepeated] = useState<Turn | null>(null);
  const [unanswered, setUnanswered] = useState<Unanswered | null>(null);
  /** The server turn in flight, and its reply once it arrived but is still being revealed. */
  const active = useRef(0);
  const unsaved = useRef<(() => void) | null>(null);
  const mounted = useRef(true);
  const [history, setHistory] = useState<"loading" | "ready" | "failed">("loading");

  const thread = threads.find((t) => t.route === route)!;
  const text = texts[route] ?? "";
  const setText = (v: string) => setTexts((m) => ({ ...m, [route]: v }));
  const running = !!run;
  /** The rules only plan promos, which is up to the owner, so staff have nobody to ask without the AI. */
  const staffOff = staff && !aiOn && history === "ready";
  const busy = running || staffOff || history === "loading"; // a turn sent before the history arrived could show twice
  const runningHere = run?.route === route;
  const replySteps = run?.preview.find((m) => m.role === "agent")?.steps ?? [];
  const steps = run?.live ? [...run.live.ended, ...run.live.now.map(({ agent, tool }) => ({ agent, tool, status: "ok" as const, summary: "", ms: 0 }))] : replySteps;
  const shownSteps = run?.live ? run.live.ended.length : (run?.shown ?? 0);

  // Reveal the run's steps, then commit it to the store (reduced motion: at once).
  useEffect(() => {
    if (!run?.commit) return;
    const { commit } = run;
    const done = !!run.live || run.shown > steps.length;
    const t = window.setTimeout(
      () => {
        if (done || reduced) {
          commit();
          setRun(null);
          setAnnounce("Balasan agen selesai.");
        } else setRun((r) => (r ? { ...r, shown: r.shown + 1 } : r));
      },
      done || reduced ? 0 : STEP_MS,
    );
    return () => window.clearTimeout(t);
  }, [run, steps.length, reduced]);

  // Leaving mid-run discards a simulated run, like Stop. A server reply may have stored drafts, so it is kept.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      unsaved.current?.();
    };
  }, []);

  const readHistory = useCallback(
    () =>
      loadChatHistory().then(
        (ai) => {
          setAiOn(ai);
          setHistory("ready");
          return ai;
        },
        (e: unknown) => {
          setHistory(e instanceof ApiFailure && e.status === 401 ? "ready" : "failed"); // signed out: nothing is stored yet
          return false;
        },
      ),
    [],
  );
  const reloadHistory = useCallback(() => {
    setHistory("loading");
    return readHistory();
  }, [readHistory]);
  useEffect(() => {
    void readHistory();
    return onDemoReset(() => void reloadHistory());
  }, [readHistory, reloadHistory, role]);

  async function start(turn: Turn, answerBy: "AI" | "RULES" = aiOn && turn.ai ? "AI" : "RULES") {
    if (busy) return;
    const next = waitForServer(turn);
    const { at } = next;
    active.current = at;
    setWaiting(null);
    setRepeated(null);
    setUnanswered(null);
    setAnnounce(`${AGENT_NAME[threads.find((t) => t.route === turn.route)!.agent]} sedang bekerja.`);
    const simulate = () => setRun(prepareRun(turn.route, turn.userText, turn.compute, turn.restore));
    const { presetKey } = ws;
    if (presetKey === "custom") return simulate();

    setRun(next);
    actions.dismissNotice(); // an error from the previous try no longer applies
    try {
      const session = await currentSession();
      if (session.workspace.presetKey !== presetKey) return active.current === at ? simulate() : undefined;
      if (answerBy === "AI" && (await askAi(turn, at, presetKey, session))) return;
      // The same message sent again after a lost answer, also after a reload, returns the first reply instead of a second plan.
      const clientMessageId = await openWrite("/api/plans/chat", turn.body);
      const reply = await api<{ messages: ChatMessage[]; plan: PromoPlan | null }>("/api/plans/chat", { body: { ...turn.body, clientMessageId } }).catch((e: unknown) => {
        if (isRefusal(e)) closeWrite(clientMessageId);
        throw e;
      });
      closeWrite(clientMessageId);
      // The conversation already shows this very reply. One click is one request: nothing is sent again by itself.
      if (mounted.current && active.current === at && reply.messages.every((m) => ws.chat.some((x) => x.id === m.id))) {
        setRun(null);
        setRepeated(turn);
        return setAnnounce("Pesan ini sudah dijawab sebelumnya. Tidak ada rencana baru.");
      }
      // The cards need their drafts. If this read fails the reply still shows, with a link to Persetujuan.
      if (reply.plan) await loadServerDrafts(session).catch(() => undefined);
      const commit = () => {
        unsaved.current = null;
        actions.addChatReply(presetKey, reply);
      };
      if (!mounted.current) {
        commit();
        return void loadChatHistory().catch(() => undefined); // a load that began before this turn was stored must not win
      }
      if (active.current !== at) return; // the demo was reset meanwhile
      unsaved.current = commit;
      setRun((r) => (r ? { ...r, preview: reply.messages, commit } : r));
    } catch (e) {
      if (!mounted.current || active.current !== at) return;
      if (e instanceof ApiFailure && e.status === 403) return simulate(); // STAFF: refused and audited there, explained here
      setRun(null);
      if (e instanceof ApiFailure && e.status === 401) return setWaiting(turn);
      actions.notifyError(e instanceof ApiFailure && e.status === 0 ? "Server tidak menjawab. Kirim ulang pesan yang sama; rencana yang sudah tersimpan tidak dibuat dua kali." : messageOf(e));
      if (turn.restore) setTexts((m) => (m[turn.route] ? m : { ...m, [turn.route]: turn.restore! }));
    }
  }

  /** One turn for the AI. False when the server has no models after all: the rules then answer the same message. */
  async function askAi(turn: Turn, at: number, presetKey: string, session: Awaited<ReturnType<typeof currentSession>>): Promise<boolean> {
    const isCurrent = () => mounted.current && active.current === at;
    const clientMessageId = await openWrite("/api/chat", turn.ai);
    let sent: Awaited<ReturnType<typeof sendChat>>;
    try {
      sent = await sendChat({ ...turn.ai!, clientMessageId }, (event) => {
        if (!isCurrent()) return;
        if (event.type === "agent.started") setAnnounce(`${AGENT_NAME[event.agent]} sedang bekerja.`);
        setRun((r) => (r ? { ...r, live: followRun(r.live ?? { ended: [], now: [] }, event) } : r));
      });
    } catch (e) {
      if (!(e instanceof ApiFailure) || e.status === 401) throw e;
      if (isRefusal(e) && e.code !== "RUN_IN_PROGRESS") closeWrite(clientMessageId);
      if (e.code === "AI_UNAVAILABLE") {
        closeWrite(clientMessageId);
        setAiOn(false);
        return false;
      }
      if (!isCurrent()) return true;
      setRun(null);
      if (e.code === "STALE_ACTION" || e.code === "PLAN_CHANGED") {
        actions.notifyError(errorText(e));
        void reloadHistory(); // the card that was clicked no longer asks
      } else if (e.code === "RATE_LIMITED") {
        setUnanswered({ turn, text: errorText(e) });
      } else {
        actions.notifyError(errorText(e));
        if (turn.restore) setTexts((m) => (m[turn.route] ? m : { ...m, [turn.route]: turn.restore! }));
      }
      return true;
    }
    closeWrite(clientMessageId);
    // The reply is stored by now. The drafts first: the cards in it point to them.
    if (session.actor.role === "OWNER") await loadServerDrafts(session).catch(() => undefined);
    const history = await readChatHistory().catch(() => null);
    if (active.current !== at) return true; // the demo was reset meanwhile
    const isReply = (m: ChatMessage) => m.ai?.runId === sent.runId && m.role === "agent";
    const commit = () => {
      unsaved.current = null;
      if (history) actions.mergeServerChat(presetKey, history.items);
      if (sent.status === "FAILED" && mounted.current) setUnanswered({ turn, text: null });
    };
    if (!mounted.current) commit();
    else if (!history) {
      setRun(null);
      setHistory("failed");
    } else if (ws.chat.some(isReply)) {
      setRun(null);
      setRepeated(turn);
      setAnnounce("Pesan ini sudah dijawab sebelumnya. Tidak ada rencana baru.");
    } else {
      unsaved.current = commit;
      setRun((r) => (r ? { ...r, preview: [...r.preview, ...history.items.filter(isReply)], commit } : r));
    }
    return true;
  }

  async function startDemo(turn: Turn) {
    try {
      await startDemoSession({ presetKey: ws.presetKey });
    } catch (e) {
      return actions.notifyError(messageOf(e));
    }
    const ai = await reloadHistory(); // drops what an expired demo left here
    await start(turn, ai && turn.ai ? "AI" : "RULES");
  }

  function send(raw: string) {
    const p = raw.trim();
    if (!p || p.length > 500 || busy) return;
    // The AI goes on with the thread of this agent.
    const conversationId = threadMessages(ws, route).findLast((m) => m.ai)?.ai?.conversationId ?? null;
    const target = role === "STAFF" ? {} : { target: route === "HQ" || route === "ALL" ? { mode: "HQ" as const } : { mode: "PERSONAL" as const, agents: [route] as [typeof route] } };
    void start({ route, userText: p, body: { route, message: p }, ai: { conversationId, message: p, ...target }, compute: (w, rl, now) => runHq(w, p, route, { role: rl, now }), restore: raw });
    setText("");
  }

  function choosePrice({ offerName, replaces, question, ...plan }: PriceChoice) {
    if (busy) return;
    const userText = priceChoiceText(plan.priceIdr, plan.targetQty, offerName, replaces);
    // The server replaces only the plan this card showed, and refuses when another one is open by now.
    const body = { action: { type: "SELECT_PRICE", ...plan, replaces: replaces ? { planId: replaces.planId, version: replaces.version } : null } };
    const ai = question && { conversationId: question.conversationId, action: { type: "SELECT_PRICE" as const, planId: question.planId, version: question.version, priceIdr: plan.priceIdr } };
    void start({ route: "HQ", userText, body, ai, compute: (w, rl, now) => runPlanFromChat(w, plan, userText, { role: rl, now }), restore: null });
  }

  function stop(e: React.MouseEvent) {
    // The send button takes this one's place in the same commit; cancel the click so it cannot submit.
    e.preventDefault();
    if (!run) return;
    const agent = run.preview.find((m) => m.role === "agent");
    setStopped((s) => [...s, { id: `stop-${run.at}`, route: run.route, userText: run.preview.find((m) => m.role === "user")?.text ?? run.userText, at: run.at, steps: agent?.steps, shown: Math.min(run.shown, agent?.steps?.length ?? 0) }]);
    if (run.restore && !texts[run.route]) setTexts((m) => ({ ...m, [run.route]: run.restore! }));
    setRun(null);
    setAnnounce("Dihentikan. Tidak ada perubahan yang disimpan.");
    input.current?.focus();
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      send(text);
    }
  }

  function openThread(r: Route) {
    setRoute(r);
    setPane("thread");
  }

  // Messages of this thread: saved ones, locally stopped runs, then the run in progress.
  type Item = { kind: "msg"; m: ChatMessage } | { kind: "stopped"; s: Stopped } | { kind: "run" };
  const itemAt = (it: Item) => (it.kind === "msg" ? it.m.at : it.kind === "stopped" ? it.s.at : (run?.at ?? 0));
  const items: Item[] = [
    ...threadMessages(ws, route).map((m): Item => ({ kind: "msg", m })),
    ...stopped.filter((s) => s.route === route).map((s): Item => ({ kind: "stopped", s })),
  ].sort((a, b) => itemAt(a) - itemAt(b));
  if (runningHere) items.push({ kind: "run" });

  const lastKey = `${route}:${ws.chat.length}:${stopped.length}:${run?.shown ?? -1}:${run?.live ? steps.length + shownSteps : 0}:${repeated ? 1 : 0}:${unanswered ? 1 : 0}`;
  const lastRoute = useRef(route);
  const lastHistory = useRef(history);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const jump = lastRoute.current !== route || lastHistory.current !== "ready" || reduced; // the stored conversation opens at its end
    lastRoute.current = route;
    lastHistory.current = history;
    el.scrollTo({ top: el.scrollHeight, behavior: jump ? "auto" : "smooth" });
  }, [lastKey, route, reduced, pane, history]);

  const visible = searchThreads(view, query, onlyAction, threads);
  const actionCount = threads.filter((t) => threadNeedsAction(view, t.route)).length;
  const pending = useOpenDrafts();
  const chips = staff ? STAFF_PROMPTS : quickPrompts(ws);
  const lastItem = items.at(-1);
  /** Asked before the page was opened again, and the server still works on it. */
  const isPending = !running && lastItem?.kind === "msg" && lastItem.m.role === "user" && !!lastItem.m.ai;

  function listKeys(e: KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const els = Array.from(list.current?.querySelectorAll<HTMLButtonElement>("[data-thread]") ?? []);
    const i = els.indexOf(document.activeElement as HTMLButtonElement);
    const next = els[e.key === "ArrowDown" ? Math.min(i + 1, els.length - 1) : i - 1];
    if (next) {
      e.preventDefault();
      next.focus();
    } else if (e.key === "ArrowUp" && i === 0) {
      e.preventDefault();
      document.getElementById(`${uid}-search`)?.focus();
    }
  }

  function searchKeys(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      list.current?.querySelector<HTMLButtonElement>("[data-thread]")?.focus();
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing && visible[0]) {
      e.preventDefault();
      openThread(visible[0].route);
    }
  }

  const toggleStep = (k: string) =>
    setOpenSteps((o) => {
      const n = new Set(o);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  return (
    <div className="hqc d-app" data-pane={pane}>
      <nav className="hqc-rail" aria-label="Navigasi Chat HQ">
        <Link href={staff ? "/dashboard/pos" : "/dashboard"} className="hqc-rail-btn">
          {staff ? <ShoppingBasket size={19} aria-hidden="true" /> : <LayoutDashboard size={19} aria-hidden="true" />}
          <span>{staff ? "POS" : "Ringkasan"}</span>
        </Link>
        <button type="button" className="hqc-rail-btn" aria-current="page" onClick={() => setPane("list")}>
          <MessagesSquare size={19} aria-hidden="true" />
          <span>Chat</span>
        </button>
        <Link href={staff ? "/dashboard/tasks" : "/dashboard/approvals"} className="hqc-rail-btn">
          {staff ? <ClipboardList size={19} aria-hidden="true" /> : <ClipboardCheck size={19} aria-hidden="true" />}
          <span>{staff ? "Tugas" : "Antrean"}</span>
          {!staff && pending ? (
            <b className="hqc-badge" aria-label={`${pending} draf perlu tindakan`}>
              {pending}
            </b>
          ) : null}
        </Link>
        <span className="hqc-rail-gap" />
        <ThemeToggle className="hqc-rail-btn" showLabel />
        <button type="button" className="hqc-rail-btn" onClick={() => resetRef.current?.showModal()}>
          <RotateCcw size={18} aria-hidden="true" />
          <span>Reset</span>
        </button>
      </nav>

      <aside className="hqc-side" aria-label="Daftar percakapan">
        <div className="hqc-side-top">
          <div className="hqc-search">
            <Search size={16} aria-hidden="true" />
            <label htmlFor={`${uid}-search`} className="sr-only">
              Cari percakapan
            </label>
            <input id={`${uid}-search`} type="search" placeholder="Cari percakapan" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={searchKeys} autoComplete="off" />
          </div>
        </div>
        <div className="hqc-tabs" role="group" aria-label="Saring percakapan">
          <button type="button" aria-pressed={!onlyAction} onClick={() => setOnlyAction(false)}>
            <MessagesSquare size={14} aria-hidden="true" /> Semua
          </button>
          <button type="button" aria-pressed={onlyAction} onClick={() => setOnlyAction(true)}>
            <BellDot size={14} aria-hidden="true" /> Perlu tindakan
            {actionCount ? <b className="hqc-count">{actionCount}</b> : null}
          </button>
        </div>
        <div className="hqc-list" ref={list} onKeyDown={listKeys}>
          {visible.length === 0 ? (
            <div className="hqc-empty-list">
              <p>{query ? `Tidak ada percakapan untuk “${query}”.` : "Tidak ada yang perlu ditindak."}</p>
              <button
                type="button"
                className="hqc-btn"
                onClick={() => {
                  setQuery("");
                  setOnlyAction(false);
                }}
              >
                Tampilkan semua
              </button>
            </div>
          ) : (
            <div className="hqc-group">
              <button type="button" className="hqc-group-head" aria-expanded={groupOpen || !!query} onClick={() => setGroupOpen((v) => !v)}>
                <FolderOpen size={15} aria-hidden="true" />
                <span>{ws.name}</span>
                {groupOpen || query ? <Minus size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
              </button>
              {groupOpen || query ? (
                <ul>
                  {visible.map((t) => (
                    <ThreadItem key={t.route} t={t} view={view} now={now} current={t.route === route} running={run?.route === t.route} onOpen={() => openThread(t.route)} />
                  ))}
                </ul>
              ) : null}
            </div>
          )}
        </div>
      </aside>

      <section className="hqc-main" aria-label={`Percakapan ${thread.title}`}>
        <header className="hqc-head">
          <button type="button" className="hqc-icon-btn hqc-back" aria-label="Kembali ke daftar percakapan" onClick={() => setPane("list")}>
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
          <Avatar agent={thread.agent} size={28} />
          <p className="hqc-head-title">
            <b>{thread.title}</b>
            <span className="hqc-role">{thread.role}</span>
          </p>
          <span className="hqc-tag">Data contoh</span>
          {server.known && !server.linked && (server.signedIn || ws.presetKey === "custom") ? (
            <span className="hqc-tag" title="Sesi server milik usaha lain, jadi draf dari sini tidak masuk Persetujuan.">
              Simulasi browser
            </span>
          ) : null}
          <span className={cx("hqc-tag", role === "OWNER" ? "is-owner" : "is-staff")}>
            {role === "OWNER" ? <ShieldCheck size={13} aria-hidden="true" /> : <Lock size={13} aria-hidden="true" />}
            {role === "OWNER" ? "Pemilik" : "Staf"}
          </span>
        </header>
        <NoticeBar />

        <div className="hqc-thread" ref={scroller}>
          {history === "failed" ? (
            <div className="hqc-empty-list" role="status">
              <p>Percakapan yang tersimpan belum bisa dimuat.</p>
              <button type="button" className="hqc-btn" onClick={() => void reloadHistory()}>
                Coba lagi
              </button>
            </div>
          ) : null}
          {items.length === 0 && history === "loading" ? (
            <p className="hqc-time" role="status">
              Memuat percakapan…
            </p>
          ) : items.length === 0 && waiting?.route !== route ? (
            <div className="hqc-empty">
              <Avatar agent={thread.agent} size={44} />
              <p className="hqc-empty-title">{staffOff ? "Asisten Staf belum aktif" : route === "HQ" && !staff ? `Rencana promo apa untuk ${ws.name}?` : `Tanya ${thread.title} tentang ${ws.name}`}</p>
              {staffOff ? (
                <p className="hqc-time">{server.linked ? "Asisten ini butuh model AI. Stok bahan ada di POS, dan pekerjaanmu ada di Tugas." : "Mulai sesi demo dulu di halaman POS."}</p>
              ) : chips.length ? (
                <div className="hqc-suggest" role="group" aria-label="Contoh permintaan">
                  {chips.map((c) => (
                    <button key={c.id} type="button" className="hqc-chip" disabled={busy} onClick={() => send(c.prompt)}>
                      {c.label}
                    </button>
                  ))}
                </div>
              ) : (
                <Link href="/dashboard/data" className="hqc-link">
                  Tambahkan produk dan komponen di Data Usaha
                </Link>
              )}
            </div>
          ) : (
            items.map((it, i) => {
              const prev = items[i - 1];
              const stamp = dayStamp(itemAt(it), now);
              const showStamp = !prev || dayStamp(itemAt(prev), now) !== stamp;
              return (
                <Fragment key={it.kind === "msg" ? it.m.id : it.kind === "stopped" ? it.s.id : "run"}>
                  {showStamp ? <p className="hqc-time">{stamp}</p> : null}
                  {it.kind === "msg" ? (
                    it.m.role === "user" ? (
                      <OwnerBubble text={it.m.text} />
                    ) : (
                      <AgentReply m={it.m} byRules={aiOn && !it.m.ai && !!it.m.onServer} open={openSteps} toggle={toggleStep} onChoose={choosePrice} disabled={busy} />
                    )
                  ) : it.kind === "stopped" ? (
                    <>
                      <OwnerBubble text={it.s.userText} />
                      <div className="hqc-msg is-agent">
                        {it.s.steps?.length ? <Steps id={it.s.id} steps={it.s.steps} shown={it.s.shown} stopped open={openSteps} toggle={toggleStep} /> : null}
                        <p className="hqc-bubble is-cancelled">Dihentikan. Tidak ada rencana, draf PO atau poster yang disimpan dari permintaan ini.</p>
                      </div>
                    </>
                  ) : (
                    <>
                      {run!.preview.filter((m) => m.role === "user").map((m) => (
                        <OwnerBubble key={m.id} text={m.text} live />
                      ))}
                      <div className="hqc-msg is-agent is-live">
                        {steps.length ? <Steps id="run" steps={steps} shown={shownSteps} running open={openSteps} toggle={toggleStep} /> : null}
                        <p className="hqc-typing" aria-hidden="true">
                          <i />
                          <i />
                          <i />
                        </p>
                      </div>
                    </>
                  )}
                </Fragment>
              );
            })
          )}
          {waiting?.route === route && !running ? (
            <>
              <OwnerBubble text={waiting.userText} />
              <div className="hqc-msg is-agent">
                <p className="hqc-bubble">Rencana dan draf PO disimpan di server. Mulai sesi demo untuk membuat outlet contoh milikmu sendiri, lalu pesan ini langsung dikirim.</p>
                <Btn variant="primary" className="self-start" onClick={() => startDemo(waiting)}>
                  Mulai sesi demo
                </Btn>
              </div>
            </>
          ) : null}
          {isPending ? (
            <div className="hqc-msg is-agent" role="status">
              <p className="hqc-bubble">Permintaan ini masih diproses di server.</p>
              <Btn className="self-start" onClick={() => void reloadHistory()}>
                Muat jawaban
              </Btn>
            </div>
          ) : null}
          {unanswered?.turn.route === route && !running ? (
            <>
              {unanswered.text ? <OwnerBubble text={unanswered.turn.userText} /> : null}
              <div className="hqc-msg is-agent" role="status">
                <p className="hqc-bubble">
                  {unanswered.text ?? "Agen AI gagal menjawab dan tidak ada yang disimpan."}
                  {role === "OWNER" ? " Pesan ini bisa dijawab dengan perhitungan berbasis aturan, tanpa AI." : ""}
                </p>
                <div className="flex flex-wrap gap-2">
                  {role === "OWNER" ? (
                    <Btn variant="primary" onClick={() => start(unanswered.turn, "RULES")}>
                      Jawab tanpa AI
                    </Btn>
                  ) : null}
                  {/* A price choice is spent once the AI took it. */}
                  {unanswered.text || !("action" in unanswered.turn.ai!) ? <Btn onClick={() => start(unanswered.turn)}>Coba AI lagi</Btn> : null}
                </div>
              </div>
            </>
          ) : null}
          {repeated?.route === route && !running ? (
            <div className="hqc-msg is-agent">
              <p className="hqc-bubble">Pesan “{repeated.userText}” sudah dijawab sebelumnya dan balasannya ada di atas, jadi tidak ada yang dibuat ulang.</p>
              <Btn className="self-start" onClick={() => start(repeated)}>
                Kirim sebagai pesan baru
              </Btn>
            </div>
          ) : null}
        </div>

        <form
          className="hqc-composer"
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
        >
          <label htmlFor={`${uid}-input`} className="sr-only">
            Pesan untuk {thread.title}
          </label>
          <textarea
            id={`${uid}-input`}
            ref={input}
            rows={1}
            value={text}
            maxLength={500}
            disabled={staffOff}
            placeholder={staffOff ? "Asisten Staf belum aktif" : `Kirim pesan ke ${thread.title}`}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
          />
          {text.length > 400 ? <span className="hqc-counter">{text.length}/500</span> : null}
          {runningHere && !run?.onServer ? (
            <button key="stop" type="button" className="hqc-send is-stop" aria-label="Hentikan" title="Hentikan" onClick={stop}>
              <Square size={13} fill="currentColor" aria-hidden="true" />
            </button>
          ) : (
            <button key="send" type="submit" className="hqc-send" aria-label="Kirim" title={running ? "Tunggu agen selesai" : "Kirim"} disabled={!text.trim() || busy}>
              <ArrowUp size={17} aria-hidden="true" />
            </button>
          )}
        </form>
        <p className="hqc-foot">
          {aiOn && server.linked ? (
            <>
              <b>Dijawab agen AI.</b> Angka dihitung dari data usaha dengan aturan tetap.{role === "OWNER" ? " PO tetap menunggu persetujuanmu." : ""}
            </>
          ) : staff ? null : (
            <>
              <b>Demo berbasis aturan.</b> Balasan dihitung dari data usaha dan aturan tetap, belum memakai model AI.
            </>
          )}
        </p>
      </section>

      <p className="sr-only" aria-live="polite">
        {announce}
      </p>

      <dialog ref={resetRef} className="d-dialog w-[min(420px,calc(100vw-32px))] rounded-[16px] border border-[var(--d-line)] bg-[var(--d-surface)] p-0 text-[var(--d-ink)] shadow-[0_24px_60px_rgba(0,0,0,0.2)]">
        <form method="dialog" className="flex flex-col gap-4 p-5">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold">
            <RotateCcw className="size-4" aria-hidden="true" />
            Reset sesi demo
          </h2>
          <p className="text-[14px] text-[var(--d-mute)]">Percakapan, rencana dan poster kembali ke data awal. Transaksi POS, stok, draf PO, PO, evaluasi, laporan dan audit log di server juga diganti outlet contoh baru.</p>
          <div className="flex justify-end gap-2">
            <Btn type="submit" value="cancel">
              Batal
            </Btn>
            <Btn
              type="submit"
              variant="danger"
              icon={RotateCcw}
              onClick={() => {
                active.current = 0;
                unsaved.current = null;
                setWaiting(null);
                setRepeated(null);
                setUnanswered(null);
                setRun(null);
                setStopped([]);
                setTexts({});
                void resetDemoSession();
              }}
            >
              Reset sesi
            </Btn>
          </div>
        </form>
      </dialog>
    </div>
  );
}

function ThreadItem({ t, view, now, current, running, onOpen }: { t: ThreadDef; view: ChatView; now: number; current: boolean; running: boolean; onOpen: () => void }) {
  const last = threadMessages(view, t.route).at(-1);
  const act = threadNeedsAction(view, t.route);
  return (
    <li>
      <button type="button" data-thread="" className="hqc-item" aria-current={current ? "true" : undefined} onClick={onOpen}>
        <Avatar agent={t.agent} />
        <span className="hqc-item-main">
          <span className="hqc-item-top">
            <b>{t.title}</b>
            <span className="hqc-role">{t.role}</span>
            <time>{last ? dayStamp(last.at, now, true) : ""}</time>
          </span>
          <span className="hqc-item-prev">
            {act ? <span className="hqc-flag">Tindakan</span> : null}
            {running ? "Sedang bekerja…" : last ? last.text : "Belum ada pesan"}
          </span>
        </span>
      </button>
    </li>
  );
}

function OwnerBubble({ text, live = false }: { text: string; live?: boolean }) {
  return (
    <div className={cx("hqc-msg is-owner", live && "is-live")}>
      <p className="hqc-bubble">{text}</p>
    </div>
  );
}

type PriceChoice = { offerId: string; offerName: string; targetQty: number; priceIdr: number; budgetIdr: number | null; replaces: OpenPlan | null; question?: PriceQuestion };

function AgentReply({ m, byRules, open, toggle, onChoose, disabled }: { m: ChatMessage; byRules: boolean; open: Set<string>; toggle: (k: string) => void; onChoose: (choice: PriceChoice) => void; disabled: boolean }) {
  const steps = m.steps ?? [];
  return (
    <div className="hqc-msg is-agent">
      {steps.length ? <Steps id={m.id} steps={steps} shown={steps.length} open={open} toggle={toggle} /> : null}
      <p className={cx("hqc-bubble", m.status === "FAILED" && "is-failed")}>{m.text}</p>
      {byRules ? <p className="text-[12px] text-[var(--d-mute)]">Berbasis aturan, tanpa AI</p> : null}
      {m.cards?.map((c, i) => (
        <CardView key={i} card={c} onChoose={onChoose} disabled={disabled} />
      ))}
    </div>
  );
}

function Steps({ id, steps, shown, running = false, stopped = false, open, toggle }: { id: string; steps: NonNullable<ChatMessage["steps"]>; shown: number; running?: boolean; stopped?: boolean; open: Set<string>; toggle: (k: string) => void }) {
  const done = Math.min(shown, steps.length);
  const list = running ? steps.slice(0, Math.min(done + 1, steps.length)) : steps;
  return (
    <div className={cx("hqc-steps", running && "is-live")}>
      <p className="hqc-steps-sum">{stepSummary(steps.slice(0, running || stopped ? done : steps.length))}</p>
      <ol>
        {list.map((st, i) => {
          const isRunning = running && i === done;
          const isCancelled = stopped && i >= done;
          const key = `${id}:${i}`;
          const isOpen = open.has(key) && !isRunning && !isCancelled;
          const status = isRunning ? "Berjalan" : isCancelled ? "Dibatalkan" : STEP_STATUS[st.status];
          const tone = isRunning ? "wait" : isCancelled ? "off" : st.status;
          const body = (
            <>
              <Avatar agent={st.agent} size={22} />
              <span className="hqc-step-main">
                <span className="hqc-step-label">
                  {AGENT_NAME[st.agent]} · {stepLabel(st.tool)}
                </span>
                {isCancelled ? null : <span className="hqc-step-result">{isRunning ? "Sedang diproses" : st.summary}</span>}
              </span>
              <span className={`hqc-step-status is-${tone}`}>{status}</span>
              {!isRunning && !isCancelled ? (
                <span className="hqc-step-toggle" aria-hidden="true">
                  {isOpen ? <Minus size={14} /> : <Plus size={14} />}
                </span>
              ) : null}
            </>
          );
          return (
            <li key={key} className="hqc-step">
              {!isRunning && !isCancelled ? (
                <button type="button" className="hqc-step-row" aria-expanded={isOpen} onClick={() => toggle(key)}>
                  {body}
                </button>
              ) : (
                <div className="hqc-step-row">{body}</div>
              )}
              {isOpen ? (
                <p className="hqc-step-detail">
                  Fungsi <code>{st.tool}</code> · {st.ms.toFixed(st.ms < 10 ? 2 : 0).replace(".", ",")} ms hitung
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function CardShell({ icon: Icon, title, tone = "default", children }: { icon: typeof Check; title: string; tone?: "default" | "danger" | "warn"; children: React.ReactNode }) {
  return (
    <section
      className={cx(
        "overflow-hidden rounded-[14px] border bg-[var(--d-surface)]",
        tone === "danger" ? "border-[var(--d-danger-line)]" : tone === "warn" ? "border-[var(--d-warn-line)]" : "border-[var(--d-line)]"
      )}
    >
      <h3 className="flex items-center gap-2 border-b border-[var(--d-line)] px-4 py-2.5 text-[13.5px] font-semibold">
        <Icon className={cx("size-4", tone === "danger" ? "text-[var(--d-danger)]" : tone === "warn" ? "text-[var(--d-warn)]" : "text-[var(--d-mute)]")} aria-hidden="true" />
        {title}
      </h3>
      {children}
    </section>
  );
}

function CardView({ card, onChoose, disabled }: { card: Card; onChoose: (choice: PriceChoice) => void; disabled: boolean }) {
  const { ws, role } = useWorkspace();
  const { drafts } = useServerDrafts(ws.presetKey);
  switch (card.type) {
    case "clarify":
      return (
        <CardShell icon={CircleAlert} title="Data yang dibutuhkan" tone="warn">
          <ul className="flex flex-col gap-1.5 px-4 py-3 text-[14px]">
            {card.missing.map((x) => (
              <li key={x} className="flex items-start gap-2">
                <span className="mt-2 size-1.5 shrink-0 rounded-full bg-[var(--d-warn)]" aria-hidden="true" />
                {x}
              </li>
            ))}
          </ul>
          {card.href ? (
            <div className="border-t border-[var(--d-line)] px-4 py-2.5">
              <Link href={card.href} className="text-[14px] font-medium text-[var(--d-agent)] underline underline-offset-4">
                {card.hrefLabel}
              </Link>
            </div>
          ) : null}
        </CardShell>
      );
    case "guardrail":
      return (
        <CardShell icon={ShieldAlert} title="Ditolak guardrail kebijakan" tone="danger">
          <div className="flex flex-col gap-2 px-4 py-3 text-[14px]">
            <p>{card.reason}</p>
            <p className="font-mono text-[12.5px] text-[var(--d-mute)]">
              Draf PO baru: 0 · PO tercatat: {ws.purchaseOrders.length + drafts.filter((d) => d.status === "EXECUTED").length} · margin min. {formatPct(ws.policy.marginThresholdPct, Number.isInteger(ws.policy.marginThresholdPct) ? 0 : 2)}
            </p>
          </div>
        </CardShell>
      );
    case "pricing": {
      const needsNewPrompt = card.actionable && card.budgetIdr === undefined;
      return (
        <CardShell icon={TriangleAlert} title="Trade-off harga" tone="warn">
          <dl className="grid grid-cols-2 gap-px bg-[var(--d-line)] sm:grid-cols-4">
            <Stat k="HPP/paket" v={formatRupiah(card.hppIdr)} />
            <Stat k="Harga diuji" v={formatRupiah(card.priceIdr)} />
            <Stat k="Margin kotor" v={formatPct(card.marginPct)} tone="danger" />
            <Stat k="Batas bawah" v={formatRupiah(card.minPriceIdr)} />
          </dl>
          <div className="flex flex-col gap-2 px-4 py-3">
            <p className="text-[13px] text-[var(--d-mute)]">Pilih harga praktis (margin min. {formatPct(card.thresholdPct, 0)}):</p>
            <div className="grid gap-2 sm:grid-cols-3">
              {card.options.map((o) => (
                <button
                  key={o.priceIdr}
                  type="button"
                  disabled={!card.actionable || needsNewPrompt || disabled}
                  onClick={() => onChoose({ offerId: card.offerId, offerName: card.offerName, targetQty: card.targetQty, priceIdr: o.priceIdr, budgetIdr: card.budgetIdr ?? null, replaces: card.replaces ?? null, question: card.question })}
                  className="flex flex-col items-start rounded-[10px] border border-[var(--d-line-strong)] px-3 py-2.5 text-left transition-colors hover:border-[var(--d-ink)] hover:bg-[var(--d-soft)] disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-[var(--d-line-strong)] disabled:hover:bg-transparent"
                >
                  <span className="text-[17px] font-semibold tabular-nums">{formatRupiah(o.priceIdr)}</span>
                  <span className="text-[13px] tabular-nums text-[var(--d-ok)]">Margin {formatPct(o.marginPct)}</span>
                </button>
              ))}
            </div>
            {card.closed ? <p className="text-[12.5px] text-[var(--d-mute)]">Pertanyaan ini sudah lewat. Kirim tujuan baru untuk menghitung ulang.</p> : !card.actionable ? <p className="text-[12.5px] text-[var(--d-mute)]">Pilih rute HQ Orchestrator untuk menghitung ulang dengan harga baru.</p> : null}
            {card.replaces ? <p className="text-[12.5px] text-[var(--d-mute)]">Harga yang dipilih menggantikan rencana v{card.replaces.version} ({card.replaces.targetQty} paket, {formatRupiah(card.replaces.priceIdr)}) yang masih terbuka.</p> : null}
            {needsNewPrompt ? <p className="text-[12.5px] text-[var(--d-mute)]">Kirim ulang tujuan promo untuk memuat batas belanjanya.</p> : null}
          </div>
        </CardShell>
      );
    }
    case "replace": {
      const { offerId, offerName, targetQty, priceIdr, budgetIdr, replaces, question } = card;
      return (
        <CardShell icon={RotateCcw} title={`Ganti rencana ${offerName}?`} tone="warn">
          <dl className="grid grid-cols-2 gap-px bg-[var(--d-line)]">
            <Stat k={`Sekarang, v${replaces.version}`} v={`${replaces.targetQty} × ${formatRupiah(replaces.priceIdr)}`} />
            <Stat k="Rencana baru" v={`${targetQty} × ${formatRupiah(priceIdr)}`} />
          </dl>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
            <Btn onClick={() => onChoose({ offerId, offerName, targetQty, priceIdr, budgetIdr, replaces, question })} disabled={disabled}>
              Gantikan rencana v{replaces.version}
            </Btn>
            {/* A plan the stock already covers has no draft to decide on. */}
            {drafts.some((d) => d.planId === replaces.planId) ? (
              <Link href="/dashboard/approvals" className="text-[14px] font-medium text-[var(--d-agent)] underline underline-offset-4">
                Buka Persetujuan
              </Link>
            ) : null}
          </div>
        </CardShell>
      );
    }
    case "margin":
      return (
        <CardShell icon={Check} title={`HPP & margin · ${card.offerName}`}>
          <div className="d-scroll overflow-x-auto">
            <table className={cx("w-full border-collapse", card.hppLines.length > 0 && "min-w-[420px]")}>
              <thead className={cx("bg-[var(--d-canvas)]", card.hppLines.length === 0 && "sr-only")}>
                <tr>
                  <th className={thCls}>Komponen</th>
                  <th className={cx(thCls, "text-right")}>Takaran</th>
                  <th className={cx(thCls, "text-right")}>Biaya</th>
                </tr>
              </thead>
              <tbody>
                {card.hppLines.map((l) => (
                  <tr key={l.itemId} className="border-t border-[var(--d-line)]">
                    <td className={tdCls}>{l.name}</td>
                    <td className={cx(tdCls, numCls)}>{formatQty(l.qty, l.baseUnit)}</td>
                    <td className={cx(tdCls, numCls)}>{formatRupiah(l.costIdr)}</td>
                  </tr>
                ))}
                <tr className="border-t border-[var(--d-line-strong)] font-semibold">
                  <td className={tdCls}>HPP/paket</td>
                  <td className={tdCls} />
                  <td className={cx(tdCls, numCls)}>{formatRupiah(card.margin.hppIdr)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="flex flex-col gap-2 border-t border-[var(--d-line)] px-4 py-3">
            <p className="flex items-baseline justify-between gap-3 text-[14px]">
              <span>
                Margin kotor pada <b className="tabular-nums">{formatRupiah(card.margin.priceIdr)}</b>
              </span>
              <span className="text-[18px] font-semibold tabular-nums text-[var(--d-ok)]">{formatPct(card.margin.marginPct)}</span>
            </p>
            <Meter value={card.margin.marginPct} max={100} tone="ok" label="Margin kotor" />
            <p className="text-[12.5px] tabular-nums text-[var(--d-mute)]">Batas {formatPct(card.margin.thresholdPct)} · batas bawah {formatRupiah(card.margin.minPriceIdr)}</p>
          </div>
        </CardShell>
      );
    case "stock":
      return (
        <CardShell icon={TrendingUp} title={card.targetQty ? `Stok & supplier · ${card.targetQty} paket` : "Stok & supplier"}>
          <div className="d-scroll overflow-x-auto">
            <table className="w-full min-w-[460px] border-collapse">
              <thead className="bg-[var(--d-canvas)]">
                <tr>
                  <th className={thCls}>Komponen</th>
                  <th className={cx(thCls, "text-right")}>Butuh</th>
                  <th className={cx(thCls, "text-right")}>Stok</th>
                  <th className={cx(thCls, "text-right")}>Kurang</th>
                  <th className={thCls}>Status</th>
                </tr>
              </thead>
              <tbody>
                {card.stock.lines.map((l) => (
                  <tr key={l.itemId} className="border-t border-[var(--d-line)]">
                    <td className={tdCls}>{l.name}</td>
                    <td className={cx(tdCls, numCls)}>{formatQty(l.need, l.baseUnit)}</td>
                    <td className={cx(tdCls, numCls)}>{l.stock === null ? "kosong" : formatQty(l.stock, l.baseUnit)}</td>
                    <td className={cx(tdCls, numCls, l.shortage > 0 && "font-medium text-[var(--d-danger)]")}>{formatQty(l.shortage, l.baseUnit)}</td>
                    <td className={tdCls}>
                      <span className={cx("text-[13px] font-medium", l.sufficient ? "text-[var(--d-ok)]" : "text-[var(--d-danger)]")}>{l.sufficient ? "Cukup" : "Kurang"}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {card.stock.drafts.some((d) => d.items.length) ? (
            <div className="d-scroll overflow-x-auto border-t border-[var(--d-line)]">
              <table className="w-full min-w-[520px] border-collapse">
                <thead className="bg-[var(--d-canvas)]">
                  <tr>
                    <th className={thCls}>Supplier</th>
                    <th className={cx(thCls, "text-right")}>Beli</th>
                    <th className={cx(thCls, "text-right")}>MOQ</th>
                    <th className={cx(thCls, "text-right")}>Kirim</th>
                    <th className={cx(thCls, "text-right")}>Total</th>
                    <th className={thCls}>Peringkat</th>
                  </tr>
                </thead>
                <tbody>
                  {card.stock.drafts.flatMap((d) =>
                    d.items.flatMap((it) =>
                      [it, ...it.alternatives].map((q, i) => (
                        <tr key={`${it.itemId}-${q.quoteId}`} className="border-t border-[var(--d-line)]">
                          <td className={tdCls}>
                            {q.supplierName}
                            <span className="block text-[12.5px] text-[var(--d-mute)]">{it.itemName}</span>
                          </td>
                          <td className={cx(tdCls, numCls)}>
                            {q.packs} × {q.packLabel}
                          </td>
                          <td className={cx(tdCls, numCls)}>{q.moqPacks}</td>
                          <td className={cx(tdCls, numCls)}>{q.leadTimeDays} hari</td>
                          <td className={cx(tdCls, numCls, i === 0 && "font-semibold")}>{formatRupiah(q.totalIdr)}</td>
                          <td className={tdCls}>{i === 0 ? <StatusBadge status="EXECUTED" label="Dipilih" /> : <span className="text-[13px] text-[var(--d-mute)]">Alternatif</span>}</td>
                        </tr>
                      ))
                    )
                  )}
                </tbody>
              </table>
            </div>
          ) : null}
        </CardShell>
      );
    case "facts":
      return (
        <CardShell icon={ListChecks} title={card.title}>
          {card.rows.length ? (
            <dl className="flex flex-col gap-1.5 px-4 py-3 text-[14px]">
              {card.rows.map((r, i) => (
                <div key={i} className="flex flex-wrap justify-between gap-x-4">
                  <dt>{r.label}</dt>
                  <dd className="tabular-nums text-[var(--d-mute)]">{r.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {card.note ? <div className={cx("px-4 py-2.5 text-[13px] text-[var(--d-mute)]", card.rows.length > 0 && "border-t border-[var(--d-line)]")}>{card.note}</div> : null}
        </CardShell>
      );
    case "poster": {
      const poster = ws.posters.find((p) => p.id === card.posterId);
      if (!poster) return null;
      return (
        <CardShell icon={ImageIcon} title="Poster promo">
          <div className="flex flex-wrap gap-4 p-4">
            <div className="w-[132px] shrink-0 overflow-hidden rounded-[8px] border border-[var(--d-line)] sm:w-[160px]">
              <PosterSvg poster={poster} />
            </div>
            <div className="flex min-w-[96px] flex-1 flex-col items-start gap-2">
              <StatusBadge status={poster.status} />
              <p className="text-[15px] font-semibold">
                {poster.offerName} · <span className="tabular-nums">{formatRupiah(poster.priceIdr)}</span>
              </p>
              <p className="text-[13px] text-[var(--d-mute)]">
                {poster.businessName} · v{poster.planVersion} · {poster.targetQty} paket
              </p>
              <Link href="/dashboard/promo" className="mt-auto inline-flex items-center gap-1.5 text-[14px] font-medium text-[var(--d-agent)] underline underline-offset-4">
                <Megaphone className="size-4" aria-hidden="true" />
                {poster.status === "CURRENT" ? "Unduh PNG & copy WA/IG" : "Lihat riwayat poster"}
              </Link>
            </div>
          </div>
        </CardShell>
      );
    }
    case "approval": {
      const all = [...drafts, ...ws.drafts];
      const ids = draftsForCard({ chat: ws.chat, drafts: all }, card.draftIds).filter((id) => all.some((d) => d.id === id));
      if (!ids.length) {
        return role === "OWNER" ? (
          <Link href="/dashboard/approvals" className="hqc-link">
            Lihat {card.draftIds.length} draf PO di Persetujuan
          </Link>
        ) : (
          <p className="text-[13px] text-[var(--d-mute)]">Draf PO hanya terlihat oleh Pemilik.</p>
        );
      }
      return (
        <div className="flex flex-col gap-3">
          {ids.map((id) => (
            <PoDraftCard key={id} draftId={id} />
          ))}
        </div>
      );
    }
    case "evaluation": {
      const e = card.evaluation;
      return (
        <CardShell icon={TrendingUp} title={`Pratinjau evaluasi · ${card.offerName}${card.assumesEightyPercent ? " (simulasi / asumsi 80%)" : card.fromPos ? " (dari kasir)" : ""}`}>
          <dl className="grid grid-cols-2 gap-px bg-[var(--d-line)] sm:grid-cols-4">
            <Stat k="Terjual" v={`${e.actualUnitsSold}/${e.targetQty}`} />
            <Stat k="Omzet riil" v={formatRupiah(e.actualRevenueIdr)} />
            <Stat k="Selisih omzet" v={formatRupiah(e.revenueVarianceIdr)} tone={e.revenueVarianceIdr < 0 ? "danger" : undefined} />
            <Stat k="Laba kotor riil" v={formatRupiah(e.actualGrossProfitIdr)} />
          </dl>
          <ul className="flex list-disc flex-col gap-1 py-3 pl-9 pr-4 text-[14px]">
            {card.recommendations.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <div className="border-t border-[var(--d-line)] px-4 py-2.5">
            <Link href="/dashboard/evaluation" className="text-[14px] font-medium text-[var(--d-agent)] underline underline-offset-4">
              Simpan realisasi di Evaluasi
            </Link>
          </div>
        </CardShell>
      );
    }
    default:
      return (
        <p className="flex items-center gap-2 text-[13px] text-[var(--d-mute)]">
          <X className="size-4" aria-hidden="true" />
          Kartu tidak dikenal
        </p>
      );
  }
}

function Stat({ k, v, tone }: { k: string; v: string; tone?: "danger" }) {
  return (
    <div className="bg-[var(--d-surface)] px-4 py-2.5">
      <dt className="text-[12px] text-[var(--d-mute)]">{k}</dt>
      <dd className={cx("text-[16px] font-semibold tabular-nums", tone === "danger" && "text-[var(--d-danger)]")}>{v}</dd>
    </div>
  );
}
