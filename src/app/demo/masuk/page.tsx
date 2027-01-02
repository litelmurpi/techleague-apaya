import type { Metadata } from "next";
import { MasukView } from "@/components/demo/masuk-view";

export const metadata: Metadata = { title: "Masuk | Kopilot" };

export default function Page() {
  return <MasukView />;
}
