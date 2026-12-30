import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { urbanist } from "@/components/huruf";

export const metadata: Metadata = { title: "Kopilot", robots: { index: false, follow: false } };

/** Simulasi ini hanya terbuka saat pengembangan dan di Preview Deployment Vercel. Di produksi jawabannya 404. */
const TERBUKA = process.env.NODE_ENV !== "production" || process.env.VERCEL_ENV === "preview";

export default function Layout({ children }: { children: React.ReactNode }) {
  if (!TERBUKA) notFound();
  return <div className={`${urbanist.variable} min-h-screen w-full`}>{children}</div>;
}
