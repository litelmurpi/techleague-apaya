import { aiChat } from "@/server/ai-chat";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return aiChat.messages(request, (await params).id);
}
