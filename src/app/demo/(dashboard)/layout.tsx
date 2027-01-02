import { Suspense } from "react";
import { Kerangka } from "@/components/demo/kerangka";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Suspense><Kerangka /></Suspense>
      {children}
    </>
  );
}
