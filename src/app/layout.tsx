import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";
import { FRAME_REDIRECT_SCRIPT, FrameGuard } from "@/components/FrameGuard";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

// Landing type; the dashboard keeps Inter and JetBrains Mono.
const jakarta = Plus_Jakarta_Sans({
  variable: "--font-jakarta",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});


export const metadata: Metadata = {
  title: "AI Headquarters | Ruang Kerja Agen AI End-to-End untuk UMKM",
  description:
    "Platform agen AI end-to-end untuk UMKM: validasi HPP & margin deterministik, cek stok & perbandingan supplier PO dengan persetujuan pemilik (HITL), poster promo anti-typo, hingga evaluasi pasca-promo.",
  keywords: [
    "AI Headquarters",
    "Agentic AI UMKM",
    "HPP UMKM",
    "Tech League 2026",
    "Human in the Loop",
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="id"
      // THEME_SCRIPT sets data-theme before React hydrates, on purpose.
      suppressHydrationWarning
      className={`${inter.variable} ${jakarta.variable} ${jetbrainsMono.variable} h-full scroll-smooth antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: FRAME_REDIRECT_SCRIPT }} />
      </head>
      <body className="min-h-full bg-[var(--hq-bg)] text-[var(--hq-ink)] font-sans">
        <FrameGuard>{children}</FrameGuard>
      </body>
    </html>
  );
}
