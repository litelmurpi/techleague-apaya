"use client";
// Tugas staf. Staf mengerjakan dan melaporkan hasil hitung; Pemilik mengirim tugas dan memutuskan koreksinya.

import { useState, type FormEvent } from "react";
import { Check, CircleCheck, ClipboardList, History, Plus, RotateCcw, Send } from "lucide-react";
import { formatQty } from "./mesin/umkm-engine";
import type { Workspace } from "./mesin/workspace-model";
import { Isian, Judul, KepalaPanel, Kosong, Kotak, PanelKanan } from "./bagian";
import { kapital, waktuTeks } from "./bahasa";
import { BESAR, desimal, keAngka } from "./data-view";
import { pintu, useKirim } from "./pintu";
import { bedaHitung, tindakHitung, type TugasStaf } from "./operasional";

export function TugasStafView({ ws, isOwner, toast }: { ws: Workspace; isOwner: boolean; toast: (t: string) => void }) {
  const [form, setForm] = useState<{ t?: TugasStaf; kunci: number } | null>(null);
  const [isi, setIsi] = useState(form);
  if (form && form !== isi) setIsi(form);
  const [banyak, setBanyak] = useState(8);
  const [now] = useState(Date.now);
  const semua = [...(ws.staffTasks ?? [])].reverse();
  const buka = semua.filter((t) => !t.selesaiAt), selesai = semua.filter((t) => t.selesaiAt).sort((a, b) => b.selesaiAt! - a.selesaiAt!);
  const bahan = (t: TugasStaf) => ws.items.find((b) => b.id === t.itemId);
  const tutup = (pesan?: string) => { setForm(null); if (pesan) toast(pesan); };

  return (
    <div className="rk grid items-start gap-4 lg:grid-cols-2">
      <Kotak label="Perlu dikerjakan" className="p-5">
        <Judul icon={ClipboardList} extra={isOwner ? <button type="button" className="cb-btn cb-btn-ink ml-auto" onClick={() => setForm({ kunci: Date.now() })}><Plus size={16} aria-hidden="true" />Buat tugas</button> : buka.length ? <span className="rk-hitung">{buka.length}</span> : null}>{isOwner ? "Sedang dikerjakan staf" : "Perlu dikerjakan"}</Judul>
        {buka.length ? <ul className="mt-2 divide-y divide-[var(--cb-line)]">{buka.map((t) => { const b = bahan(t); return (
          <li key={t.id} className="flex flex-wrap items-center gap-3 py-3.5">
            <div className="min-w-[190px] flex-1"><p className="font-semibold [overflow-wrap:anywhere]">{t.judul}</p><p className="cb-muted text-[13px]">{t.dari === "OPS" ? "Dari pantauan stok" : "Dari Pemilik"}, {waktuTeks(t.dibuatAt, now)}{b ? `. Tercatat ${b.stock === null ? "belum ada" : formatQty(b.stock, b.baseUnit)}` : ""}</p></div>
            {isOwner ? <span className="rk-status is-tunggu">Menunggu staf</span> : <button type="button" className="cb-btn cb-btn-ink max-sm:h-12! max-sm:w-full" aria-label={`Selesaikan ${t.judul}`} onClick={() => setForm({ t, kunci: Date.now() })}><Check size={16} aria-hidden="true" />Selesaikan</button>}
          </li>
        ); })}</ul> : <Kosong icon={CircleCheck} teks="Tidak ada tugas yang menunggu" />}
      </Kotak>

      <Kotak i={1} label="Sudah selesai" className="p-5">
        <Judul icon={History}>Sudah selesai</Judul>
        {selesai.length ? <ul className="mt-2 divide-y divide-[var(--cb-line)]">{selesai.slice(0, banyak).map((t) => { const b = bahan(t); return (
          <li key={t.id} className="flex flex-wrap items-center gap-3 py-3.5">
            <div className="min-w-[190px] flex-1">
              <p className="font-semibold [overflow-wrap:anywhere]">{t.judul}</p>
              {b && t.hitung !== undefined ? <p className={bedaHitung(t) ? "font-semibold text-[var(--cb-warn)]" : ""}>Dihitung {formatQty(t.hitung, b.baseUnit)}, tercatat {t.tercatat == null ? "belum ada" : formatQty(t.tercatat, b.baseUnit)}</p> : null}
              <p className="cb-muted text-[13px] [overflow-wrap:anywhere]">{t.catatan}. {kapital(waktuTeks(t.selesaiAt!, now))}</p>
            </div>
            {isOwner && b && tindakHitung(ws, t) ? <TindakHitung t={t} nama={b.name} tindak={tindakHitung(ws, t)!} toast={toast} /> : t.beres ? <span className="rk-status">Stok disamakan</span> : null}
          </li>
        ); })}</ul> : <Kosong icon={History} teks="Belum ada tugas yang selesai" />}
        {selesai.length > banyak ? <button type="button" className="cb-btn mx-auto mt-3 flex!" onClick={() => setBanyak((n) => n + 8)}><Plus size={16} aria-hidden="true" />Tampilkan lagi</button> : null}
      </Kotak>

      <PanelKanan buka={!!form} onClose={() => tutup()} judulId="tugas-staf-panel">
        {isi?.t ? <FormSelesai key={isi.kunci} t={isi.t} ws={ws} onClose={tutup} /> : isi ? <FormBuat key={isi.kunci} ws={ws} onClose={tutup} /> : null}
      </PanelKanan>
    </div>
  );
}

/** Selama stok belum bergerak, hasil hitung bisa langsung dipakai. Setelah itu harus dihitung ulang. */
function TindakHitung({ t, nama, tindak, toast }: { t: TugasStaf; nama: string; tindak: "SAMAKAN" | "ULANG"; toast: (t: string) => void }) {
  const { sibuk, galat, kirim } = useKirim();
  const samakan = tindak === "SAMAKAN";
  const jalankan = async () => {
    if (await kirim(() => (samakan ? pintu.koreksiStok({ itemId: t.itemId!, jadi: t.hitung!, alasan: `Hasil hitung staf: ${t.catatan}`, tugasId: t.id }) : pintu.buatTugas({ judul: `Hitung ulang ${nama}`, itemId: t.itemId })))) toast(samakan ? "Stok disamakan" : "Tugas dikirim ke staf");
  };
  return (
    <div className="grid justify-items-end gap-1.5 max-sm:w-full max-sm:justify-items-stretch">
      <button type="button" className="cb-btn" disabled={sibuk} onClick={() => void jalankan()}>{samakan ? <Check size={16} aria-hidden="true" /> : <RotateCcw size={16} aria-hidden="true" />}{samakan ? "Samakan stok" : "Minta hitung ulang"}</button>
      {galat ? <p role="alert" className="max-w-[260px] text-[13px] font-semibold text-[var(--cb-down)]">{galat}</p> : samakan ? null : <p className="cb-muted text-[12.5px]">Stok sudah berubah sejak dihitung</p>}
    </div>
  );
}

const Galat = ({ teks }: { teks: string }) => (teks ? <p role="alert" className="mb-3 font-semibold text-[var(--cb-down)]">{teks}</p> : null);

function FormSelesai({ t, ws, onClose }: { t: TugasStaf; ws: Workspace; onClose: (pesan?: string) => void }) {
  const b = ws.items.find((x) => x.id === t.itemId);
  const [hitung, setHitung] = useState("");
  const { sibuk, galat, setGalat, kirim } = useKirim();
  const simpan = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const catatan = String(new FormData(e.currentTarget).get("catatan") ?? "");
    if (await kirim(() => pintu.selesaikanTugas(t.id, { catatan, ...(b && hitung ? { hitung: keAngka(hitung) * BESAR[b.baseUnit].kali } : {}) }))) onClose("Tugas selesai");
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex min-h-0 flex-1 flex-col">
      <KepalaPanel id="tugas-staf-panel" judul={t.judul} sub={b ? `Tercatat ${b.stock === null ? "belum ada" : formatQty(b.stock, b.baseUnit)}` : undefined} onClose={() => onClose()} />
      <div className="cb-scroll grid flex-1 content-start gap-4 overflow-y-auto px-6 pb-6 max-sm:px-5">
        {b ? <Isian label={`Hasil hitung (${BESAR[b.baseUnit].nama})`}><input className="cb-input h-12! text-[16px]!" inputMode="decimal" placeholder="Boleh dikosongkan" value={hitung} maxLength={9} onChange={(e) => setHitung(desimal(e.target.value))} /></Isian> : null}
        <Isian label="Catatan hasil"><input name="catatan" className="cb-input h-12!" maxLength={300} placeholder={b ? "Sudah dihitung, kemasan utuh" : "Sudah dicek, semua lengkap"} /></Isian>
      </div>
      <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5"><Galat teks={galat} /><button type="submit" className="cb-btn cb-btn-ink h-12! w-full" disabled={sibuk}><Check size={16} aria-hidden="true" />Tandai selesai</button></footer>
    </form>
  );
}

function FormBuat({ ws, onClose }: { ws: Workspace; onClose: (pesan?: string) => void }) {
  const { sibuk, galat, setGalat, kirim } = useKirim();
  const simpan = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (await kirim(() => pintu.buatTugas({ judul: String(f.get("judul") ?? ""), itemId: String(f.get("bahan") ?? "") }))) onClose("Tugas dikirim ke staf");
  };
  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex min-h-0 flex-1 flex-col">
      <KepalaPanel id="tugas-staf-panel" judul="Buat tugas" onClose={() => onClose()} />
      <div className="cb-scroll grid flex-1 content-start gap-4 overflow-y-auto px-6 pb-6 max-sm:px-5">
        <Isian label="Tugas untuk staf"><input name="judul" className="cb-input h-12!" maxLength={300} autoComplete="off" placeholder="Cek kiriman susu pagi" /></Isian>
        <Isian label="Bahan yang perlu dihitung"><select name="bahan" className="cb-input h-12!"><option value="">Tidak ada</option>{ws.items.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Isian>
      </div>
      <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5"><Galat teks={galat} /><button type="submit" className="cb-btn cb-btn-ink h-12! w-full" disabled={sibuk}><Send size={16} aria-hidden="true" />Kirim ke staf</button></footer>
    </form>
  );
}
