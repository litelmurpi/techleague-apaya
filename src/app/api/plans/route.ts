import { handlers } from "@/server/handlers";

export function GET(request: Request) {
  return handlers.plansList(request);
}

export function POST(request: Request) {
  return handlers.planCreate(request);
}
