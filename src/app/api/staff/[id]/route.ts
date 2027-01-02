import { handlers } from "@/server/handlers";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handlers.staffRemove(request, await params);
}
