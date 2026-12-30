"use client";
// Rincian satu tugas otomatis: kapan, siapa, kirim ke mana, isi, dan riwayatnya. Juga isian alamat email penerima.

import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Bell, CalendarClock, Mail, Minus, PenLine, Pencil, Play, Plus, UserRound, X, type LucideIcon } from "lucide-react";
import { MAX_EMAIL, emailRapi, nextAutomationSlot, type AutomationJob, type AutomationRun, type Workspace } from "./mesin/workspace-model";
import { pintu, useKirim } from "./pintu";
import { Karakter, KepalaPanel } from "./bagian";
import { AGEN, hasilRamah, jadwalTeks, jamTeks, judulTugas, kapital, ramah, waktuTeks } from "./bahasa";

/** Daftar alamat. Ditambah dengan Enter, koma, atau tombolnya; tulisan yang belum ditambahkan ikut dibaca saat menyimpan. */
export function IsianEmail({ value, onChange, ketik, onKetik, saran, galat, onGalat }: { value: string[]; onChange: (v: string[]) => void; ketik: string; onKetik: (t: string) => void; saran: string; galat: string; onGalat: (t: string) => void }) {
  const tambah = (teks: string) => {
    const r = emailRapi([...value, ...teks.split(/[\s,;]+/)]);
    if (!r.ok) return onGalat(r.pesan);
    onChange(r.email); onKetik(""); onGalat("");
  };
  const tombol = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") { e.preventDefault(); if (ketik.trim()) tambah(ketik); }
    else if (e.key === "Backspace" && !ketik && value.length) onChange(value.slice(0, -1));
  };
  return (
    <div className="mt-3 grid gap-2.5">
      {value.length ? <ul className="flex flex-wrap gap-2" aria-label="Email penerima">{value.map((x) => (
        <li key={x} className="cb-well flex min-w-0 max-w-full items-center gap-1 rounded-full pl-4"><span className="min-w-0 truncate font-medium">{x}</span><button type="button" className="grid h-11 w-11 flex-none place-items-center rounded-full" aria-label={`Hapus ${x}`} onClick={() => onChange(value.filter((y) => y !== x))}><X size={15} aria-hidden="true" /></button></li>
      ))}</ul> : null}
      {value.length < MAX_EMAIL ? (
        <div className="flex gap-2">
          <input type="email" className="cb-input h-12! min-w-0 flex-1" aria-label="Alamat email" placeholder="nama@usaha.id" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={254} value={ketik} aria-invalid={!!galat} onChange={(e) => { onKetik(e.target.value); onGalat(""); }} onKeyDown={tombol} />
          <button type="button" className="cb-btn h-12!" disabled={!ketik.trim()} onClick={() => tambah(ketik)}><Plus size={16} aria-hidden="true" />Tambah</button>
        </div>
      ) : <p className="cb-muted text-[13px]">Paling banyak {MAX_EMAIL} alamat</p>}
      {galat ? <p role="alert" className="font-semibold text-[var(--cb-down)]">{galat}</p> : null}
      {!value.includes(saran) && value.length < MAX_EMAIL ? <button type="button" className="cb-btn cb-btn-sm justify-self-start" onClick={() => tambah(saran)}><Mail size={15} aria-hidden="true" />Pakai {saran}</button> : null}
    </div>
  );
}

const Bagian = ({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) => (
  <div className="flex gap-4 py-4"><Icon size={18} className="cb-muted mt-0.5 flex-none" aria-hidden="true" /><div className="min-w-0 flex-1"><dt className="cb-muted text-[13px]">{label}</dt><dd className="mt-0.5 min-w-0 [overflow-wrap:anywhere]">{children}</dd></div></div>
);
const tujuan = (d: AutomationJob["destination"]) => (d === "approval" ? "Persetujuan" : "Chat HQ");

export function RincianTugas({ id, job, ws, now, onUbah, onClose, toast }: { id: string; job: AutomationJob; ws: Workspace; now: number; onUbah: () => void; onClose: () => void; toast: (t: string) => void }) {
  const [buka, setBuka] = useState<string | null>(null);
  const [banyak, setBanyak] = useState(8);
  const { sibuk, galat, kirim } = useKirim("Tugas gagal dijalankan.");
  const riwayat = ws.automationRuns.filter((r) => r.jobId === job.id).reverse(), next = job.active ? nextAutomationSlot(job, now) : null;
  const coba = async () => { if (await kirim(() => pintu.jalankanOtomatis(job.id))) toast(job.email?.length ? "Selesai. Emailnya sudah disiapkan" : "Selesai dijalankan"); };
  return (
    <>
      <KepalaPanel id={id} judul={judulTugas(job)} onClose={onClose} />
      <div className="cb-scroll flex-1 overflow-y-auto px-6 pb-6 max-sm:px-5">
        <dl className="divide-y divide-[var(--cb-line)] rounded-[20px] px-5 shadow-[inset_0_0_0_1px_var(--cb-line-2)]">
          <Bagian icon={CalendarClock} label="Kapan"><b className="font-semibold">{jadwalTeks(job)} jam {jamTeks(job.time)}</b><span className="cb-muted block text-[13px]">{next === null ? "Sedang mati" : `Berikutnya ${waktuTeks(next, now)}`}</span></Bagian>
          <Bagian icon={UserRound} label="Dikerjakan oleh"><span className="flex items-center gap-2.5"><Karakter agen={job.agent} ukuran={28} /><b className="font-semibold">{AGEN[job.agent].nama}</b></span></Bagian>
          <Bagian icon={job.email?.length ? Mail : Bell} label="Kirim ke"><b className="font-semibold">{tujuan(job.destination)}</b>{job.email?.map((x) => <span key={x} className="block">{x}</span>)}</Bagian>
          <Bagian icon={PenLine} label="Tugasnya">{ramah(job.prompt)}</Bagian>
        </dl>
        <h3 className="mb-1 mt-7 flex items-center justify-between font-semibold">Riwayat{riwayat.length ? <span className="cb-muted text-[13px] font-medium">{riwayat.length} kali</span> : null}</h3>
        {riwayat.length ? <ol className="divide-y divide-[var(--cb-line)]">{riwayat.slice(0, banyak).map((r) => <BarisRiwayat key={r.id} r={r} now={now} buka={buka === r.id} onBuka={() => setBuka(buka === r.id ? null : r.id)} />)}</ol> : <p className="cb-muted py-3">Belum pernah jalan</p>}
        {riwayat.length > banyak ? <button type="button" className="cb-btn mx-auto mt-3 flex!" onClick={() => setBanyak((n) => n + 8)}><Plus size={16} aria-hidden="true" />Tampilkan lagi</button> : null}
      </div>
      <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5">
        {galat ? <p role="alert" className="mb-3 font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}
        <div className="flex gap-2"><button type="button" className="cb-btn h-12!" onClick={onUbah}><Pencil size={16} aria-hidden="true" />Ubah</button><button type="button" className="cb-btn cb-btn-ink h-12! flex-1" disabled={sibuk} onClick={() => void coba()}><Play size={16} aria-hidden="true" />{sibuk ? "Menjalankan" : "Coba sekarang"}</button></div>
      </footer>
    </>
  );
}

/** Email yang disiapkan bisa dibaca di sini. Status terkirim atau gagal baru ada setelah tersambung ke server. */
function BarisRiwayat({ r, now, buka, onBuka }: { r: AutomationRun; now: number; buka: boolean; onBuka: () => void }) {
  const Ikon = buka ? Minus : Plus;
  return (
    <li>
      <button type="button" aria-expanded={buka} className="flex w-full items-center gap-3 py-3.5 text-left" onClick={onBuka}>
        <Ikon size={17} className="cb-muted flex-none" aria-hidden="true" />
        <span className="min-w-0 flex-1"><b className="block font-semibold">{kapital(waktuTeks(r.at, now))}</b><span className="cb-muted block text-[13px]">{r.slotKey ? "Sesuai jadwal" : "Dicoba"}</span></span>
        {r.email ? <span className="rk-status is-tunggu">Email disiapkan</span> : null}
      </button>
      {buka ? (
        <div className="rk-muncul grid gap-3 pb-4 pl-[29px]">
          {r.email ? <article className="cb-well rounded-[18px] p-4 text-[14px] [overflow-wrap:anywhere]"><p className="cb-muted text-[13px]">Kepada {r.email.ke.join(", ")}</p><h4 className="mt-1 font-semibold">{r.email.judul}</h4><p className="mt-2 whitespace-pre-line leading-relaxed">{hasilRamah(r)}</p></article> : <p>{hasilRamah(r)}</p>}
        </div>
      ) : null}
    </li>
  );
}
