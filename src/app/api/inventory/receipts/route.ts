import { handlers } from "@/server/handlers";

export function GET(request: Request) {
  return handlers.openOrders(request);
}

export function POST(request: Request) {
  return handlers.stockReceive(request);
}
