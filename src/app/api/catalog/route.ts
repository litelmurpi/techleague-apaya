import { handlers } from "@/server/handlers";

export function GET(request: Request) {
  return handlers.catalogList(request);
}

export function POST(request: Request) {
  return handlers.offerCreate(request);
}

export function PATCH(request: Request) {
  return handlers.offerUpdate(request);
}
