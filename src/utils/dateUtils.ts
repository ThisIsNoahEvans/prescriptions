import { civilDayFromLocalDate, civilDayFromStoredDate, civilDayToLocalDate, formatCivilDay } from './civilDay';

/**
 * Normalizes a date to local midnight (start of the day).
 */
export function normalizeDate(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * Signed number of calendar days from `date2` to `date1` in local time
 * (positive when `date1` is later). Counts calendar dates, not elapsed
 * milliseconds, so a 23- or 25-hour daylight-saving day still counts as one.
 */
export function dateDiffInDays(date1: Date, date2: Date): number {
  return civilDayFromLocalDate(date1) - civilDayFromLocalDate(date2);
}

/**
 * Adds a number of days to a given date.
 */
export function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

/**
 * Converts a stored date-only Timestamp value (saved at 00:00 UTC) to local
 * midnight on the same calendar date, for display and calendar grouping.
 * Local getters on the raw value give the day before west of UTC.
 */
export function storedDateToLocal(date: Date): Date {
  return civilDayToLocalDate(civilDayFromStoredDate(date));
}

/**
 * Formats a date's local calendar date as YYYY-MM-DD for input fields.
 * (toISOString would give the UTC date, which is tomorrow or yesterday
 * for part of the day away from UTC.)
 */
export function formatDateYYYYMMDD(date: Date): string {
  return formatCivilDay(civilDayFromLocalDate(date));
}

/**
 * Formats a date for display (e.g., "Nov 6, 2025").
 */
export function formatDisplayDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}
