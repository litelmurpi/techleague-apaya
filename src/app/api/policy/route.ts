import { handlers } from "@/server/handlers";

export function GET(request: Request) {
  return handlers.policyGet(request);
}

export function PATCH(request: Request) {
  return handlers.policyUpdate(request);
}
