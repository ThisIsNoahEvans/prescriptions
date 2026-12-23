import { civilDayInTimeZone, civilDayFromStoredDate } from './civilDay';
import type { CivilDay } from './civilDay';

/**
 * The time zone that defines the reminder job's "today" (the account day).
 *
 * Accounts have no stored time zone, so the job uses the calendar date in
 * UTC at the moment it runs, which is 09:00 UTC (see index.ts). At that
 * moment the date is the same as the local date for every offset from
 * UTC-09:00 to UTC+14:00, which covers the UK and Europe this app serves.
 * West of UTC-09:00 (for example Hawaii), reminders arrive on the evening
 * before their local date.
 *
 * The web app intentionally uses the viewer's local date instead, so the
 * two can differ only for an account viewed from outside that range, or
 * when the job runs late into another UTC day.
 */
export const ACCOUNT_TIME_ZONE = 'UTC';

/** The account day for a job run at `now`. */
export function accountDay(now: Date = new Date()): CivilDay {
  return civilDayInTimeZone(now, ACCOUNT_TIME_ZONE);
}

/** The calendar date of a stored date-only Timestamp (its UTC date). */
export function storedDay(timestamp: { toDate(): Date }): CivilDay {
  return civilDayFromStoredDate(timestamp.toDate());
}

/**
 * Formats a date for display.
 */
export function formatDisplayDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
