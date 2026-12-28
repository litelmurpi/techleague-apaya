import type { Metadata } from "next";
import { Urbanist } from "next/font/google";
import { Suspense } from "react";
import { Kerangka } from "@/components/dashboard-v2/kerangka";

const urbanist = Urbanist({ variable: "--font-urbanist", subsets: ["latin"], weight: ["400", "500", "600", "700"] });
export const metadata: Metadata = { title: "AI Headquarters" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`${urbanist.variable} min-h-screen w-full`}>
      <Suspense><Kerangka /></Suspense>
      {children}
    </div>
  );
}
