import type { Metadata } from "next";
import { DaftarView } from "@/components/dashboard-v2/masuk-view";

export const metadata: Metadata = { title: "Buat akun | Kopilot" };

export default function Page() {
  return <DaftarView />;
}
