import { handlers } from "@/server/handlers";

export function GET(request: Request) {
  return handlers.recipientsList(request);
}

export function POST(request: Request) {
  return handlers.recipientAdd(request);
}
