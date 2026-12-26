import { api } from "./api";
import { currentSession } from "./session-role";
import type { ChatMessage } from "./workspace-model";
import { actions } from "./workspace-store";

let latest: Promise<void> | null = null;

async function read(isLatest: () => boolean): Promise<void> {
  const { actor, workspace } = await currentSession();
  const items = actor.role === "OWNER" ? (await api<{ items: ChatMessage[] }>("/api/plans/chat")).items : [];
  if (isLatest()) actions.mergeServerChat(workspace.presetKey, items);
}

/**
 * Brings the stored conversations of this owner into the matching browser workspace. Staff have none.
 * A load overtaken by a newer one changes nothing and ends together with it.
 */
export function loadChatHistory(): Promise<void> {
  const run: Promise<void> = read(() => latest === run).then(
    () => (latest === run ? undefined : latest!),
    (e) => {
      if (latest === run) throw e;
      return latest!;
    }
  );
  latest = run;
  return run;
}
