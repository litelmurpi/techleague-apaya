import { api } from "./api";
import { currentSession } from "./session-role";
import type { ChatMessage } from "./workspace-model";
import { actions } from "./workspace-store";

/** `ai`: the next message can go to the AI. Otherwise the rule-based chat answers. */
export type ChatHistory = { presetKey: string | null; items: ChatMessage[]; ai: boolean };

let latest: Promise<boolean> | null = null;

/** The stored conversations of this person in this role. */
export async function readChatHistory(): Promise<ChatHistory> {
  const { workspace } = await currentSession();
  return { presetKey: workspace.presetKey, ...(await api<{ items: ChatMessage[]; ai: boolean }>("/api/plans/chat")) };
}

async function read(isLatest: () => boolean): Promise<boolean> {
  const { presetKey, items, ai } = await readChatHistory();
  if (isLatest()) actions.mergeServerChat(presetKey, items);
  return ai;
}

/**
 * Brings the stored conversations into the matching browser workspace and tells whether the AI chat is on.
 * A load overtaken by a newer one changes nothing and ends together with it.
 */
export function loadChatHistory(): Promise<boolean> {
  const run: Promise<boolean> = read(() => latest === run).then(
    (ai) => (latest === run ? ai : latest!),
    (e) => {
      if (latest === run) throw e;
      return latest!;
    }
  );
  latest = run;
  return run;
}
