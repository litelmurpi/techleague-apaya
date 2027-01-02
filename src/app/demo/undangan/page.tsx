import type { Metadata } from "next";
import { TautanView } from "@/components/demo/masuk-view";

export const metadata: Metadata = { title: "Undangan staf | Kopilot", referrer: "no-referrer", robots: { index: false } };

export default function Page() {
  return <TautanView jenis="UNDANGAN" />;
}
