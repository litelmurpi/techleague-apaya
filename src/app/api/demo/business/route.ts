import { handlers } from "@/server/handlers";

export function POST(request: Request) {
  return handlers.demoBusiness(request);
}
