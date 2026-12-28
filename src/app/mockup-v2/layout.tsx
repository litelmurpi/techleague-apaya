import type { Metadata } from "next";
import { Urbanist } from "next/font/google";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Kerangka } from "@/components/dashboard-v2/kerangka";

const urbanist = Urbanist({ variable: "--font-urbanist", subsets: ["latin"], weight: ["400", "500", "600", "700"] });
export const metadata: Metadata = { title: "AI Headquarters", robots: { index: false, follow: false } };

/** Simulasi ini hanya terbuka saat pengembangan dan di Preview Deployment Vercel. Di produksi jawabannya 404. */
const TERBUKA = process.env.NODE_ENV !== "production" || process.env.VERCEL_ENV === "preview";

export default function Layout({ children }: { children: React.ReactNode }) {
  if (!TERBUKA) notFound();
  return (
    <div className={`${urbanist.variable} min-h-screen w-full`}>
      <Suspense><Kerangka /></Suspense>
      {children}
    </div>
  );
}
