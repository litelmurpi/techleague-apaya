import { getDefaultChatHandlers } from "@/lib/ai/chat-service";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return getDefaultChatHandlers().getConversationMessages(request, id);
}
