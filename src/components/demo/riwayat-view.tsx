"use client";
// Riwayat (audit log): siapa melakukan apa, dikelompokkan per hari.

import { useState } from "react";
import { History, Search } from "lucide-react";
import type { Actor, Workspace } from "./mesin/workspace-model";
import { Kosong, Kotak, Tab } from "./bagian";
import { PELAKU, aksiTeks, hariTeks, kapital, ramah, waktuTeks } from "./bahasa";

const HASIL: Record<string, [string, string]> = { DENIED: ["Tidak diizinkan", "stop"], CONFLICT: ["Data berubah", "awas"], BLOCKED: ["Tertahan", "awas"] };

const JENIS = [
  { id: "belanja", label: "Belanja", pola: /^PO_/ },
  { id: "promo", label: "Promo", pola: /^(PLAN|EVALUATION|GUARDRAIL)/ },
  { id: "kasir", label: "Kasir", pola: /^SALE_/ },
  { id: "stok", label: "Stok", pola: /^STOCK_/ },
  { id: "data", label: "Menu dan supplier", pola: /^(ITEM|OFFER|QUOTE|POLICY|WORKSPACE)/ },
  { id: "tugas", label: "Tugas dan laporan", pola: /^(TASK|AUTOMATION|REPORT)/ },
];

export function RiwayatView({ ws }: { ws: Workspace }) {
  const [siapa, setSiapa] = useState<"semua" | "OWNER" | "STAFF" | "hq">("semua");
  const [jenis, setJenis] = useState("");
  const [cari, setCari] = useState("");
  const [banyak, setBanyak] = useState(30);
  const [now] = useState(Date.now);
  const masuk = (a: Actor) => siapa === "semua" || (siapa === "hq" ? a === "AGENT" || a === "SYSTEM" : a === siapa);
  const semua = ws.audit.map((e) => ({ e, judul: aksiTeks(e), isi: ramah(`${/^(draft|plan|auto|run)-?\S*$/.test(e.target) ? "" : `${e.target}. `}${e.detail}`) }))
    .sort((a, b) => b.e.at - a.e.at)
    .filter((x) => masuk(x.e.actor) && (!jenis || JENIS.find((j) => j.id === jenis)!.pola.test(x.e.action)) && `${x.judul} ${x.isi}`.toLowerCase().includes(cari.trim().toLowerCase()));
  const hari = new Map<string, typeof semua>();
  semua.slice(0, banyak).forEach((x) => { const h = kapital(hariTeks(x.e.at, now)); hari.set(h, [...(hari.get(h) ?? []), x]); });

  return (
    <div className="rk grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="max-sm:w-full"><Tab label="Dilakukan oleh" value={siapa} onChange={setSiapa} items={[{ id: "semua", label: "Semua" }, { id: "OWNER", label: "Pemilik" }, { id: "STAFF", label: "Staf" }, { id: "hq", label: "HQ" }]} /></div>
        <label><span className="sr-only">Jenis kegiatan</span><select className="cb-input h-11! w-auto! rounded-full! max-sm:w-full!" value={jenis} onChange={(e) => setJenis(e.target.value)}><option value="">Semua kegiatan</option>{JENIS.map((j) => <option key={j.id} value={j.id}>{j.label}</option>)}</select></label>
        <label className="relative ml-auto min-w-0 flex-1 sm:max-w-[280px]"><span className="sr-only">Cari riwayat</span><Search size={17} className="cb-muted pointer-events-none absolute left-4 top-1/2 -translate-y-1/2" aria-hidden="true" /><input type="search" className="cb-input h-11! rounded-full! pl-11!" placeholder="Cari riwayat" value={cari} onChange={(e) => setCari(e.target.value)} /></label>
      </div>
      <Kotak label="Riwayat" className="px-5 py-3 max-sm:px-4">
        {semua.length ? [...hari].map(([h, isi]) => (
          <section key={h} className="py-2">
            <h2 className="cb-muted py-1 text-[13px] font-semibold">{h}</h2>
            <ol className="divide-y divide-[var(--cb-line)]">
              {isi.map(({ e, judul, isi: detail }) => <li key={e.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-3"><time className="cb-muted w-[46px] flex-none pt-px text-[13px]" dateTime={new Date(e.at).toISOString()}>{waktuTeks(e.at, now).split(" jam ")[1]}</time><div className="min-w-[200px] flex-1"><p className="font-semibold">{judul}</p><p className="cb-muted text-[13px] [overflow-wrap:anywhere]">{detail}</p></div>{HASIL[e.outcome] ? <span className={`rk-status is-${HASIL[e.outcome][1]}`}>{HASIL[e.outcome][0]}</span> : null}<span className="cb-muted w-[74px] text-right text-[13px]">{PELAKU[e.actor]}</span></li>)}
            </ol>
          </section>
        )) : <Kosong icon={History} teks={ws.audit.length ? "Tidak ada riwayat yang cocok" : "Belum ada riwayat"}>{ws.audit.length ? <button type="button" className="cb-btn" onClick={() => { setCari(""); setSiapa("semua"); setJenis(""); }}>Tampilkan semua</button> : null}</Kosong>}
        {semua.length > banyak ? <button type="button" className="cb-btn mx-auto my-3 flex!" onClick={() => setBanyak((n) => n + 30)}>Tampilkan lagi</button> : null}
      </Kotak>
    </div>
  );
}
