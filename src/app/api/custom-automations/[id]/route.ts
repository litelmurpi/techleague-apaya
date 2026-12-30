import { handlers } from "@/server/handlers";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Context) {
  return handlers.customAutomationUpdate(request, await params);
}

export async function DELETE(request: Request, { params }: Context) {
  return handlers.customAutomationDelete(request, await params);
}
