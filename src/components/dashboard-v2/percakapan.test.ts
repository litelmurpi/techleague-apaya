import { expect, it } from "vitest";
import { presetKedaiKopiSenja, runHq, type ChatMessage, type Workspace } from "./mesin/workspace-model";
import { ramah } from "./bahasa";
import { pakaiDataOri } from "./data-ori";
import { cariPercakapan, daftarPercakapan, gantiNama, hapusPercakapan, sematkan } from "./percakapan";

const jam = (h: number) => Date.parse(`2026-12-28T${String(h).padStart(2, "0")}:00:00+07:00`);
const m = (id: string, role: "user" | "agent", text: string, at: number, percakapan?: string, lain: Partial<ChatMessage> = {}): ChatMessage => ({ id, role, text, at, route: "FINANCE", percakapan, ...lain });
const ws = { ...presetKedaiKopiSenja(jam(1)), chat: [
  m("1", "user", "Berapa modal Paket Wisuda?", jam(8), "a"), m("2", "agent", "Rp12.500", jam(8), "a"), m("3", "agent", "Cek untung", jam(9)), m("4", "user", "Untung Matcha?", jam(10), "b"), m("5", "agent", "Belum bisa", jam(10), "b"), m("6", "user", "Kalau Rp25.000?", jam(11), "a"),
  m("7", "agent", "Cek stok", jam(9), undefined, { route: "OPS" }), m("8", "user", "Tugasku?", jam(9), "s", { route: "OPS", staf: true }),
] } satisfies Workspace;
const id = (w: Workspace) => daftarPercakapan(w, "FINANCE", true).map((p) => p.id);

it("memisahkan percakapan per agen dan per akun, dan bisa dicari dari isinya", () => {
  const d = daftarPercakapan(ws, "FINANCE", true);
  expect(d.map((p) => [p.id, p.judul, p.pesan.length])).toEqual([["a", "Berapa modal Paket Wisuda?", 3], ["b", "Untung Matcha?", 2], ["otomatis-2026-12-28", "Kabar otomatis", 1]]);
  expect(daftarPercakapan(ws, "OPS", true).map((p) => p.id)).toEqual(["otomatis-2026-12-28"]);
  expect(daftarPercakapan(ws, "OPS", false).map((p) => p.id)).toEqual(["s"]);
  expect(cariPercakapan(d, " 12.500 ").map((p) => p.id)).toEqual(["a"]);
  expect(cariPercakapan(d, "zzz")).toEqual([]);
});

it("sematan, nama, dan hapus hanya mengenai percakapan itu di agen itu", () => {
  let w = sematkan(ws, "FINANCE", true, "otomatis-2026-12-28", true);
  expect(daftarPercakapan(w, "FINANCE", true).filter((p) => p.sematan).map((p) => p.id)).toEqual(["otomatis-2026-12-28"]);
  expect(daftarPercakapan(w, "OPS", true)[0].sematan).toBe(false);
  w = gantiNama(w, "FINANCE", true, "a", "  Modal wisuda ");
  expect(daftarPercakapan(w, "FINANCE", true)[0].judul).toBe("Modal wisuda");
  expect(daftarPercakapan(gantiNama(w, "FINANCE", true, "a", " "), "FINANCE", true)[0].judul).toBe("Berapa modal Paket Wisuda?");
  w = hapusPercakapan(w, "FINANCE", true, "otomatis-2026-12-28");
  expect(id(w)).toEqual(["a", "b"]);
  expect(w.chatPrefs?.sematan).toEqual([]);
  expect(daftarPercakapan(w, "OPS", true)).toHaveLength(1);
});

it("Keuangan menjawab pertanyaan modal dan untung dengan bahasa sehari-hari", () => {
  const w = pakaiDataOri(presetKedaiKopiSenja(jam(1)), jam(1));
  const tanya = (t: string) => runHq(w, t, "FINANCE", { role: "OWNER", now: jam(12) }).chat.at(-1)!;
  for (const t of ["Berapa modal Paket Wisuda?", "Berapa untung Es Americano di harga Rp15.000?", "Kopi Susu Senja untungnya berapa?"]) {
    const j = tanya(t);
    expect(j.status, t).toBe("COMPLETED");
    expect(j.cards?.[0]?.type, t).toBe("margin");
    expect(ramah(j.text)).not.toMatch(/Finance|Creative|Ops|margin/i);
  }
});
