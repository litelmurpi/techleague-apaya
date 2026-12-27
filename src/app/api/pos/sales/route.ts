import { handlers } from "@/server/handlers";

export function GET(request: Request) {
  return handlers.salesList(request);
}

export function POST(request: Request) {
  return handlers.saleCreate(request);
}
