"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CircleAlert, Lock, Store } from "lucide-react";
import { ApiFailure, api } from "@/lib/api";
import { onDemoReset } from "@/lib/demo-reset";
import { refreshServerDrafts } from "@/lib/server-drafts";
import { currentSession, startDemoSession, type Session } from "@/lib/session-role";
import { Btn, Empty, Panel, useWorkspace } from "./ui";

export type { Session };
type Load<T> = { state: "loading" } | { state: "signed-out" } | { state: "error"; message: string } | { state: "ready"; data: T };

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Terjadi kesalahan.");

/**
 * One key per intended write. It survives timeouts, so a retry cannot be recorded twice, and is replaced only
 * once the server has given a final answer for it.
 */
export function useIdempotentWrite() {
  const key = useRef<string | null>(null);
  return useCallback(async <T,>(path: string, body: unknown): Promise<T> => {
    key.current ??= crypto.randomUUID();
    try {
      const data = await api<T>(path, { body, idempotencyKey: key.current });
      key.current = null;
      return data;
    } catch (e) {
      if (e instanceof ApiFailure && e.code === "IDEMPOTENCY_CONFLICT") {
        key.current = null;
        throw new ApiFailure(e.status, e.code, "Percobaan sebelumnya ternyata sudah tercatat. Periksa riwayat sebelum mengulang.");
      }
      throw e;
    }
  }, []);
}

/** Loads a page's data from the server for the current session. `fetcher` must be a stable function. */
export function useServerData<T>(fetcher: (session: Session) => Promise<T>) {
  const { ws, role } = useWorkspace();
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  const latest = useRef(0);

  const reload = useCallback(async (quiet: boolean) => {
    const run = ++latest.current;
    let next: Load<T>;
    try {
      next = { state: "ready", data: await fetcher(await currentSession()) };
    } catch (e) {
      next = e instanceof ApiFailure && e.status === 401 ? { state: "signed-out" } : { state: "error", message: messageOf(e) };
    }
    // An older, slower load never overwrites a newer one, and a failed background poll keeps the page as it is.
    if (run === latest.current && !(quiet && next.state === "error")) setLoad(next);
  }, [fetcher]);
  const refresh = useCallback(() => reload(false), [reload]);
  const poll = useCallback(() => reload(true), [reload]);

  useEffect(() => {
    void refresh();
  }, [refresh, role]);

  // Going through "loading" remounts the page, so no cart, form or message from the old demo survives a reset.
  useEffect(
    () =>
      onDemoReset(() => {
        setLoad({ state: "loading" });
        void refresh();
      }),
    [refresh]
  );

  async function startDemo() {
    setLoad({ state: "loading" });
    try {
      await startDemoSession(ws.presetKey === "custom" ? {} : { presetKey: ws.presetKey });
    } catch (e) {
      return setLoad({ state: "error", message: messageOf(e) });
    }
    void refreshServerDrafts();
    await refresh();
  }

  return { load, refresh, poll, startDemo };
}

/** Loading, signed-out and error states shared by the server-backed pages. */
export function ServerGate<T>({
  source,
  label,
  signedOut,
  children,
}: {
  source: ReturnType<typeof useServerData<T>>;
  label: string;
  signedOut: string;
  children: (data: T) => ReactNode;
}) {
  const { load, refresh, startDemo } = source;
  if (load.state === "ready") return children(load.data);
  if (load.state === "loading") {
    return <div className="mx-auto h-72 max-w-[1320px] rounded-[14px] bg-[var(--d-soft)] d-pulse" aria-busy="true" aria-label={`Memuat ${label}`} />;
  }
  return (
    <Panel className="mx-auto max-w-[640px]">
      {load.state === "signed-out" ? (
        <Empty icon={Store} title={signedOut} action={<Btn variant="primary" onClick={startDemo}>Mulai sesi demo</Btn>} />
      ) : (
        <Empty icon={CircleAlert} title={load.message} action={<Btn onClick={refresh}>Muat ulang</Btn>} />
      )}
    </Panel>
  );
}

export function OwnerOnly({ children }: { children: string }) {
  return (
    <Panel className="mx-auto max-w-[640px]">
      <Empty icon={Lock} title={children} />
    </Panel>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-[10px] bg-[var(--d-danger-bg)] px-3 py-2 text-[13.5px] text-[var(--d-danger)]">
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}
