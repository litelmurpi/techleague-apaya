import { handlers } from "@/server/handlers";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  return handlers.conversationRead(request, await params);
}

export async function PATCH(request: Request, { params }: Context) {
  return handlers.conversationUpdate(request, await params);
}

export async function DELETE(request: Request, { params }: Context) {
  return handlers.conversationDelete(request, await params);
}
