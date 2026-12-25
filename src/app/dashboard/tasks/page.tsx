import type { Metadata } from "next";
import { Tasks } from "@/components/dashboard/tasks";

export const metadata: Metadata = { title: "Tugas" };

export default function Page() {
  return <Tasks />;
}
