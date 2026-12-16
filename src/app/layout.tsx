import type { Metadata } from "next";
import {
  IBM_Plex_Serif,
  Instrument_Serif,
  Inter,
  JetBrains_Mono,
  Manrope,
} from "next/font/google";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const instrumentSerif = Instrument_Serif({
  variable: "--font-instrument-serif",
  subsets: ["latin"],
  weight: ["400"],
  style: ["normal", "italic"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

// Fonts of the three ported showcase sections (ProductShowcaseSections / nalarx-sections.css).
const nxManrope = Manrope({
  variable: "--font-nx-manrope",
  subsets: ["latin"],
});

const nxPlexSerif = IBM_Plex_Serif({
  variable: "--font-nx-plex",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600"],
  style: ["normal", "italic"],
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
      className={`${inter.variable} ${instrumentSerif.variable} ${jetbrainsMono.variable} ${nxManrope.variable} ${nxPlexSerif.variable} h-full scroll-smooth antialiased`}
    >
      <body className="min-h-full bg-[var(--hq-bg)] text-[var(--hq-ink)] font-sans selection:bg-[var(--hq-agent)] selection:text-white">
        {children}
      </body>
    </html>
  );
}
