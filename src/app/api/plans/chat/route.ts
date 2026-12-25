import { handlers } from "@/server/handlers";

export function GET(request: Request) {
  return handlers.hqChatHistory(request);
}

export function POST(request: Request) {
  return handlers.hqChat(request);
}
