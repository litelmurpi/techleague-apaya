import { handlers } from "@/server/handlers";

export function GET(request: Request) {
  return handlers.customAutomationsList(request);
}

export function POST(request: Request) {
  return handlers.customAutomationCreate(request);
}
