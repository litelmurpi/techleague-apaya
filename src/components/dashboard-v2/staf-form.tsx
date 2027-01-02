"use client";
// Staf di Pengaturan, khusus Pemilik dengan akun sungguhan: undang lewat tautan, batalkan, dan cabut akses.
// Password dibuat staf sendiri dari tautannya. Tautannya hanya bisa disalin saat baru dibuat, karena server menyimpan sidiknya saja.

import { useState, type FormEvent } from "react";
import { Copy, Send, UserMinus, UserPlus } from "lucide-react";
import type { StaffInvite, StaffMember } from "@/lib/staff-view";
import type { Workspace } from "./kedai";
import { Isian, Konfirmasi } from "./bagian";
import { waktuTeks } from "./bahasa";
import { pintu, useKirim } from "./pintu";
import { TombolWa } from "./wa";

type Cabut = { jenis: "staf"; s: StaffMember } | { jenis: "undangan"; s: StaffInvite };
const inisial = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((x) => x[0]?.toUpperCase()).join("");
const Baris = ({ nama, isi, aktif, children }: { nama: string; isi: string; aktif: boolean; children: React.ReactNode }) => (
  <li className="flex flex-wrap items-center gap-x-3 gap-y-2.5 py-3 first:pt-0">
    <span className="rk-foto" data-peran="STAFF" aria-hidden="true">{inisial(nama)}</span>
    <span className="min-w-[150px] flex-1"><b className="flex flex-wrap items-center gap-2 font-semibold"><span className="[overflow-wrap:anywhere]">{nama}</span><span className={`rk-status text-[11.5px]! ${aktif ? "" : "is-awas"}`}>{aktif ? "Aktif" : "Menunggu"}</span></b><span className="cb-muted block text-[13px] [overflow-wrap:anywhere]">{isi}</span></span>
    {children}
  </li>
);

export function DaftarStaf({ ws, toast }: { ws: Workspace; toast: (t: string) => void }) {
  const { items, invites } = ws.staf, [now] = useState(Date.now);
  const [tambah, setTambah] = useState(false), [baru, setBaru] = useState<{ id: string; nama: string; tautan: string } | null>(null), [cabut, setCabut] = useState<Cabut | null>(null);
  const { sibuk, galat, setGalat, kirim } = useKirim("Undangan belum dibuat. Coba lagi.");
  const undang = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const nama = String(new FormData(e.currentTarget).get("nama") ?? "").trim();
    if (nama.length < 2) return setGalat("Isi nama stafnya, minimal 2 huruf.");
    let hasil: { id: string; token: string } | null = null;
    // Token di belakang tanda # tidak ikut terkirim ke log server.
    if (await kirim(() => pintu.undangStaf(nama, (h) => { hasil = h; })) && hasil) { const { id, token } = hasil as { id: string; token: string }; setTambah(false); setBaru({ id, nama, tautan: `${location.origin}/undangan#${token}` }); }
  };
  const salin = async () => { try { await navigator.clipboard.writeText(baru!.tautan); toast("Tautan undangan tersalin"); } catch { toast("Tautan gagal disalin. Pilih dan salin sendiri tautannya."); } };
  const ya = async () => {
    if (!cabut) return;
    const { jenis, s } = cabut;
    setCabut(null);
    if (await kirim(() => (jenis === "staf" ? pintu.cabutStaf(s.id) : pintu.batalUndangan(s.id)))) { if (baru?.id === s.id) setBaru(null); toast(jenis === "staf" ? `Akses ${s.name} dicabut` : `Undangan ${s.name} dibatalkan`); }
  };
  return (
    <>
      {items.length + invites.length ? (
        <ul className="divide-y divide-[var(--cb-line)]">
          {items.map((s) => <Baris key={s.id} nama={s.name} isi={s.email} aktif><button type="button" className="cb-btn cb-btn-sm text-[var(--cb-down)]! max-sm:w-full" disabled={sibuk} aria-label={`Cabut akses ${s.name}`} onClick={() => setCabut({ jenis: "staf", s })}><UserMinus size={15} aria-hidden="true" />Cabut akses</button></Baris>)}
          {invites.map((s) => <Baris key={s.id} nama={s.name} isi={`Undangan berlaku sampai ${waktuTeks(Date.parse(s.expiresAt), now)}`} aktif={false}><button type="button" className="cb-btn cb-btn-sm max-sm:w-full" disabled={sibuk} aria-label={`Batalkan undangan ${s.name}`} onClick={() => setCabut({ jenis: "undangan", s })}><UserMinus size={15} aria-hidden="true" />Batalkan</button></Baris>)}
        </ul>
      ) : null}
      {baru ? (
        <div className="cb-well grid gap-3 rounded-[20px] p-4" role="status">
          <p className="font-semibold">Kirim tautan ini ke {baru.nama}</p>
          <input readOnly value={baru.tautan} aria-label={`Tautan undangan ${baru.nama}`} className="cb-input h-12! w-full text-[13px]!" onFocus={(e) => e.currentTarget.select()} />
          <div className="grid gap-2 sm:grid-cols-2"><button type="button" className="cb-btn h-11!" onClick={() => void salin()}><Copy size={16} aria-hidden="true" />Salin tautan</button><TombolWa pesan={`Halo ${baru.nama}, ini undangan untuk masuk ke ${ws.name} di Kopilot. Buka tautannya, lalu buat password: ${baru.tautan}`} label="Kirim undangan" className="h-11!" /></div>
          <p className="cb-muted text-[13px]">Tautan ini hanya tampil sekali dan hanya bisa dipakai satu orang.</p>
        </div>
      ) : null}
      {tambah ? (
        <form onSubmit={undang} onChange={() => setGalat("")} noValidate className="grid gap-3.5">
          <Isian label="Nama staf"><input name="nama" className="cb-input h-12!" maxLength={60} autoComplete="off" autoFocus /></Isian>
          <div className="flex flex-wrap gap-2"><button type="submit" className="cb-btn cb-btn-ink max-sm:h-12! max-sm:w-full" disabled={sibuk}><Send size={16} aria-hidden="true" />{sibuk ? "Membuat tautan" : "Buat tautan undangan"}</button><button type="button" className="cb-btn cb-btn-ghost max-sm:h-12! max-sm:w-full" onClick={() => { setTambah(false); setGalat(""); }}>Batal</button></div>
        </form>
      ) : <button type="button" className="cb-btn justify-self-start max-sm:h-12! max-sm:w-full" onClick={() => { setBaru(null); setTambah(true); }}><UserPlus size={16} aria-hidden="true" />Undang staf</button>}
      {galat ? <p role="alert" className="font-semibold text-[var(--cb-down)]">{galat}</p> : null}
      <Konfirmasi buka={!!cabut} judul={cabut?.jenis === "staf" ? `Cabut akses ${cabut.s.name}?` : `Batalkan undangan ${cabut?.s.name ?? ""}?`} aksi={cabut?.jenis === "staf" ? "Cabut akses" : "Batalkan undangan"} onBatal={() => setCabut(null)} onYa={() => void ya()}>
        {cabut?.jenis === "staf" ? `${cabut.s.name} langsung keluar dan tidak bisa masuk lagi. Transaksi dan tugas yang sudah dicatat tetap ada.` : "Tautan yang sudah dikirim tidak bisa dipakai lagi."}
      </Konfirmasi>
    </>
  );
}
