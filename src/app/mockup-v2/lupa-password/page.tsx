import type { Metadata } from "next";
import { LupaView } from "@/components/dashboard-v2/masuk-view";

export const metadata: Metadata = { title: "Lupa password | Kopilot" };

export default function Page() {
  return <LupaView />;
}
