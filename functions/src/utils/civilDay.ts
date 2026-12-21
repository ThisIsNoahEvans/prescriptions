/**
 * Calendar-date arithmetic for date-only fields (start dates, deliveries).
 *
 * SHARED MODULE: src/utils/civilDay.ts and functions/src/utils/civilDay.ts
 * must stay byte-identical. tests/sharedModules.test.ts checks this.
 *
 * A CivilDay is a signed whole number of days since 1970-01-01 on the
 * proleptic Gregorian calendar. It has no time of day and no time zone, so
 * adding, subtracting and comparing days is plain integer arithmetic and
 * never drifts across daylight-saving changes.
 *
 * Storage convention (web form and iOS): a date-only field is saved as a
 * Firestore Timestamp at 00:00 UTC on that date, so its calendar date is its
 * UTC date. Read stored dates with civilDayFromStoredDate, never with local
 * getters: west of UTC, local getters return the day before.
 */
export type CivilDay = number;

const MS_PER_DAY = 86_400_000;

/** The CivilDay for a Gregorian year, month (1-12) and day of month. */
export function civilDay(year: number, month: number, day: number): CivilDay {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return Math.floor(date.getTime() / MS_PER_DAY);
}

/** The calendar date of a stored date-only Timestamp (its UTC date). */
export function civilDayFromStoredDate(date: Date): CivilDay {
  return Math.floor(date.getTime() / MS_PER_DAY);
}

/** The calendar date this instant falls on in the runtime's local time zone. */
export function civilDayFromLocalDate(date: Date): CivilDay {
  return civilDay(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/** The calendar date this instant falls on in an IANA time zone. */
export function civilDayInTimeZone(date: Date, timeZone: string): CivilDay {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(date);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return civilDay(part('year'), part('month'), part('day'));
}

/** Midnight UTC on this date: the stored form of a date-only field. */
export function civilDayToUtcDate(day: CivilDay): Date {
  return new Date(day * MS_PER_DAY);
}

/** Local midnight on this date, for UI code that reads local getters. */
export function civilDayToLocalDate(day: CivilDay): Date {
  const utc = civilDayToUtcDate(day);
  const local = new Date(0);
  local.setFullYear(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
  local.setHours(0, 0, 0, 0);
  return local;
}

/** Parses YYYY-MM-DD. Returns null for anything that is not a real date. */
export function parseCivilDay(text: string): CivilDay | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const result = civilDay(year, month, day);
  return formatCivilDay(result) === text ? result : null;
}

/** Formats as YYYY-MM-DD. */
export function formatCivilDay(day: CivilDay): string {
  return civilDayToUtcDate(day).toISOString().slice(0, 10);
}
