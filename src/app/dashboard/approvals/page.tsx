import type { Metadata } from "next";
import { Approvals } from "@/components/dashboard/approvals";

export const metadata: Metadata = { title: "Persetujuan" };

export default function Page() {
  return <Approvals />;
}