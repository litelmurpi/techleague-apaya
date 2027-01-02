import type { Metadata } from "next";
import { DaftarCard } from "@/components/dashboard/login-card";

export const metadata: Metadata = { title: "Buat akun | Kopilot" };

export default function Page() {
  return <DaftarCard />;
}
