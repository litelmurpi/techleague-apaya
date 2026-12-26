import { aiChat } from "@/server/ai-chat";
import { handlers } from "@/server/handlers";

export function GET(request: Request) {
  return aiChat.history(request);
}

export function POST(request: Request) {
  return handlers.hqChat(request);
}
