import type { Metadata } from "next";
import { Evaluation } from "@/components/dashboard/evaluation";

export const metadata: Metadata = { title: "Evaluasi" };

export default function Page() {
  return <Evaluation />;
}