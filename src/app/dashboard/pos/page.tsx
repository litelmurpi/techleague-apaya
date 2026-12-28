import type { Metadata } from "next";
import { Pos } from "@/components/dashboard/pos";

export const metadata: Metadata = { title: "POS" };

export default function Page() {
  return <Pos />;
}
