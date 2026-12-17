import type { Metadata } from "next";
import { Promo } from "@/components/dashboard/promo";

export const metadata: Metadata = { title: "Promo & Poster" };

export default function Page() {
  return <Promo />;
}