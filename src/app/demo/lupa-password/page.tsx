import type { Metadata } from "next";
import { LupaView } from "@/components/demo/masuk-view";

export const metadata: Metadata = { title: "Lupa password | Kopilot" };

export default function Page() {
  return <LupaView />;
}
