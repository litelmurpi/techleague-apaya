import { ApiFailure, api } from "./api";

// Writes whose outcome is unknown, because the answer never arrived. Their key has to outlive the page: after a
// reload the same request must reach the server as a retry, not as a second write. Kept for this tab only, and
// without the content of the request.

const STORE = "apaya.pending-writes";

/** Fingerprint of a request → its key. */
let pending: Record<string, string> | null = null;
let scope = "";

function load(): Record<string, string> {
  try {
    return JSON.parse(sessionStorage.getItem(STORE) ?? "{}") as Record<string, string>;
  } catch {
    return {}; // storage is blocked: keys then last until the page is reloaded
  }
}

function save() {
  try {
    sessionStorage.setItem(STORE, JSON.stringify(pending));
  } catch {
    // see load()
  }
}

/** Keys belong to one person in one outlet, so a new demo or another role never answers with an earlier write. */
export function scopePendingWrites(session: { actor: { userId: string }; outlet: { id: string } }) {
  scope = `${session.outlet.id}:${session.actor.userId}`;
}

async function fingerprint(operation: string, content: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([scope, operation, content]));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The key of this request: the one it was sent with before if that got no answer, otherwise `fallback` or a new one. */
export async function openWrite(operation: string, content: unknown, fallback?: string): Promise<string> {
  const id = await fingerprint(operation, content);
  pending ??= load();
  const key = pending[id] ?? fallback ?? crypto.randomUUID();
  pending[id] = key; // before the request leaves
  save();
  return key;
}

/** The server gave its final answer, so the same request sent again is a new one. */
export function closeWrite(key: string) {
  pending = Object.fromEntries(Object.entries(pending ?? load()).filter(([, k]) => k !== key));
  save();
}

/** After a refusal nothing was stored. Without an answer, or after a server error, that is unknown. */
export const isRefusal = (e: unknown) => e instanceof ApiFailure && e.status >= 400 && e.status < 500;

/**
 * Sends writes with an idempotency key, one writer per form. If a request got no answer and the form is then sent with
 * other content, it keeps the key: the server refuses it when the first one was recorded after all.
 */
export function createWriter() {
  const unanswered = new Map<string, string>(); // by path
  return async <T,>(path: string, body: unknown): Promise<T> => {
    const key = await openWrite(path, body, unanswered.get(path));
    unanswered.set(path, key);
    const close = () => {
      closeWrite(key);
      unanswered.delete(path);
    };
    try {
      const data = await api<T>(path, { body, idempotencyKey: key });
      close();
      return data;
    } catch (e) {
      if (isRefusal(e)) close();
      if (e instanceof ApiFailure && e.code === "IDEMPOTENCY_CONFLICT") {
        throw new ApiFailure(e.status, e.code, "Percobaan sebelumnya ternyata sudah tercatat. Periksa riwayat sebelum mengulang.");
      }
      throw e;
    }
  };
}
