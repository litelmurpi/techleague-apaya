import { sql } from "drizzle-orm";

// Calendar days and clock times of an outlet. Dates are YYYY-MM-DD, times HH:MM.

const DAY = 86_400_000;

/** Calendar arithmetic, independent of any clock or timezone. */
export const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY;

/** "YYYY-MM-DDTHH:MM:SS" on the clock of the outlet (sv-SE formats as ISO). */
const localClock = (at: Date, timezone: string) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, dateStyle: "short", timeStyle: "medium" }).format(at).replace(" ", "T");
/** Local "YYYY-MM-DDTHH"; its first ten characters are the date. */
export const localHour = (at: Date, timezone: string) => localClock(at, timezone).slice(0, 13);
export const localDate = (at: Date, timezone: string) => localClock(at, timezone).slice(0, 10);
/** The instant a local calendar day starts, for queries. */
export const startOf = (date: string, timezone: string) => sql`(${date}::date::timestamp at time zone ${timezone})`;

/** The instant the outlet's clock shows this date and time. Exact where the offset is constant, as everywhere in Indonesia. */
export function instantOf(date: string, time: string, timezone: string): Date {
  const asUtc = Date.parse(`${date}T${time}:00Z`);
  const offset = Date.parse(`${localClock(new Date(asUtc), timezone)}Z`) - asUtc;
  return new Date(asUtc - offset);
}
