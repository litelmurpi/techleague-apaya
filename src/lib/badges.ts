import { useSyncExternalStore } from "react";
import { ApiFailure, api } from "./api";
import type { InboxItem } from "./inbox-view";
import type { StaffTask } from "./staff-task-view";

// The numbers in the sidebar. The page behind a badge watches it too, to know when there is something new.

const NONE: readonly string[] = [];

function createBadge(load: () => Promise<string[]>) {
  let ids = NONE;
  let latest = 0;
  const listeners = new Set<() => void>();

  function set(next: readonly string[]) {
    if (next.join() === ids.join()) return;
    ids = next;
    listeners.forEach((l) => l());
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    /** Never throws: a badge is not worth an error message. */
    async refresh(): Promise<void> {
      const run = ++latest;
      try {
        const next = await load();
        if (run === latest) set(next);
      } catch (e) {
        if (run === latest && e instanceof ApiFailure && (e.status === 401 || e.status === 403)) set(NONE);
      }
    },
    /** The ids behind the number. The array changes only when they do. */
    useIds: () => useSyncExternalStore(subscribe, () => ids, () => NONE),
  };
}

const openTasks = createBadge(async () => (await api<{ items: StaffTask[] }>("/api/tasks?status=OPEN")).items.map((t) => t.id));
const inboxNews = createBadge(async () => (await api<{ items: InboxItem[] }>("/api/inbox")).items.filter((i) => i.isNew).map((i) => i.id));

export const refreshOpenTasks = openTasks.refresh;
export const useOpenTasks = openTasks.useIds;
export const refreshInboxNews = inboxNews.refresh;
export const useInboxNews = inboxNews.useIds;

export const refreshBadges = async () => {
  await Promise.all([refreshOpenTasks(), refreshInboxNews()]);
};
