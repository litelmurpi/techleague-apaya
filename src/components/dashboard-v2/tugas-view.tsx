"use client";
// Tugas otomatis: Otomasi dengan bahasa pemilik kedai. Mesin dan datanya tetap workspace-model.

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, Bell, Check, ChartColumn, ClipboardCheck, Clock, History, ListChecks, Mail, MessageSquare, PanelRight, PenLine, Play, Plus, Power, ShieldCheck, Store, Trash2 } from "lucide-react";
import { emailRapi, nextAutomationSlot, parsePrompt, type AgentKey, type AutomationInput, type AutomationJob, type AutomationRun, type Workspace } from "./mesin/workspace-model";
import { pintu, useKedai, useKirim } from "./pintu";
import { IsianEmail, RincianTugas } from "./otomasi-panel";
import { Isian, Judul, Karakter, KepalaPanel, Konfirmasi, Kotak, PanelKanan, Tab, angka, ribuan, type Panel, type Tujuan } from "./bagian";
import { drafTerbuka } from "./belanja";
import { TugasStafView } from "./tugas-staf-view";
import { hasilRamah, jadwalTeks, jamTeks, judulTugas, kapital, ramah, tafsirTugas, waktuTeks } from "./bahasa";

type Kerja = "OPS" | "FINANCE" | "HQ" | "CATATAN" | "LAPORAN";
type Jenis = Exclude<Kerja, "CATATAN"> | "TULIS";
type Hari = AutomationInput["cadence"];
const ID = "tugas-panel-judul";

const HARI: { id: Hari; label: string }[] = [
  { id: "daily", label: "Setiap hari" }, { id: "weekdays", label: "Senin sampai Jumat" }, { id: "weekly", label: "Setiap Senin" }, { id: "monthly", label: "Setiap tanggal 1" },
];
const JAM = [{ id: "07:00", label: "Pagi" }, { id: "12:00", label: "Siang" }, { id: "21:00", label: "Malam" }];
const PILIHAN: { id: Exclude<Jenis, "TULIS">; judul: string; isi: string; jam: string; hari: Hari }[] = [
  { id: "LAPORAN", judul: "Kirim laporan penjualan", isi: "Omzet, laba, dan menu terlaris dirangkum lalu dikirim.", jam: "07:00", hari: "daily" },
  { id: "OPS", judul: "Cek stok", isi: "Kalau ada bahan yang kurang, belanjanya disiapkan untuk kamu setujui.", jam: "21:00", hari: "daily" },
  { id: "FINANCE", judul: "Cek untung menu", isi: "Kamu dikabari apakah harganya masih menutup modal.", jam: "07:00", hari: "weekdays" },
  { id: "HQ", judul: "Ingatkan belanja", isi: "Kamu diingatkan kalau ada belanja yang belum diputuskan.", jam: "08:00", hari: "daily" },
];
const SEMINGGU = [[1, "Sen"], [2, "Sel"], [3, "Rab"], [4, "Kam"], [5, "Jum"], [6, "Sab"], [0, "Min"]] as const;
const KERJA: { id: Kerja; label: string }[] = [{ id: "LAPORAN", label: "Laporan penjualan" }, { id: "OPS", label: "Cek stok" }, { id: "FINANCE", label: "Cek untung menu" }, { id: "HQ", label: "Ingatkan belanja" }, { id: "CATATAN", label: "Ingatkan aku saja" }];
const B = ({ children }: { children: ReactNode }) => <b className="font-semibold text-[var(--cb-text)]">{children}</b>;

/** Satu tugas dibaca sebagai satu kalimat, bukan sebagai alur teknis. */
function Kalimat({ job, ws }: { job: Pick<AutomationInput, "agent" | "cadence" | "time" | "prompt" | "destination" | "days" | "note" | "report">; ws: Workspace }) {
  const p = parsePrompt(job.prompt, ws.offers);
  const menu = ws.offers.find((o) => o.id === p.offerId)?.name;
  const kapan = <><B>{jadwalTeks(job)}</B> jam <B>{jamTeks(job.time)}</B></>;
  if (job.note) return <>{kapan}, ingatkan: <B>{job.prompt || "..."}</B></>;
  if (job.report) return <>{kapan}, kirim laporan penjualan <B>{job.cadence === "monthly" ? "bulan lalu" : job.cadence === "weekly" ? "7 hari terakhir" : "kemarin"}</B>.</>;
  if (job.agent === "OPS") return <>{kapan}, cek bahan{menu ? <> untuk <B>{p.targetQty ? `${p.targetQty} ` : ""}{menu}</B></> : null}. Kalau ada yang kurang, {job.destination === "approval" ? "siapkan belanjanya untuk kamu setujui" : "kabari lewat Chat HQ"}.</>;
  if (job.agent === "FINANCE") return <>{kapan}, cek apakah {menu ? <B>{menu}</B> : "menu"} masih untung, lalu kabari lewat Chat HQ.</>;
  if (job.agent === "CREATIVE") return <>{kapan}, kabari poster promo yang siap dipakai.</>;
  return <>{kapan}, ingatkan belanja yang belum kamu putuskan.</>;
}

export function TugasHalaman({ ws, awal, onPanel, onGo, toast }: { ws: Workspace; awal: "otomatis" | "staf"; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void; toast: (t: string) => void }) {
  const [tab, setTab] = useState(awal);
  const buka = (ws.staffTasks ?? []).filter((t) => !t.selesaiAt).length;
  return (
    <div className="grid gap-4">
      <div className="max-sm:w-full sm:w-max"><Tab label="Bagian tugas" value={tab} onChange={setTab} items={[{ id: "otomatis", label: "Otomatis", jumlah: ws.automations.filter((j) => j.active).length }, { id: "staf", label: "Untuk staf", jumlah: buka }]} /></div>
      {tab === "otomatis" ? <TugasView ws={ws} onPanel={onPanel} onGo={onGo} toast={toast} /> : <TugasStafView ws={ws} isOwner toast={toast} />}
    </div>
  );
}

function TugasView({ ws, onPanel, onGo, toast }: { ws: Workspace; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void; toast: (t: string) => void }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(t); }, []);
  const [form, setForm] = useState<{ job?: AutomationJob; jenis?: Jenis; kunci: number } | null>(null);
  const [isi, setIsi] = useState(form);
  if (form && form !== isi) setIsi(form);
  const buka = (job?: AutomationJob, jenis?: Jenis) => setForm({ job, jenis, kunci: Date.now() });
  const [rincian, setRincian] = useState<string | null>(null);
  const [terakhirDibuka, setTerakhirDibuka] = useState(rincian);
  if (rincian && rincian !== terakhirDibuka) setTerakhirDibuka(rincian);
  const dilihat = ws.automations.find((j) => j.id === terakhirDibuka);
  const riwayat = [...ws.automationRuns].reverse();
  const waktu = Math.max(now, riwayat[0]?.at ?? 0);

  return (
    <div className="rk @container">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-2 font-medium"><ShieldCheck size={18} className="flex-none text-[var(--cb-up)]" aria-hidden="true" />HQ tidak akan belanja tanpa persetujuanmu</p>
        <button type="button" className="cb-btn cb-btn-ink max-sm:h-12! max-sm:w-full" onClick={() => buka()}><Plus size={16} aria-hidden="true" />Tambah tugas</button>
      </div>

      <div className="grid grid-cols-12 items-start gap-4 max-sm:gap-3">
        <div className={`col-span-12 grid grid-cols-[minmax(0,1fr)] gap-4 max-sm:gap-3 ${riwayat.length ? "@[980px]:col-span-8" : ""}`}>
          {ws.automations.length ? <AnimatePresence initial={false}>{ws.automations.map((job, i) => (
            <motion.div key={job.id} layout="position" exit={{ opacity: 0, transition: { duration: 0.18 } }}>
              <KartuTugas i={i} job={job} ws={ws} now={waktu} terakhir={riwayat.find((r) => r.jobId === job.id)} onRincian={() => setRincian(job.id)} onPanel={onPanel} onGo={onGo} toast={toast} />
            </motion.div>
          ))}</AnimatePresence> : <Kotak label="Pilih tugas pertama" className="p-5"><Judul icon={ListChecks}>Pilih tugas pertama</Judul><div className="mt-3"><DaftarPilihan onPilih={(j) => buka(undefined, j)} /></div></Kotak>}
        </div>
        {riwayat.length ? (
          <Kotak i={2} label="Yang sudah dikerjakan" className="col-span-12 p-5 @[980px]:col-span-4">
            <Judul icon={History}>Yang sudah dikerjakan</Judul>
            <ol className="mt-2 divide-y divide-[var(--cb-line)]">
              {riwayat.slice(0, 6).map((r) => <li key={r.id} className="py-3"><p className="flex flex-wrap justify-between gap-x-3"><b className="font-semibold">{judulTugas(ws.automations.find((j) => j.id === r.jobId))}</b><time className="cb-faint text-[12.5px]" dateTime={new Date(r.at).toISOString()}>{waktuTeks(r.at, waktu)}</time></p><p className="cb-muted mt-0.5 text-[13px]">{hasilRamah(r)}</p></li>)}
            </ol>
          </Kotak>
        ) : null}
      </div>

      <PanelKanan buka={!!rincian && !!dilihat} onClose={() => setRincian(null)} judulId="tugas-rincian">
        {dilihat ? <RincianTugas key={dilihat.id} id="tugas-rincian" job={dilihat} ws={ws} now={waktu} onUbah={() => { setRincian(null); buka(dilihat); }} onClose={() => setRincian(null)} toast={toast} /> : null}
      </PanelKanan>
      <PanelKanan buka={!!form} onClose={() => setForm(null)} judulId={ID}>
        {isi ? <FormTugas key={isi.kunci} job={isi.job} jenisAwal={isi.jenis} ws={ws} onClose={() => setForm(null)} onGo={onGo} toast={toast} /> : null}
      </PanelKanan>
    </div>
  );
}

function KartuTugas({ i, job, ws, now, terakhir, onRincian, onPanel, onGo, toast }: { i: number; job: AutomationJob; ws: Workspace; now: number; terakhir?: AutomationRun; onRincian: () => void; onPanel: (p: Panel) => void; onGo: (v: Tujuan) => void; toast: (t: string) => void }) {
  const judul = judulTugas(job);
  const next = job.active ? nextAutomationSlot(job, now) : null;
  const [hapus, setHapus] = useState(false);
  const draf = terakhir ? drafTerbuka(ws).find((d) => terakhir.draftIds.includes(d.id)) : undefined;
  return (
    <Kotak i={i} label={judul} className="p-5">
      <div className="flex items-start gap-4 max-sm:gap-3">
        <span className={`transition-[opacity,filter] ${job.active ? "" : "opacity-45 grayscale"}`}><Karakter agen={job.agent} ukuran={44} /></span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{judul}</h2>
          <p className="cb-muted mt-1 max-w-[52em] text-[14.5px] leading-relaxed"><Kalimat job={job} ws={ws} /></p>
          {job.email?.length ? <p className="cb-muted mt-1.5 flex items-center gap-1.5 text-[13px]"><Mail size={15} className="flex-none" aria-hidden="true" /><span className="min-w-0 truncate">{job.email[0]}{job.email.length > 1 ? ` dan ${job.email.length - 1} lainnya` : ""}</span></p> : null}
        </div>
        <button type="button" role="switch" aria-checked={job.active} aria-label={`Nyalakan ${judul}`} className="rk-saklar" onClick={() => void pintu.nyalakanOtomatis(job.id)}><i /></button>
        <button type="button" className="cb-muted -ml-2 -mr-2 grid h-11 w-11 flex-none place-items-center rounded-full hover:bg-[var(--cb-down-soft)] hover:text-[var(--cb-down)] max-sm:-ml-1" aria-label={`Hapus ${judul}`} title="Hapus" onClick={() => setHapus(true)}><Trash2 size={18} aria-hidden="true" /></button>
      </div>

      {terakhir ? (
        <motion.div key={terakhir.id} className="rk-dalam mt-4 flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
          <div className="min-w-[220px] flex-1" role="status">
            <p className="cb-faint text-[12.5px]">Hasil {waktuTeks(terakhir.at, now)}</p>
            <p className="mt-0.5 font-medium">{hasilRamah(terakhir)}{terakhir.draftIds.length && !draf ? " Sudah kamu putuskan." : ""}</p>
          </div>
          {draf ? <button type="button" className="cb-btn cb-btn-ink" onClick={() => onPanel({ type: "po", id: draf.id })}><ClipboardCheck size={16} aria-hidden="true" />Tinjau belanja</button>
            : terakhir.destination === "inbox" ? <button type="button" className="cb-btn" onClick={() => onGo("chat")}><MessageSquare size={16} aria-hidden="true" />Bahas di chat</button> : null}
        </motion.div>
      ) : null}

      <footer className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="cb-muted flex items-center gap-1.5 text-[13px]">{next !== null ? <><Clock size={15} aria-hidden="true" />Berikutnya {waktuTeks(next, now)}</> : <><Power size={15} aria-hidden="true" />Sedang mati</>}</p>
        <div className="flex gap-2 max-sm:w-full max-sm:*:flex-1">
          <button type="button" className="cb-btn" aria-label={`Rincian ${judul}`} onClick={onRincian}><PanelRight size={15} aria-hidden="true" />Rincian</button>
          <button type="button" className="cb-btn" aria-label={`Coba sekarang ${judul}`} onClick={() => void pintu.jalankanOtomatis(job.id).then((r) => toast(r.ok ? "Selesai dijalankan" : ramah(r.message)))}><Play size={15} aria-hidden="true" />Coba sekarang</button>
        </div>
      </footer>
      <Konfirmasi buka={hapus} judul="Hapus tugas ini?" aksi="Hapus" onBatal={() => setHapus(false)} onYa={async () => { const r = await pintu.hapusOtomatis(job.id); setHapus(false); toast(r.ok ? "Tugas dihapus" : ramah(r.message)); }}>
        <b className="font-semibold text-[var(--cb-text)]">{judul}</b> dan riwayatnya akan hilang. Belanja yang sudah disiapkan tetap ada.
      </Konfirmasi>
    </Kotak>
  );
}

function DaftarPilihan({ onPilih }: { onPilih: (j: Jenis) => void }) {
  return (
    <ul className="grid gap-2.5">
      {PILIHAN.map((p) => <li key={p.id}><button type="button" className="rk-pilihan" onClick={() => onPilih(p.id)}>{p.id === "LAPORAN" ? <span className="grid h-11 w-11 flex-none place-items-center rounded-full bg-[var(--cb-well)]" aria-hidden="true"><ChartColumn size={19} /></span> : <Karakter agen={p.id} ukuran={44} />}<span><b className="block text-[15.5px] font-semibold">{p.judul}</b><span className="cb-muted text-[13.5px]">{p.isi}</span></span></button></li>)}
      <li><button type="button" className="rk-pilihan" onClick={() => onPilih("TULIS")}><span className="grid h-11 w-11 flex-none place-items-center rounded-full bg-[var(--cb-pill)] text-[var(--cb-on-pill)]" aria-hidden="true"><PenLine size={19} /></span><span><b className="block text-[15.5px] font-semibold">Tulis sendiri</b><span className="cb-muted text-[13.5px]">Ketik apa saja yang mau kamu serahkan ke HQ.</span></span></button></li>
    </ul>
  );
}

function FormTugas({ job, jenisAwal, ws, onClose, onGo, toast }: { job?: AutomationJob; jenisAwal?: Jenis; ws: Workspace; onClose: () => void; onGo: (v: Tujuan) => void; toast: (t: string) => void }) {
  const awal = job ? parsePrompt(job.prompt, ws.offers) : null;
  const bawaan = (j?: Jenis): { judul: string; jam: string; hari: Hari } => (j === "TULIS" ? { judul: "Tulis sendiri", jam: "08:00", hari: "daily" } : PILIHAN.find((p) => p.id === j) ?? PILIHAN[0]);
  const hargaMenu = (id: string) => String(ws.plans.findLast((p) => p.offerId === id)?.priceIdr ?? ws.offers.find((o) => o.id === id)?.priceIdr ?? "");
  const menuAwal = awal?.offerId ?? ws.plans.at(-1)?.offerId ?? ws.offers[0]?.id ?? "";
  const [asal, setAsal] = useState<Jenis | null>(job ? (job.report ? "LAPORAN" : job.note ? "TULIS" : job.agent === "CREATIVE" ? "HQ" : job.agent) : jenisAwal ?? null);
  const [tulisan, setTulisan] = useState(job?.note ? job.prompt : "");
  const [koreksi, setKoreksi] = useState<Kerja | null>(null);
  const [hari, setHari] = useState<Hari | "pilih">(job?.days ? "pilih" : job?.cadence ?? bawaan(jenisAwal).hari);
  const [pilihHari, setPilihHari] = useState<number[]>(job?.days ?? []);
  const [jam, setJam] = useState(job?.time ?? bawaan(jenisAwal).jam);
  const [menu, setMenu] = useState(menuAwal);
  const [jumlah, setJumlah] = useState(String(awal?.targetQty ?? 50));
  const [harga, setHarga] = useState(awal?.priceIdr ? String(awal.priceIdr) : hargaMenu(menuAwal));
  const { sibuk, galat, setGalat, kirim } = useKirim("Tugas gagal disimpan.");
  const akun = useKedai()!.akun.OWNER;
  const [pakaiEmail, setPakaiEmail] = useState(!!job?.email?.length || jenisAwal === "LAPORAN");
  const [email, setEmail] = useState(job?.email ?? []);
  const [ketikEmail, setKetikEmail] = useState("");
  const [galatEmail, setGalatEmail] = useState("");

  if (!asal) return (
    <>
      <KepalaPanel id={ID} judul="Mau dibantu apa?" onClose={onClose} />
      <div className="cb-scroll flex-1 overflow-y-auto px-6 pb-6 pt-1 max-sm:px-5"><DaftarPilihan onPilih={(j) => { setAsal(j); setPakaiEmail(j === "LAPORAN"); setHari(bawaan(j).hari); setJam(bawaan(j).jam); }} /></div>
    </>
  );

  const tulis = asal === "TULIS";
  const kerja: Kerja = tulis ? koreksi ?? tafsirTugas(tulisan) : asal;
  const note = kerja === "CATATAN";
  const laporan = kerja === "LAPORAN";
  const jenis: AgentKey = note ? "HQ" : laporan ? "FINANCE" : job && !job.note && !tulis ? job.agent : kerja;
  const perluMenu = !laporan && (jenis === "OPS" || jenis === "FINANCE");
  const offer = ws.offers.find((o) => o.id === menu);
  const prompt = perluMenu ? `Periksa stok untuk ${jumlah || 0} ${offer?.name ?? ""} harga Rp${ribuan(harga) || 0}.` : note ? tulisan.trim() : laporan ? "Kirim laporan penjualan." : job && !job.note ? job.prompt : "Ringkas belanja yang masih menunggu keputusan.";
  const jadwal = hari === "pilih" ? { cadence: "daily" as const, days: pilihHari } : { cadence: hari, days: undefined };
  // Menu, jumlah, dan harga yang disebut dalam tulisan langsung mengisi kolomnya.
  const ketik = (t: string) => {
    setTulisan(t);
    const p = parsePrompt(t, ws.offers);
    if (p.offerId && p.offerId !== menu) { setMenu(p.offerId); setHarga(hargaMenu(p.offerId)); }
    if (p.targetQty) setJumlah(String(p.targetQty));
    if (p.priceIdr) setHarga(String(p.priceIdr));
  };
  const destination = job && !tulis ? job.destination : jenis === "OPS" ? "approval" : "inbox";
  const judul = job ? judulTugas(job) : bawaan(asal).judul;

  async function simpan(e: FormEvent) {
    e.preventDefault();
    if (tulis && tulisan.trim().length < 3) return setGalat("Tulis dulu tugasnya.");
    if (hari === "pilih" && !pilihHari.length) return setGalat("Pilih minimal satu hari.");
    if (!/^\d\d:\d\d$/.test(jam) || jam < "07:00" || jam > "23:00") return setGalat("Pilih jam antara 07.00 dan 23.00.");
    if (perluMenu && !offer) return setGalat("Pilih menunya dulu.");
    if (jenis === "OPS" && Number(jumlah) < 1) return setGalat("Isi jumlah porsi, minimal 1.");
    if (perluMenu && Number(harga) < 1) return setGalat("Isi harga jualnya.");
    const alamat = pakaiEmail ? emailRapi([...email, ...ketikEmail.split(/[\s,;]+/)]) : { ok: true as const, email: [] };
    if (!alamat.ok) return setGalatEmail(alamat.pesan);
    if (pakaiEmail && !alamat.email.length) return setGalatEmail("Isi minimal satu alamat email.");
    const input: AutomationInput = { name: tulis ? kapital(tulisan.trim()).slice(0, 60) : job?.name ?? `${judul}${offer && perluMenu ? ` ${offer.name}` : ""}`, ...jadwal, note: note || undefined, report: laporan || undefined, email: alamat.email.length ? alamat.email : undefined, time: jam, agent: jenis, destination, prompt };
    if (await kirim(() => pintu.simpanOtomatis(job?.id, input))) { toast("Tugas tersimpan"); onClose(); }
  }

  return (
    <form onSubmit={simpan} onChange={() => setGalat("")} noValidate className="flex min-h-0 flex-1 flex-col">
      <KepalaPanel id={ID} judul={job ? `Ubah ${judul.charAt(0).toLowerCase()}${judul.slice(1)}` : judul} onClose={onClose} />
      <div className="cb-scroll flex-1 space-y-7 overflow-y-auto px-6 pb-6 max-sm:px-5">
        {!job ? <button type="button" className="cb-btn cb-btn-sm" onClick={() => { setAsal(null); setKoreksi(null); setGalat(""); }}><ArrowLeft size={15} aria-hidden="true" />Ganti tugas</button> : null}
        {tulis ? (
          <div className="grid gap-4">
            <Isian label="Tugasnya apa?"><textarea className="cb-input h-auto! py-3! leading-relaxed" rows={3} maxLength={300} autoFocus={!job} placeholder="Cek stok untuk 30 Matcha Latte" value={tulisan} onChange={(e) => ketik(e.target.value)} /></Isian>
            {tulisan.trim() ? <fieldset><legend className="mb-2 text-[13px] font-medium">HQ akan mengerjakannya sebagai</legend><div className="flex flex-wrap gap-2">{KERJA.map((k) => <label key={k.id} className="rk-opsi"><input type="radio" name="kerja" checked={kerja === k.id} onChange={() => setKoreksi(k.id)} />{k.label}</label>)}</div></fieldset> : null}
          </div>
        ) : null}
        {perluMenu && !ws.offers.length ? (
          <div className="cb-well rounded-[20px] p-5"><p className="font-semibold">Belum ada menu</p><button type="button" className="cb-btn cb-btn-ink mt-3" onClick={() => { onClose(); onGo("data"); }}><Store size={16} aria-hidden="true" />Tambah menu</button></div>
        ) : (
          <>
            {!tulis || tulisan.trim() ? <p className="cb-well flex gap-3 rounded-[20px] p-4 text-[15px] leading-relaxed"><Karakter agen={jenis} ukuran={34} /><span aria-live="polite">{hari === "pilih" && !pilihHari.length ? "Pilih harinya dulu." : <Kalimat job={{ agent: jenis, ...jadwal, note, time: jam || "00:00", prompt, destination, report: laporan }} ws={ws} />}</span></p> : null}
            {perluMenu ? (
              <fieldset className="grid grid-cols-2 gap-3">
                <legend className="mb-3 font-semibold">Menu apa?</legend>
                <Isian lebar label="Menu"><select className="cb-input h-12!" value={menu} onChange={(e) => { setMenu(e.target.value); setHarga(hargaMenu(e.target.value)); }}>{ws.offers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Isian>
                {jenis === "OPS" ? <Isian label="Untuk berapa porsi"><input className="cb-input h-12!" inputMode="numeric" value={jumlah} maxLength={5} onChange={(e) => setJumlah(angka(e.target.value))} /></Isian> : null}
                <Isian label="Harga jual (Rp)"><input className="cb-input h-12!" inputMode="numeric" value={ribuan(harga)} maxLength={11} onChange={(e) => setHarga(angka(e.target.value))} /></Isian>
              </fieldset>
            ) : null}
            <fieldset><legend className="mb-3 font-semibold">Hari apa?</legend>
              <div className="flex flex-wrap gap-2">{HARI.map((h) => <label key={h.id} className="rk-opsi"><input type="radio" name="hari" checked={hari === h.id} onChange={() => setHari(h.id)} />{h.label}</label>)}<label className="rk-opsi"><input type="radio" name="hari" checked={hari === "pilih"} onChange={() => setHari("pilih")} />Pilih sendiri</label></div>
              {hari === "pilih" ? <div className="mt-3 grid grid-cols-7 gap-1.5" role="group" aria-label="Hari pilihan">{SEMINGGU.map(([n, l]) => <label key={n} className="rk-opsi justify-center px-0!"><input type="checkbox" checked={pilihHari.includes(n)} onChange={(e) => setPilihHari((d) => (e.target.checked ? [...d, n] : d.filter((x) => x !== n)))} />{l}</label>)}</div> : null}
            </fieldset>
            <fieldset><legend className="mb-3 font-semibold">Jam berapa?</legend>
              <div className="flex flex-wrap items-center gap-2">
                {JAM.map((j) => <label key={j.id} className="rk-opsi"><input type="radio" name="jam" checked={jam === j.id} onChange={() => setJam(j.id)} />{j.label} {jamTeks(j.id)}</label>)}
                <label className="flex items-center gap-2 text-[13px] font-medium">Jam lain<input type="time" className="cb-input h-11! w-[124px]!" min="07:00" max="23:00" value={jam} onChange={(e) => setJam(e.target.value)} /></label>
              </div>
            </fieldset>
            <fieldset><legend className="mb-3 font-semibold">Kirim ke mana?</legend>
              <p className="flex items-center gap-2.5"><Bell size={17} className="cb-muted flex-none" aria-hidden="true" />{destination === "approval" ? "Persetujuan" : "Chat HQ"}</p>
              <label className="rk-opsi mt-3 gap-2"><input type="checkbox" checked={pakaiEmail} onChange={(e) => { setPakaiEmail(e.target.checked); setGalatEmail(""); }} /><Mail size={16} aria-hidden="true" />Kirim juga ke email</label>
              {pakaiEmail ? <IsianEmail value={email} onChange={setEmail} ketik={ketikEmail} onKetik={setKetikEmail} saran={akun.email} galat={galatEmail} onGalat={setGalatEmail} /> : null}
            </fieldset>
          </>
        )}
      </div>
      <footer className="border-t border-[var(--cb-line)] p-6 max-sm:p-5">
        {galat ? <p role="alert" className="mb-3 font-semibold text-[var(--cb-down)]">{ramah(galat)}</p> : null}
          <div className="flex items-center gap-2">
            {perluMenu && !ws.offers.length ? null : <button type="submit" className="cb-btn cb-btn-ink ml-auto h-12! max-sm:flex-1" disabled={sibuk}>{job ? <Check size={16} aria-hidden="true" /> : <Power size={16} aria-hidden="true" />}{job ? "Simpan" : "Nyalakan"}</button>}
          </div>
      </footer>
    </form>
  );
}
