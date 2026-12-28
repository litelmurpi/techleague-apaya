import type { Metadata } from "next";
import { Urbanist } from "next/font/google";
import { Suspense } from "react";
import { ThemeBoot } from "@/components/dashboard/theme-boot";
import { Kerangka } from "@/components/dashboard-v2/kerangka";

const urbanist = Urbanist({ variable: "--font-urbanist", subsets: ["latin"], weight: ["400", "500", "600", "700"] });

export const metadata: Metadata = {
  title: { default: "Dashboard | AI Headquarters", template: "%s | AI Headquarters" },
};

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`${urbanist.variable} min-h-dvh w-full`}>
      <ThemeBoot />
      <Suspense><Kerangka /></Suspense>
      {children}
    </div>
  );
}
