// Mengelompokkan pesan satu agen menjadi percakapan untuk Riwayat. Percakapan AI punya id dari server; jawaban aturan
// tersimpan dalam satu utas per agen, jadi dikelompokkan per hari.
import type { ChatMessage, Route, Workspace } from "./kedai";
import { tgl } from "./penjualan";

export type Percakapan = { id: string; judul: string; at: number; pesan: ChatMessage[] };
export const idPercakapan = (m: Pick<ChatMessage, "ai" | "at">) => m.ai?.conversationId ?? `hari-${tgl(m.at)}`;

/** Yang terakhir dipakai di urutan pertama. Judulnya pertanyaan pertama di percakapan itu. */
export function daftarPercakapan(ws: Pick<Workspace, "chat">, rute: Route): Percakapan[] {
  const kelompok = new Map<string, ChatMessage[]>();
  for (const m of ws.chat) if (m.route === rute) kelompok.set(idPercakapan(m), [...(kelompok.get(idPercakapan(m)) ?? []), m]);
  return [...kelompok].map(([id, pesan]) => ({ id, pesan, at: pesan.at(-1)!.at, judul: pesan.find((m) => m.role === "user")?.text ?? "Percakapan" })).sort((a, b) => b.at - a.at);
}

export function cariPercakapan(daftar: Percakapan[], kata: string): Percakapan[] {
  const k = kata.trim().toLowerCase();
  return k ? daftar.filter((p) => p.judul.toLowerCase().includes(k) || p.pesan.some((m) => m.text.toLowerCase().includes(k))) : daftar;
}
