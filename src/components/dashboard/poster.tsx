"use client";

import { useId, useRef, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { formatRupiah } from "@/lib/umkm-engine";
import type { Poster } from "@/lib/workspace-model";
import { Btn } from "./ui";

const W = 1080;
const H = 1350;
// System sans keeps the PNG identical to the preview (web fonts are not available inside a serialized SVG image).
const FONT = "Arial, Helvetica, sans-serif";

function wrap(text: string, max: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const last = lines.at(-1);
    if (last && (last + " " + word).length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.slice(0, 3);
}

export function PosterSvg({ poster, svgRef, title }: { poster: Poster; svgRef?: React.Ref<SVGSVGElement>; title?: string }) {
  const titleId = useId();
  const lines = wrap(poster.offerName, 13);
  const price = formatRupiah(poster.priceIdr);
  const priceSize = price.length > 9 ? 150 : 176;
  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby={titleId} className="block h-auto w-full">
      <title id={titleId}>{title ?? `Poster ${poster.offerName} ${price}`}</title>
      <rect width={W} height={H} fill="#f3f1ec" />
      <rect x="0" y="0" width={W} height="14" fill="#111211" />
      <text x="84" y="150" fontFamily={FONT} fontSize="34" fontWeight="700" letterSpacing="4" fill="#111211">
        {poster.businessName.toUpperCase()}
      </text>
      <text x={W - 84} y="150" textAnchor="end" fontFamily={FONT} fontSize="28" fill="#5c5f5b">
        v{poster.planVersion}
      </text>
      <line x1="84" y1="196" x2={W - 84} y2="196" stroke="#111211" strokeOpacity="0.15" strokeWidth="2" />
      <text x="84" y="300" fontFamily={FONT} fontSize="38" fill="#5c5f5b">
        Promo spesial
      </text>
      {lines.map((l, i) => (
        <text key={i} x="80" y={420 + i * 128} fontFamily={FONT} fontSize="124" fontWeight="700" letterSpacing="-3" fill="#111211">
          {l}
        </text>
      ))}
      <text x="84" y={420 + lines.length * 128 + 20} fontFamily={FONT} fontSize="40" fill="#111211">
        Hanya {poster.targetQty} paket
      </text>
      <rect x="56" y="890" width={W - 112} height="330" rx="36" fill="#0c0d0d" />
      <text x="116" y="980" fontFamily={FONT} fontSize="36" fill="#b8bab6">
        Harga promo
      </text>
      <text x="108" y="1150" fontFamily={FONT} fontSize={priceSize} fontWeight="700" letterSpacing="-5" fill="#ffffff">
        {price}
      </text>
      <text x="84" y="1290" fontFamily={FONT} fontSize="28" fill="#5c5f5b">
        Pesan langsung di outlet atau lewat chat
      </text>
    </svg>
  );
}

export function PosterDownload({ poster }: { poster: Poster }) {
  const ref = useRef<SVGSVGElement>(null);
  const expiryNoticeId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const outdated = poster.status === "OUTDATED";

  async function download() {
    const svg = ref.current;
    if (!svg || busy || outdated) return;
    setBusy(true);
    setError(null);
    try {
      const xml = new XMLSerializer().serializeToString(svg);
      const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml;charset=utf-8" }));
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("render"));
        img.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      canvas.getContext("2d")!.drawImage(img, 0, 0, W, H);
      URL.revokeObjectURL(url);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
      if (!blob) throw new Error("png");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `poster-${poster.offerName.toLowerCase().replace(/\s+/g, "-")}-${poster.priceIdr}-v${poster.planVersion}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch {
      setError("Gagal membuat PNG. Coba lagi atau gunakan browser lain.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-hidden rounded-[12px] border border-[var(--d-line)] shadow-[0_8px_24px_rgba(17,18,17,0.08)]">
        <PosterSvg poster={poster} svgRef={ref} />
      </div>
      <Btn variant="primary" icon={busy ? Loader2 : Download} onClick={download} disabled={busy || outdated} aria-describedby={outdated ? expiryNoticeId : undefined}>
        Unduh PNG 1080 × 1350
      </Btn>
      {outdated ? (
        <p id={expiryNoticeId} className="text-[13px] text-[var(--d-warn)]">Poster kedaluwarsa — hitung ulang versi terbaru</p>
      ) : null}
      {error ? (
        <p role="alert" className="text-[13px] text-[var(--d-danger)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
