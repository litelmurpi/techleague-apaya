import { useSyncExternalStore } from "react";
import { api } from "./api";

// Number of PO drafts on the server that still need the owner, for the sidebar badge. 0 until known.
let count = 0;
const listeners = new Set<() => void>();

export function setOpenDrafts(drafts: { status: string }[]) {
  count = drafts.filter((d) => d.status === "PENDING" || d.status === "BLOCKED" || d.status === "STALE").length;
  listeners.forEach((l) => l());
}

/** Best effort: signed out or STAFF simply means no badge. */
export function loadOpenDrafts() {
  api<{ items: { status: string }[] }>("/api/drafts").then((d) => setOpenDrafts(d.items), () => setOpenDrafts([]));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOpenDrafts(): number {
  return useSyncExternalStore(subscribe, () => count, () => 0);
}
