import type { Metadata } from "next";
import { DataUsaha } from "@/components/dashboard/data-usaha";

export const metadata: Metadata = { title: "Data Usaha" };

export default function Page() {
  return <DataUsaha />;
}