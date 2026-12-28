import type { Metadata } from "next";
import { LoginCard } from "@/components/dashboard/login-card";
import { ThemeBoot } from "@/components/dashboard/theme-boot";

export const metadata: Metadata = { title: "Masuk | AI Headquarters" };

export default function LoginPage() {
  return (
    <>
      <ThemeBoot />
      <LoginCard />
    </>
  );
}
