import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { FRAME_REDIRECT_SCRIPT, FrameGuard } from "@/components/FrameGuard";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});


export const metadata: Metadata = {
  title: "Kopilot | Asisten AI untuk kedai kopi",
  description:
    "Kopilot menghitung untung, memantau stok, menyiapkan belanja, dan membuat promo dari data kedaimu sendiri. Pemilik yang memutuskan.",
  keywords: [
    "Kopilot",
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
      className={`${inter.variable} ${jetbrainsMono.variable} h-full scroll-smooth antialiased`}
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
