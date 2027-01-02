// Tombol WhatsApp: membuka chat dengan pesan yang sudah terisi. Pengirimannya tetap ditekan sendiri di WhatsApp.
import { formatRupiah } from "./mesin/umkm-engine";
import type { PoDraft, Workspace } from "./mesin/workspace-model";

/** Nomor dalam bentuk internasional tanpa tanda, misalnya 6281234567890. null = bukan nomor yang bisa dipakai. */
export function nomorWa(teks: string): string | null {
  if (/[^\d\s()+.-]/.test(teks)) return null;
  const d = teks.replace(/\D/g, ""), n = teks.trim().startsWith("+") ? d : d.startsWith("0") ? `62${d.slice(1)}` : d.startsWith("8") ? `62${d}` : d;
  return /^[1-9]\d{9,14}$/.test(n) ? n : null;
}
/** Tanpa nomor, WhatsApp meminta pengguna memilih kontaknya. */
export const linkWa = (pesan: string, nomor?: string) => `https://wa.me/${nomor ?? ""}?text=${encodeURIComponent(pesan)}`;

const samaNama = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const nomorSupplier = (ws: Pick<Workspace, "quotes">, nama: string) => ws.quotes.find((q) => q.whatsapp && samaNama(q.supplierName, nama))?.whatsapp;

export function pesanPesanan(ws: Pick<Workspace, "name" | "outletName">, d: Pick<PoDraft, "supplierName" | "items" | "totalIdr" | "poNumber">): string {
  return [`Halo ${d.supplierName}, saya dari ${ws.name}, ${ws.outletName}. Mau pesan:`, ...d.items.map((i) => `- ${i.itemName}, ${i.packs} × ${i.packLabel}`), `Total ${formatRupiah(d.totalIdr)}.`, ...(d.poNumber ? [`Nomor pesanan ${d.poNumber}.`] : []), "Bisa dikirim kapan?"].join("\n");
}

const LogoWa = ({ size = 16 }: { size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" className="flex-none" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" /></svg>
);

export function TombolWa({ pesan, nomor, label, className = "" }: { pesan: string; nomor?: string; label: string; className?: string }) {
  return <a href={linkWa(pesan, nomor)} target="_blank" rel="noopener noreferrer" className={`cb-btn bg-[#0b7a43]! text-white! shadow-none! hover:bg-[#096637]! ${className}`}><LogoWa />{label}<span className="sr-only"> lewat WhatsApp, terbuka di tab baru</span></a>;
}
