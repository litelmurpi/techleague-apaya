import type { Route } from "./workspace-model";

/** One row of the chat history list (API-CONTRACT §2.27). */
export type Conversation = {
  id: string;
  /** The agent it belongs to; STAFF for the one of a staff member. */
  route: Route | "STAFF";
  /** AI = `/api/chat`, any number per agent. RULES = the chat without a model, one per agent. */
  source: "AI" | "RULES";
  /** The name this person gave it, else the first message. */
  title: string;
  isRenamed: boolean;
  isPinned: boolean;
  lastMessageAt: string;
};
