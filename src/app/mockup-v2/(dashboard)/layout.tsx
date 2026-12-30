import { Suspense } from "react";
import { Kerangka } from "@/components/dashboard-v2/kerangka";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Suspense><Kerangka /></Suspense>
      {children}
    </>
  );
}
