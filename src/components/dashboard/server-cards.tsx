// Cards for artifacts that exist only on the server. No approve button: there is no approval API yet.
import { formatRupiah } from "@/lib/umkm-engine";
import { stepLabel } from "./hq-chat-model";
import type { ServerCard } from "./server-chat-model";

const DRAFT_STATUS: Record<string, string> = { PENDING_OWNER_APPROVAL: "Menunggu persetujuan", SUPERSEDED: "Diganti versi baru" };
const shell = "overflow-hidden rounded-[14px] border border-[var(--d-line)] bg-[var(--d-surface)]";
const head = "flex flex-wrap items-center justify-between gap-2 border-b border-[var(--d-line)] px-4 py-2.5 text-[13.5px] font-semibold";

export function ServerCardView({ card }: { card: ServerCard }) {
  if (card.kind === "PO_DRAFT") {
    return (
      <section className={shell}>
        <h3 className={head}>
          Draf PO v{card.version}
          <span className="text-[12.5px] font-medium text-[var(--d-warn)]">{DRAFT_STATUS[card.status] ?? card.status}</span>
        </h3>
        <div className="flex flex-col gap-1.5 px-4 py-3 text-[14px]">
          {card.items.map((i) => (
            <div key={i.itemId} className="flex flex-wrap justify-between gap-x-3">
              <span>
                {i.itemName} · {i.supplierName} · {i.packs} × {i.packLabel}
              </span>
              <span className="tabular-nums">{formatRupiah(i.totalIdr)}</span>
            </div>
          ))}
          <div className="flex justify-between border-t border-[var(--d-line)] pt-1.5 font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{formatRupiah(card.totalIdr)}</span>
          </div>
        </div>
        <div className="border-t border-[var(--d-line)] px-4 py-2.5 text-[12.5px] text-[var(--d-mute)]">Belum ada PO tercatat. Persetujuan dari server belum tersedia.</div>
      </section>
    );
  }
  if (card.kind === "PROMO_POSTER") {
    const png = `data:image/png;base64,${card.pngBase64}`;
    return (
      <section className={shell}>
        <h3 className={head}>Poster promo</h3>
        <div className="flex flex-wrap gap-4 p-4">
          {/* A data URL has nothing for next/image to optimize. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={png} width={card.width} height={card.height} alt={`Poster ${card.copy.offerName} ${card.copy.priceLabel}`} className="h-auto w-[132px] rounded-[8px] border border-[var(--d-line)] sm:w-[160px]" />
          <div className="flex min-w-[96px] flex-1 flex-col items-start gap-2 text-[14px]">
            <p className="font-semibold">
              {card.copy.offerName} · <span className="tabular-nums">{formatRupiah(card.priceIdr)}</span>
            </p>
            <p className="text-[13px] text-[var(--d-mute)]">{card.copy.promoPeriod}</p>
            <a href={png} download={`poster-${card.id}.png`} className="mt-auto font-medium text-[var(--d-agent)] underline underline-offset-4">
              Unduh PNG
            </a>
          </div>
        </div>
      </section>
    );
  }
  return (
    <p className="text-[13px] text-[var(--d-mute)]">
      {stepLabel(card.tool)} · {card.status === "ok" ? "Berhasil" : "Perlu dicek"}
    </p>
  );
}
