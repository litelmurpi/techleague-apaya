"use client";
// Laporan ke email: tambah alamat, masukkan kode konfirmasi, kirim laporan terakhir, dan hapus alamat.

import { useState, type FormEvent } from "react";
import { Check, CircleAlert, KeyRound, Mail, Plus, Send, Trash2 } from "lucide-react";
import { MAX_RECIPIENTS } from "@/lib/report-email-view";
import type { Workspace } from "./kedai";
import { Isian, Judul, Kotak } from "./bagian";
import { waktuTeks } from "./bahasa";
import { pintu, useKirim } from "./pintu";

const KIRIMAN = { SENT: "Terkirim", SENDING: "Sedang dikirim", FAILED: "Gagal dikirim" } as const;

export function EmailLaporan({ ws, i = 1 }: { ws: Workspace; i?: number }) {
  const { sibuk, galat, setGalat, kirim } = useKirim("Belum berhasil. Coba lagi."), [now] = useState(Date.now), [info, setInfo] = useState(""), [tambah, setTambah] = useState(false);
  const { items, enabled } = ws.emailLaporan;
  const jalan = async (kerja: Parameters<typeof kirim>[0], pesan: string) => { setInfo(""); const ok = await kirim(kerja); if (ok) setInfo(pesan); return ok; };
  const kirimAlamat = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get("email") ?? "").trim();
    if (await jalan(() => pintu.tambahEmail(email), `Kode dikirim ke ${email}`)) setTambah(false);
  };
  return (
    <Kotak i={i} label="Kirim laporan ke email" className="p-5">
      <Judul icon={Mail}>Kirim laporan ke email</Judul>
      {!enabled ? <p className="cb-muted mt-3">Pengiriman email belum diaktifkan.</p> : <>
        {items.length ? <ul className="mt-2 divide-y divide-[var(--cb-line)]">{items.map((r) => (
          <li key={r.id} className="py-3.5">
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1"><p className="truncate font-semibold" title={r.email}>{r.email}</p><p className="cb-muted text-[13px]">{!r.verified ? "Menunggu kode" : r.lastDelivery ? `${KIRIMAN[r.lastDelivery.status]} ${waktuTeks(Date.parse(r.lastDelivery.at), now)}` : "Laporan berikutnya dikirim ke sini"}</p></div>
              <button type="button" className="cb-btn w-11! flex-none px-0!" disabled={sibuk} aria-label={`Hapus ${r.email}`} onClick={() => void jalan(() => pintu.hapusEmail(r.id), "Alamat dihapus")}><Trash2 size={16} aria-hidden="true" /></button>
            </div>
            {r.verified ? <button type="button" className="cb-btn mt-2.5 w-full" disabled={sibuk} onClick={() => void jalan(() => pintu.kirimLaporan(r.id), `Laporan terakhir dikirim ke ${r.email}`)}><Send size={16} aria-hidden="true" />Kirim laporan terakhir</button>
              : <FormKode id={r.id} email={r.email} sibuk={sibuk} jalan={jalan} onUbah={() => setGalat("")} />}
          </li>
        ))}</ul> : null}
        {tambah || !items.length ? (
          <form className="mt-3 grid gap-2.5" onSubmit={kirimAlamat} onChange={() => setGalat("")} noValidate>
            <Isian label="Alamat email"><input name="email" type="email" className="cb-input h-12!" autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={254} placeholder="nama@usaha.id" /></Isian>
            <button type="submit" className="cb-btn cb-btn-ink h-12! w-full" disabled={sibuk}><Mail size={16} aria-hidden="true" />{sibuk ? "Mengirim" : "Kirim kode"}</button>
          </form>
        ) : items.length < MAX_RECIPIENTS ? <button type="button" className="cb-btn mt-2 w-full" onClick={() => setTambah(true)}><Plus size={16} aria-hidden="true" />Tambah alamat</button> : null}
        {galat ? <p role="alert" className="mt-3 flex items-center gap-2 font-semibold text-[var(--cb-down)]"><CircleAlert size={16} className="flex-none" aria-hidden="true" />{galat}</p> : null}
        {info && !galat ? <p role="status" className="mt-3 flex items-center gap-2 font-medium text-[var(--cb-up)] [overflow-wrap:anywhere]"><Check size={16} className="flex-none" aria-hidden="true" />{info}</p> : null}
      </>}
    </Kotak>
  );
}

function FormKode({ id, email, sibuk, jalan, onUbah }: { id: string; email: string; sibuk: boolean; jalan: (kerja: () => ReturnType<typeof pintu.konfirmasiEmail>, pesan: string) => Promise<boolean>; onUbah: () => void }) {
  return (
    <form className="mt-2.5 grid gap-2.5" onSubmit={(e) => { e.preventDefault(); const kode = String(new FormData(e.currentTarget).get("kode") ?? ""); void jalan(() => pintu.konfirmasiEmail(id, kode), "Alamat sudah dikonfirmasi"); }} onChange={onUbah} noValidate>
      <Isian label="Kode dari email"><input name="kode" className="cb-input h-12! tracking-[.2em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="000000" /></Isian>
      <div className="grid grid-cols-2 gap-2"><button type="button" className="cb-btn" disabled={sibuk} onClick={() => void jalan(() => pintu.tambahEmail(email), `Kode baru dikirim ke ${email}`)}><Mail size={16} aria-hidden="true" />Kirim ulang</button><button type="submit" className="cb-btn cb-btn-ink" disabled={sibuk}><KeyRound size={16} aria-hidden="true" />Konfirmasi</button></div>
    </form>
  );
}
