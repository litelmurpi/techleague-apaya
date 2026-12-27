import type { Metadata } from "next";
import { OwnerInbox } from "@/components/dashboard/inbox";

export const metadata: Metadata = { title: "Inbox" };

export default function Page() {
  return <OwnerInbox />;
}
