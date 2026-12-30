import { civilDay, civilDayToUtcDate, formatCivilDay, parseCivilDay } from './civilDay';

// Clamp to the last day of the target month (e.g. 31 January -> 28/29 February).
export function renewalAfterMonths(start: string, months: number): string {
  const day = parseCivilDay(start);
  if (day === null || start.startsWith('0000') || !Number.isInteger(months) || months < 1) return '';
  const date = civilDayToUtcDate(day);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1 + months;
  if (month > (10000 - year) * 12) return '';
  const last = civilDay(year, month + 1, 0);
  return formatCivilDay(Math.min(last, civilDay(year, month, date.getUTCDate())));
}
