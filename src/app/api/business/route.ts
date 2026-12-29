import { handlers } from "@/server/handlers";

export function PATCH(request: Request) {
  return handlers.businessRename(request);
}
