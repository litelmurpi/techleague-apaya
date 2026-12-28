import { handlers } from "@/server/handlers";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handlers.automationUpdate(request, await params);
}
