import type { Metadata } from "next";
import { urbanist } from "@/components/huruf";

/** Demo di landing: datanya hanya di browser, dan next.config.ts menutup jalurnya ke /api. Tidak perlu muncul di mesin pencari. */
export const metadata: Metadata = { title: "Kopilot", robots: { index: false, follow: false } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return <div className={`${urbanist.variable} min-h-screen w-full`}>{children}</div>;
}
