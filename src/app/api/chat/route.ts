import { getDefaultChatHandlers } from "@/lib/ai/chat-service";

export const maxDuration = 60;

export function POST(request: Request) {
  return getDefaultChatHandlers().postChat(request);
}
