// Teks dan urutan untuk laporan. Isinya dari server.
import type { Laporan } from "./kedai";

const F_HARI = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", weekday: "long", day: "numeric", month: "short" });
const F_BULAN = new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", month: "long", year: "numeric" });
export const judulLaporan = (l: Pick<Laporan, "jenis" | "dari">) => (l.jenis === "harian" ? F_HARI : F_BULAN).format(Date.parse(l.dari));
