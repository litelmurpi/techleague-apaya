// Mengelompokkan pesan satu agen menjadi percakapan untuk Riwayat, lengkap dengan sematan, nama sendiri, dan hapus.
// Pesan tanpa tanda (kabar otomatis) dikumpulkan per hari.
import type { AgentKey, ChatMessage, Workspace } from "./mesin/workspace-model";
import { tgl } from "./penjualan";

export type Percakapan = { id: string; judul: string; at: number; sematan: boolean; pesan: ChatMessage[] };
/** Sematan dan nama percakapan, dengan kunci "agen:id" karena kabar otomatis punya id yang sama di setiap agen. */
export type AturanChat = { sematan: string[]; nama: Record<string, string> };

const kunci = (agen: AgentKey, isOwner: boolean, id: string) => `${isOwner ? agen : "STAF"}:${id}`;
const idPesan = (m: Pick<ChatMessage, "percakapan" | "at">) => m.percakapan ?? `otomatis-${tgl(m.at)}`;
/** Percakapan Staf tidak bercampur dengan milik Pemilik, yang bisa berisi angka uang. */
const milik = (m: ChatMessage, agen: AgentKey, isOwner: boolean) => m.route === agen && !m.staf === isOwner;

/** Yang terakhir dipakai di urutan pertama. Judulnya nama pilihan pengguna, atau pertanyaan pertama di percakapan itu. */
export function daftarPercakapan(ws: Pick<Workspace, "chat" | "chatPrefs">, agen: AgentKey, isOwner: boolean): Percakapan[] {
  const kelompok = new Map<string, ChatMessage[]>();
  for (const m of ws.chat) if (milik(m, agen, isOwner)) kelompok.set(idPesan(m), [...(kelompok.get(idPesan(m)) ?? []), m]);
  return [...kelompok].map(([id, isi]) => {
    const k = kunci(agen, isOwner, id);
    return { id, pesan: isi, at: isi.at(-1)!.at, sematan: !!ws.chatPrefs?.sematan.includes(k), judul: ws.chatPrefs?.nama[k] ?? isi.find((m) => m.role === "user")?.text ?? "Kabar otomatis" };
  }).sort((a, b) => b.at - a.at);
}

export function cariPercakapan(daftar: Percakapan[], kata: string): Percakapan[] {
  const k = kata.trim().toLowerCase();
  return k ? daftar.filter((p) => p.judul.toLowerCase().includes(k) || p.pesan.some((m) => m.text.toLowerCase().includes(k))) : daftar;
}

const aturan = (ws: Workspace): AturanChat => ws.chatPrefs ?? { sematan: [], nama: {} };
export function sematkan(ws: Workspace, agen: AgentKey, isOwner: boolean, id: string, ya: boolean): Workspace {
  const a = aturan(ws), k = kunci(agen, isOwner, id), lain = a.sematan.filter((x) => x !== k);
  return { ...ws, chatPrefs: { ...a, sematan: ya ? [...lain, k] : lain } };
}
/** Nama kosong mengembalikan judul aslinya. */
export function gantiNama(ws: Workspace, agen: AgentKey, isOwner: boolean, id: string, judul: string): Workspace {
  const a = aturan(ws), nama = { ...a.nama }, k = kunci(agen, isOwner, id), isi = judul.trim().slice(0, 120);
  if (isi) nama[k] = isi; else delete nama[k];
  return { ...ws, chatPrefs: { ...a, nama } };
}
/** Menghapus pesannya saja; belanja, promo, dan stok yang lahir dari percakapan itu tetap ada. */
export function hapusPercakapan(ws: Workspace, agen: AgentKey, isOwner: boolean, id: string): Workspace {
  const bersih = gantiNama(sematkan(ws, agen, isOwner, id, false), agen, isOwner, id, "");
  return { ...bersih, chat: ws.chat.filter((m) => !(milik(m, agen, isOwner) && idPesan(m) === id)) };
}
