import { useSyncExternalStore } from "react";
import { ApiFailure, api } from "./api";
import type { StaffTask } from "./staff-task-view";

// The open tasks of the outlet, for the badge in the sidebar and to tell the page when there is something new.

const NONE: readonly string[] = [];
let open = NONE;
let latest = 0;
const listeners = new Set<() => void>();

function set(ids: readonly string[]) {
  if (ids.join() === open.join()) return;
  open = ids;
  listeners.forEach((l) => l());
}

/** Never throws: a badge is not worth an error message. */
export async function refreshOpenTasks(): Promise<void> {
  const run = ++latest;
  try {
    const { items } = await api<{ items: StaffTask[] }>("/api/tasks?status=OPEN");
    if (run === latest) set(items.map((t) => t.id));
  } catch (e) {
    if (run === latest && e instanceof ApiFailure && e.status === 401) set(NONE);
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The ids of the open tasks. The array changes only when the tasks do. */
export const useOpenTasks = () => useSyncExternalStore(subscribe, () => open, () => NONE);
