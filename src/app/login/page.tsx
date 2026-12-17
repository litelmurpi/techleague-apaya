import type { Metadata } from "next";
import { LoginCard } from "@/components/dashboard/login-card";
import { THEME_SCRIPT } from "@/components/dashboard/theme-script";

export const metadata: Metadata = { title: "Masuk | AI Headquarters" };

export default function LoginPage() {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      <LoginCard />
    </>
  );
}
