import { handlers } from "@/server/handlers";

export function GET(request: Request) {
  return handlers.purchaseOrdersList(request);
}
