import type { Metadata } from "next";
import { Automations } from "@/components/dashboard/automations";

export const metadata: Metadata = { title: "Otomasi" };

export default function Page() {
  return <Automations />;
}
