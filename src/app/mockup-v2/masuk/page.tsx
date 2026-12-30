import type { Metadata } from "next";
import { MasukView } from "@/components/dashboard-v2/masuk-view";

export const metadata: Metadata = { title: "Masuk | Kopilot" };

export default function Page() {
  return <MasukView />;
}
