import { handlers } from "@/server/handlers";

export function GET(request: Request) {
  return handlers.quotesList(request);
}

export function POST(request: Request) {
  return handlers.quoteCreate(request);
}

export function PATCH(request: Request) {
  return handlers.quoteUpdate(request);
}
