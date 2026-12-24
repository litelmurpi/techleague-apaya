import { handlers } from "@/server/handlers";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handlers.automationTrigger(request, await params);
}
