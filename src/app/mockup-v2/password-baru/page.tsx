import type { Metadata } from "next";
import { TautanView } from "@/components/dashboard-v2/masuk-view";

export const metadata: Metadata = { title: "Buat password baru | Kopilot", referrer: "no-referrer", robots: { index: false } };

export default function Page() {
  return <TautanView jenis="RESET" />;
}
