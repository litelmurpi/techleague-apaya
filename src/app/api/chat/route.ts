import { aiChat } from "@/server/ai-chat";

export const maxDuration = 60;

export function POST(request: Request) {
  return aiChat.post(request);
}
