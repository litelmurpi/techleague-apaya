import { handlers } from "@/server/handlers";

export function POST(request: Request) {
  return handlers.itemCreate(request);
}

export function PATCH(request: Request) {
  return handlers.itemUpdate(request);
}
