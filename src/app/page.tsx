"use client";

import CairnAgentsLanding from "@/components/ui/cairn-agents-landing";
import {
  ShowcaseComparisonSection,
  ShowcaseDivisionsSection,
  ShowcaseGallerySection,
} from "@/components/landing/ProductShowcaseSections";

const photo = (id: string, w: number) =>
  `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&q=72&w=${w}`;

export default function HomePage() {
  return (
    <CairnAgentsLanding
      brand="AI Headquarters"
      palette="fog"
      nav={[
        { label: "Alur Kerja", href: "#product" },
        { label: "Jejak Agen", href: "#demo" },
        { label: "Perbandingan", href: "#perbandingan" },
        { label: "Preview Publik", href: "/preview" },
      ]}
      login={{ label: "Preview Publik", href: "/preview" }}
      action={{ label: "Jadwalkan Demo" }}
      announcement={{
        label: "Tech League 2026 · Agen AI UMKM",
        href: "/preview",
      }}
      title={"Ruang kerja agen AI\nuntuk promo & stok UMKM."}
      subtitle="Ubah rencana promo bahasa alami menjadi harga aman margin, cek stok dan draf PO multi-supplier dengan persetujuan pemilik (HITL), poster PNG anti-typo, hingga evaluasi pasca-promo."
      primaryAction={{ label: "Buka Preview Publik", href: "/preview" }}
      liveCalls={null}
      images={{
        hero: photo("1500534314209-a25ddb2bd429", 2400),
        canvas: photo("1469474968028-56623f02e42e", 2000),
        call: photo("1506905925346-21bda4d32df4", 2200),
        cta: photo("1519681393784-d120267933ba", 2400),
      }}
      scenarios={[
        {
          label: "Margin Gagal -> Koreksi",
          alert:
            "Kedai Kopi Senja minta 50 Paket Wisuda Rp18.000. Finance deteksi HPP Rp12.500 (margin 30,56% < 35%).",
          reply:
            "PO ditahan agar margin tidak bocor. Batas bawah Rp19.231; tersedia opsi Rp19.500, Rp20.000, atau Rp22.000 (43,18%).",
          replyLink: { label: "Lihat kalkulasi", href: "#perbandingan" },
          voice: "Pilih Rp22.000 (43,18%) dan lanjut cek stok.",
        },
        {
          label: "Stok Kurang -> Draf PO",
          alert:
            "50 paket butuh 15 L Susu Oat, stok tersedia 5 L (kurang 10 L). Batas belanja Rp300.000.",
          reply:
            "FreshDairy Rp240.000 lebih hemat dari KopiSupply Rp260.000. Draf PO PENDING dan poster PNG Rp22.000 siap ditinjau pemilik.",
          replyLink: { label: "Buka Preview", href: "/preview" },
          voice: "Pemilik setujui draf Rp240.000 -> PO-20261214-0001.",
        },
        {
          label: "Lintas UMKM (Ritel)",
          alert:
            "Toko Ritel Karya Lokal siapkan 20 Paket Bundling Kampus Rp100.000 (HPP Rp61.500, margin 38,50%).",
          reply:
            "Kaos Polos kurang 8 pcs. Draf PO 2 pack Konveksi Nusantara (Rp440.000) lolos batas Rp500.000 di skema yang sama.",
          replyLink: { label: "Lihat perbandingan", href: "#perbandingan" },
          voice: "F&B resep dan ritel SKU berjalan di satu mesin.",
        },
      ]}
      logosLabel="Preset demo & jenis UMKM yang didukung arsitektur"
      logos={[
        { name: "Kedai Kopi Senja", style: "serif", color: "#151515" },
        { name: "Karya Lokal", style: "heavy", color: "#2a6ee0" },
        { name: "Bakery & Pastry", style: "script", color: "#3b4252" },
        { name: "kuliner harian", style: "round", color: "#2a6ee0" },
        { name: "Grosir Bundling", style: "mono", color: "#1f2937" },
        { name: "Usaha Mandiri", style: "badge", color: "#e4572e" },
      ]}
      canvas={{
        kicker: "Alur tertutup 6 tahap",
        heading: "Dari rencana promo\nsampai evaluasi riil",
        title: "Agent Canvas UMKM",
        text: "Kelola konteks outlet generik, guardrail margin dan belanja, uji skenario deterministik, hingga terbitkan draf PO, poster PNG, dan evaluasi pasca-promo.",
        steps: [
          {
            title: "Setup UMKM",
            panel: "create",
            text: "Pilih preset Kedai Kopi Senja atau Toko Ritel Karya Lokal, atau unggah katalog paket, resep bahan/SKU, stok, dan penawaran supplier.",
          },
          {
            title: "Guardrail & HITL",
            panel: "policies",
            text: "Aktifkan ambang margin 35%, batas belanja Rp300.000, validasi STALE hash 24 jam, dan larangan LLM menulis PO langsung.",
          },
          {
            title: "Simulasi & Kalkulasi",
            panel: "simulate",
            text: "Jalankan simulasi deterministik lintas skenario UMKM untuk melihat hasil lolos guardrail, ditahan untuk persetujuan pemilik, atau diblokir anggaran.",
          },
          {
            title: "Eksekusi & Evaluasi",
            panel: "deploy",
            text: "Terbitkan draf PO PENDING, render poster PNG anti-typo via next/og, catat audit log, dan evaluasi realisasi 40/50 paket.",
          },
        ],
        policies: [
          {
            id: "margin",
            title: "Tahan promo jika margin kotor < 35%",
            text: "Hitung HPP deterministik dan tawarkan opsi harga praktis.",
            on: true,
          },
          {
            id: "limit",
            title: "Batas akumulasi PO Rp300.000",
            text: "Tandai draf BLOCKED bila melebihi anggaran outlet.",
            on: true,
          },
          {
            id: "stale",
            title: "Cek kesegaran data STALE 24 jam",
            text: "Tolak approval dengan HTTP 409 jika biaya atau stok berubah.",
            on: true,
          },
          {
            id: "hitl",
            title: "Larang LLM menulis purchase_orders",
            text: "Eksekusi transaksi PO hanya lewat endpoint khusus OWNER.",
            on: true,
          },
        ],
        personas: [
          "Margin rendah",
          "Stok kurang",
          "Over budget",
          "Data kosong",
          "Ritel SKU",
        ],
        intents: [
          "Paket Wisuda",
          "Bundling Kampus",
          "Bandingkan Supplier",
          "Cek MOQ & Excess",
          "Poster PNG",
          "Evaluasi 40/50",
          "Validasi STALE",
          "Revisi Supplier B",
        ],
        channels: [
          {
            id: "poster",
            label: "Poster PNG (next/og)",
            detail: "Nominal dari struktur data (0% typo)",
            icon: "globe",
            on: true,
          },
          {
            id: "whatsapp",
            label: "Draf Copy WhatsApp",
            detail: "Teks promosi mengikuti harga valid",
            icon: "whats",
            on: true,
          },
          {
            id: "hitl",
            label: "Approval Queue (HITL)",
            detail: "Khusus OWNER + audit log append-only",
            icon: "chat",
            on: true,
          },
          {
            id: "eval",
            label: "Evaluasi Closed-Loop",
            detail: "Omzet riil Rp880.000 · Laba Rp380.000",
            icon: "mail",
            on: false,
          },
        ],
        samples: [
          { name: "katalog-kopi-senja.csv", size: 42800 },
          { name: "resep-paket-wisuda.json", size: 18400 },
          { name: "penawaran-supplier.xlsx", size: 64200 },
        ],
      }}
      call={{
        kicker: "Jejak Agen Langsung",
        title: "Dari tujuan promo\nsampai evaluasi riil.",
        text: "Putar ulang alur Kedai Kopi Senja dari instruksi awal Rp18.000 hingga koreksi ke Rp22.000, draf PO FreshDairy Rp240.000, persetujuan pemilik, dan evaluasi 40 dari 50 paket.",
        data: {
          caller: "Kedai Kopi Senja",
          topic: "Outlet Dramaga · F&B",
          memory: [
            "HPP Paket Wisuda: Rp12.500",
            "Stok Susu Oat: 5 L · Batas PO: Rp300.000",
          ],
          outcome:
            "PO-20261214-0001 EXECUTED · 40/50 terjual (Laba kotor Rp380.000)",
          lines: [
            {
              who: "caller",
              mood: -0.65,
              text: "Siapkan 50 Paket Wisuda Sabtu ini harga Rp18.000, cek stok bahan, buat poster, dan batasi belanja Rp300.000.",
            },
            {
              who: "agent",
              mood: -0.35,
              memory: "Finance: Rp18.000 -> Margin 30,56% (< 35%)",
              text: "HQ & Finance: HPP Paket Wisuda Rp12.500. Harga Rp18.000 hanya menghasilkan margin 30,56% di bawah batas 35%. Draf PO ditahan; pilih Rp19.500, Rp20.000, atau Rp22.000.",
            },
            {
              who: "caller",
              mood: 0.05,
              text: "Saya pilih Rp22.000 supaya margin aman, lanjutkan cek stok dan supplier.",
            },
            {
              who: "agent",
              mood: 0.4,
              memory: "Ops: Susu Oat kurang 10 L · FreshDairy Rp240.000",
              text: "Ops & Creative: Margin 43,18% lolos. Susu Oat kurang 10 L. FreshDairy Rp240.000 lebih hemat dari KopiSupply Rp260.000. Draf PO PENDING dan poster PNG Rp22.000 siap ditinjau.",
            },
            {
              who: "caller",
              mood: 0.72,
              text: "Draf PO FreshDairy Rp240.000 saya setujui. Setelah acara, terjual 40 dari 50 paket.",
            },
            {
              who: "agent",
              mood: 0.92,
              memory: "Evaluasi: Omzet Rp880.000 · Laba kotor Rp380.000",
              text: "PO-20261214-0001 tercatat di audit log. Realisasi 40 paket mencatat omzet Rp880.000, HPP riil Rp500.000, dan laba kotor Rp380.000 dengan margin terjaga.",
            },
          ],
        },
      }}
      stats={{
        kicker: "Garis dasar P0",
        title: "Terukur, tanpa tebakan.",
        items: [
          {
            value: 100,
            suffix: "%",
            label: "Kalkulasi HPP, margin & PO deterministik di backend",
          },
          {
            value: 0,
            label: "PO terbit tanpa persetujuan eksplisit pemilik",
            note: "Wajib HITL + audit log",
          },
          {
            value: 6,
            label: "Tahap closed-loop dari rencana hingga evaluasi",
          },
          {
            value: 2,
            label: "Preset lintas UMKM (F&B & Ritel) di 1 skema data",
            note: "Plus buat usaha mandiri",
          },
        ],
      }}
      quotes={null}
      beforeCanvasSlot={<ShowcaseComparisonSection />}
      afterCanvasSlot={<ShowcaseDivisionsSection />}
      afterStatsSlot={<ShowcaseGallerySection />}
      cta={{
        kicker: "Siap diuji",
        title: "Rencanakan promo UMKM.\nTanpa tebak margin.",
        text: "Buka halaman Preview Publik tanpa login dan 0 biaya LLM, atau jadwalkan sesi demo terisolasi dengan preset Kedai Kopi Senja dan Toko Ritel Karya Lokal.",
        action: "Jadwalkan Demo",
        assurances: [
          "0 Biaya LLM di /preview",
          "Wajib Persetujuan Pemilik",
          "F&B & Ritel Lintas UMKM",
        ],
      }}
      footer={{
        tagline:
          "Ruang kerja agen AI end-to-end untuk UMKM: validasi HPP deterministik, cek stok & draf PO HITL, poster anti-typo, dan evaluasi pasca-promo.",
        columns: [
          {
            title: "Produk",
            links: [
              { label: "Agent Canvas", href: "#product" },
              { label: "Jejak Agen", href: "#demo" },
              { label: "Divisi Agen", href: "#divisi" },
              { label: "Tur Produk", href: "#galeri" },
            ],
          },
          {
            title: "Studi Kasus",
            links: [
              { label: "Kedai Kopi Senja (F&B)", href: "/preview" },
              { label: "Toko Ritel Karya Lokal", href: "/preview" },
              { label: "Arsitektur 3 Lapis", href: "#arsitektur" },
              { label: "Preview Publik", href: "/preview" },
            ],
          },
          {
            title: "Tech League 2026",
            links: [
              { label: "Guardrail & HITL", href: "#perbandingan" },
              { label: "Simulasi 6 Tahap", href: "/preview" },
              { label: "Jadwalkan Uji Coba", href: "#talk" },
            ],
          },
        ],
        note: "Dibangun untuk Tech League 2026 · Data contoh sintetis.",
      }}
      volumes={["< 50 paket", "50-200 paket", "200-1.000 paket", "> 1.000 paket"]}
      onTalk={async () => {
        // Demo intake modal feedback only (no fake backend claim)
      }}
      onSubscribe={async () => {
        // Demo link request feedback only
      }}
    />
  );
}
