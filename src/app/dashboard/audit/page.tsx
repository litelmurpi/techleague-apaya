import type { Metadata } from "next";
import { AuditLog } from "@/components/dashboard/audit";

export const metadata: Metadata = { title: "Audit Log" };

export default function Page() {
  return <AuditLog />;
}