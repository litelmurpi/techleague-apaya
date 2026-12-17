import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/shell";
import { THEME_SCRIPT } from "@/components/dashboard/theme-script";

export const metadata: Metadata = {
  title: { default: "Dashboard | AI Headquarters", template: "%s | AI Headquarters" },
};

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      <DashboardShell>{children}</DashboardShell>
    </>
  );
}
