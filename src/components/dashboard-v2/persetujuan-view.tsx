"use client";
// Persetujuan: antrean belanja di kiri, rincian dan keputusan di kanan. Di layar kecil rincian dibuka sebagai panel.

import { TombolWa, pesanPesanan } from "./wa";
import { useState } from "react";
import { Calculator, CircleCheck, MessageSquare, PackageCheck, ReceiptText, Truck } from "lucide-react";
import { formatRupiah } from "@/lib/umkm-engine";
import type { PurchaseOrder, Workspace } from "./kedai";
import { Bola, Karakter, Kosong, Kotak, PanelKanan, Tab, type Panel, type Tujuan } from "./bagian";
import { FormRencana } from "./rencana-form";
import { IsiBelanja, STATUS_BELANJA, bahan, drafBaru, drafTerbuka, terbuka } from "./belanja";
import { waktuTeks } from "./bahasa";

const DATANG: Record<PurchaseOrder["datang"], string> = { LENGKAP: "Sudah datang", SEBAGIAN: "Datang sebagian", BELUM: "Menunggu barang" };

function PesanSupplier({ ws, po }: { ws: Workspace; po: PurchaseOrder }) {
  const d = ws.drafts.find((x) => x.id === po.draftId);
  return d ? <TombolWa pesan={pesanPesanan(ws, { ...d, poNumber: po.poNumber })} label="Kirim pesanan" className="max-sm:w-full" /> : null;
}

export function PersetujuanView({ ws, onPanel, onGo, toast }: { toast: (t: string) => void; ws: Workspace; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void }) {
  const [tab, setTab] = useState<"tunggu" | "selesai">("tunggu");
  const [pilih, setPilih] = useState<string | null>(null);
  const [now] = useState(Date.now);
  const [rencana, setRencana] = useState(0);
  const tunggu = drafTerbuka(ws);
  const selesai = ws.drafts.filter((d) => !terbuka(d) && d.status !== "SUPERSEDED").sort((a, b) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0));
  const daftar = tab === "tunggu" ? tunggu : selesai;
  const d = ws.drafts.find((x) => x.id === pilih) ?? daftar[0];
  const berikut = tunggu.find((x) => x.id !== d?.id);
  const buka = (id: string) => { setPilih(id); if (!window.matchMedia("(min-width: 1024px)").matches) onPanel({ type: "po", id }); };
  // Panel dari kolom kanan: supplier tetap memakai panel, belanja pengganti cukup dipilih di sini.
  const teruskan = (p: Panel) => (p?.type === "po" ? (setTab("tunggu"), setPilih(p.id)) : onPanel(p));

  const jadi = (offerId: string) => { const b = drafBaru(offerId); setRencana(0); toast(b ? "Rencana dibuat, belanjanya menunggu keputusanmu" : "Rencana dibuat, bahannya sudah cukup"); if (b) { setTab("tunggu"); setPilih(b.id); } };

  return (
    <div className="rk grid items-start gap-4 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
      <Kotak label="Daftar belanja" className="p-3">
        <button type="button" className="cb-btn mb-2 h-11! w-full" disabled={!ws.offers.length} onClick={() => setRencana(Date.now())}><Calculator size={16} aria-hidden="true" />Buat rencana promo</button>
        <Tab label="Status belanja" value={tab} onChange={(v) => { setTab(v); setPilih(null); }} items={[{ id: "tunggu", label: "Menunggu", jumlah: tunggu.length }, { id: "selesai", label: "Selesai", jumlah: selesai.length }]} />
        {daftar.length ? (
          <ul className="mt-2 grid gap-1">
            {daftar.map((x) => { const s = STATUS_BELANJA[x.status]; return (
              <li key={x.id}><button type="button" className="rk-baris max-lg:shadow-none!" aria-current={x.id === d?.id ? "true" : undefined} onClick={() => buka(x.id)}>
                <Karakter agen="OPS" ukuran={38} />
                <span className="min-w-0 flex-1"><b className="block font-semibold">{bahan(x)}</b><span className="cb-muted block text-[12.5px]">{x.offerName}, {waktuTeks(x.decidedAt ?? x.createdAt, now)}</span></span>
                <span className="grid justify-items-end gap-1">{x.items.length ? <b className="font-semibold">{formatRupiah(x.totalIdr)}</b> : null}<span className={`rk-status is-${s.nada} text-[11.5px]!`}>{s.teks}</span></span>
              </button></li>
            ); })}
          </ul>
        ) : tab === "tunggu" ? <Kosong icon={CircleCheck} teks="Semua sudah diputuskan"><button type="button" className="cb-btn" onClick={() => onGo("chat")}><MessageSquare size={16} aria-hidden="true" />Tanya HQ</button></Kosong> : <Kosong icon={ReceiptText} teks="Belum ada belanja yang diputuskan" />}
      </Kotak>

      {d ? (
        <Kotak i={1} label="Rincian belanja" className="flex min-h-[560px] flex-col max-lg:hidden">
          <IsiBelanja key={d.id + d.status} d={d} ws={ws} judulId="persetujuan-judul" onPanel={teruskan} onSetuju={() => setPilih(d.id)} onLanjut={berikut ? () => { setTab("tunggu"); setPilih(berikut.id); } : undefined} />
        </Kotak>
      ) : null}

      {ws.purchaseOrders.length ? (
        <Kotak i={2} label="Belanja tercatat" className="p-5 lg:col-span-2">
          <h2 className="text-[16px] font-semibold">Belanja tercatat</h2>
          <ul className="mt-2 divide-y divide-[var(--cb-line)]">
            {[...ws.purchaseOrders].reverse().map((po) => <li key={po.id} className="flex flex-wrap items-center gap-3 py-3"><Bola icon={po.datang === "LENGKAP" ? PackageCheck : Truck} warna={po.datang === "LENGKAP" ? "untung" : "mati"} /><span className="min-w-0 flex-1"><b className="block font-semibold">{po.supplierName}</b><span className="cb-muted block text-[12.5px]">{po.poNumber}, dipesan {waktuTeks(po.createdAt, now)}</span></span><b className="font-semibold">{formatRupiah(po.totalIdr)}</b><span className={`rk-status ${po.datang === "LENGKAP" ? "" : "is-tunggu"}`}>{DATANG[po.datang]}</span>{po.datang === "LENGKAP" ? null : <PesanSupplier ws={ws} po={po} />}</li>)}
          </ul>
        </Kotak>
      ) : null}
      <PanelKanan buka={rencana > 0} onClose={() => setRencana(0)} judulId="rencana-panel">{rencana ? <FormRencana key={rencana} ws={ws} onClose={() => setRencana(0)} onJadi={jadi} /> : null}</PanelKanan>
    </div>
  );
}
