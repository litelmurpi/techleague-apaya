// What a question about the shop's own figures names: the period and the menus or ingredients. Pure text rules,
// shared by Chat HQ, the quick question box and the demo, so all three read a question the same way.

const DAY_MS = 86_400_000;
const MAX_DAYS = 366;
const shift = (date: string, days: number) => new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
const wordsOf = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export type AskedPeriod = { from: string; to: string; label: string };
export const DEFAULT_PERIOD = "7 hari terakhir";
/** Only the stock of this moment is known, so a question about another time is told so. */
export const STOCK_IS_NOW = "Stok untuk waktu lain belum bisa ditampilkan. Ini stok sekarang.";
/** Above the stock in an answer that also has sales figures: their period is not the time of the stock. */
export const STOCK_LABEL = "Stok saat ini:";
export const UNKNOWN_PERIOD = "Periode itu belum bisa dihitung. Coba hari ini, kemarin, minggu lalu, bulan lalu, tahun lalu, atau 90 hari terakhir.";

const MONTHS = "januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember|jan|feb|mar|apr|jun|jul|agu|ags|sep|sept|okt|nov|des";
/** A number that names a time ("2 minggu", "tahun 2025", "5 Mei"), never an amount of something to sell. */
export const TIME_NUMBER = new RegExp(`\\b\\d+\\s*(?:hari|minggu|pekan|bulan|tahun)\\b|\\b(?:tahun|tanggal|tgl|jam|pukul|kuartal|semester)\\s+\\d+|\\b(?:\\d{1,2}\\s+)?(?:${MONTHS})\\b(?:\\s+\\d{4})?`, "g");
const OTHER_TIME = new RegExp(`\\b(?:hari|minggu|pekan|bulan|tahun|kuartal|triwulan|semester|tanggal|tgl|jam|pukul|senin|selasa|rabu|kamis|jumat|sabtu|weekend|lusa|besok|depan|lalu|kemarin|semalam|pagi|siang|sore|malam|sejak|${MONTHS})\\b|\\d`);

/** The Monday of the week of `date`. */
const monday = (date: string) => shift(date, -((new Date(Date.parse(date)).getUTCDay() + 6) % 7));
const lastDays = (today: string, days: number): AskedPeriod => ({ from: shift(today, 1 - days), to: today, label: `${days} hari terakhir` });

const PERIODS: [RegExp, (today: string, days: number) => AskedPeriod][] = [
  [/\bhari ini\b/, (t) => ({ from: t, to: t, label: "Hari ini" })],
  [/\b(?:minggu|pekan) ini\b/, (t) => ({ from: monday(t), to: t, label: "Minggu ini" })],
  [/\b(?:minggu|pekan) (?:lalu|kemarin)\b/, (t) => ({ from: shift(monday(t), -7), to: shift(monday(t), -1), label: "Minggu lalu" })],
  [/\bbulan ini\b/, (t) => ({ from: `${t.slice(0, 7)}-01`, to: t, label: "Bulan ini" })],
  [/\bbulan (?:lalu|kemarin)\b/, (t) => { const to = shift(`${t.slice(0, 7)}-01`, -1); return { from: `${to.slice(0, 7)}-01`, to, label: "Bulan lalu" }; }],
  [/\btahun ini\b/, (t) => ({ from: `${t.slice(0, 4)}-01-01`, to: t, label: "Tahun ini" })],
  [/\btahun (?:lalu|kemarin)\b/, (t) => { const y = Number(t.slice(0, 4)) - 1; return { from: `${y}-01-01`, to: `${y}-12-31`, label: "Tahun lalu" }; }],
  [/\bkemarin\b/, (t) => ({ from: shift(t, -1), to: shift(t, -1), label: "Kemarin" })],
  [/\b(?:seminggu|sepekan)(?: (?:terakhir|ini))?\b/, (t) => lastDays(t, 7)],
  [/\bsebulan(?: (?:terakhir|ini))?\b/, (t) => lastDays(t, 30)],
  [/\b(\d+) hari(?: (?:terakhir|belakangan)(?: ini)?)?\b/, lastDays],
];

/** The period a text names, the last 7 days when it names none, or null when it names one that cannot be answered. */
function readPeriod(text: string, today: string): { period: AskedPeriod | null; timed: boolean; rest: string } {
  for (const [pattern, make] of PERIODS) {
    const found = pattern.exec(text);
    if (!found) continue;
    const rest = text.replace(found[0], " "), days = Number(found[1] ?? 1);
    // A second period ("hari ini dan kemarin", "3 hari lalu") would be answered by half, so it is not answered at all.
    const period = OTHER_TIME.test(rest) || days < 1 || days > MAX_DAYS ? null : make(today, days);
    return { period, timed: period?.from !== today, rest };
  }
  const timed = OTHER_TIME.test(text);
  return { period: timed ? null : lastDays(today, 7), timed, rest: text };
}

/** Names written in full, the longest first, so "Es Americano" is not also "Americano". */
function takeNames<T extends { name: string }>(text: string, list: T[]): { found: T[]; rest: string } {
  let rest = ` ${text} `;
  const found: T[] = [];
  for (const name of [...new Set(list.map((x) => wordsOf(x.name)))].filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (!rest.includes(` ${name} `)) continue;
    found.push(...list.filter((x) => wordsOf(x.name) === name));
    rest = rest.replaceAll(` ${name} `, " ");
  }
  return { found, rest: rest.trim() };
}

// Words that are part of many names or of the question itself, so they name nothing on their own.
const COMMON_IN_MENU = new Set(["es", "kopi", "paket", "regular", "large"]);
const NO_NAME = new Set(["dan", "dengan", "untuk", "menu", "bahan", "stok", "stock", "penjualan", "omzet", "laba"]);

/** Names written in part: "biji kopi" is Biji Kopi House Blend, "susu" is every kind of milk. */
function likeNames<T extends { name: string }>(text: string, list: T[], common: Set<string>): T[] {
  const asked = new Set(text.split(" ").filter((w) => w && !NO_NAME.has(w)));
  const scored = list.map((x) => {
    const hits = [...new Set(wordsOf(x.name).split(" "))].filter((w) => asked.has(w));
    return { x, score: hits.some((w) => !common.has(w)) ? hits.length : 0 };
  });
  const top = Math.max(0, ...scored.map((s) => s.score));
  return top ? scored.filter((s) => s.score === top).map((s) => s.x) : [];
}

/** The parts of a question that joins several: "stok susu, oat sama biji kopi". */
export const partsOf = (text: string) => text.split(/,(?!\d)|&|\b(?:dan|sama)\b/);
/** "Penjualan kopi susu" in "penjualan kopi susu dan stok biji kopi" names a menu, not an ingredient. */
export const isSalesPart = (part: string) => SALES_WORD.test(part) && !/\bsto(?:k|ck)\b/.test(part);
const SALES_WORD = /\b(?:omzet|omset|laba|untung|penjualan|pendapatan|terjual|laku|laris)(?:nya)?\b/;

/** Every ingredient of a question that joins several, each read on its own: in "susu dan biji kopi" the longer name must not win. */
function readItems<M extends { name: string }, T extends { name: string }>(text: string, menu: M[], items: T[]): T[] {
  const named = new Set<T>();
  for (const part of partsOf(text)) {
    if (isSalesPart(part)) continue;
    // A full ingredient name counts even when a menu has the same one; a partial name is not read out of a menu's name.
    const full = takeNames(wordsOf(part), items).found;
    for (const item of full.length ? full : likeNames(takeNames(wordsOf(part), menu).rest, items, new Set())) named.add(item);
  }
  return [...named];
}

/** `timed` is true when the text names a time other than today, which the stock cannot answer. */
export function readDataQuestion<M extends { name: string }, I extends { name: string }>(message: string, today: string, menu: M[], items: I[]): { period: AskedPeriod | null; timed: boolean; menu: M[]; items: I[] } {
  const text = wordsOf(message.toLowerCase().replace(/\bselamat (?:pagi|siang|sore|malam)\b/g, " ").replace(/,(?!\d)|&/g, " dan "));
  const offers = takeNames(text, menu);
  const { period, timed, rest } = readPeriod(offers.rest, today);
  return {
    period,
    timed,
    menu: offers.found.length ? offers.found : likeNames(rest, menu, COMMON_IN_MENU),
    items: readItems(text, menu, items),
  };
}
