import type { Metadata } from "next";
import { ChatWorkspace } from "@/components/dashboard/chat-workspace";

export const metadata: Metadata = { title: "Chat HQ" };

export default function Page() {
  return <ChatWorkspace />;
}