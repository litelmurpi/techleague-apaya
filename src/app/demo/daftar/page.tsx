import type { Metadata } from "next";
import { DaftarView } from "@/components/demo/masuk-view";

export const metadata: Metadata = { title: "Buat akun | Kopilot" };

export default function Page() {
  return <DaftarView />;
}
