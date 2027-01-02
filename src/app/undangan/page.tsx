import type { Metadata } from "next";
import { UndanganCard } from "@/components/dashboard/login-card";

export const metadata: Metadata = { title: "Undangan staf | Kopilot", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function Page() {
  return <UndanganCard />;
}
