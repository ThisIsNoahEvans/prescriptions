import { civilDayFromStoredDate, type CivilDay } from './civilDay';

// GOV.UK England and Wales snapshot for runs when the feed is unavailable.
const offlineDates = `
2025-01-01 2025-04-18 2025-04-21 2025-05-05 2025-05-26 2025-08-25 2025-12-25 2025-12-26
2026-01-01 2026-04-03 2026-04-06 2026-05-04 2026-05-25 2026-08-31 2026-12-25 2026-12-28
2027-01-01 2027-03-26 2027-03-29 2027-05-03 2027-05-31 2027-08-30 2027-12-27 2027-12-28
2028-01-03 2028-04-14 2028-04-17 2028-05-01 2028-05-29 2028-08-28 2028-12-25 2028-12-26
2029-01-01 2029-03-30 2029-04-02 2029-05-07 2029-05-28 2029-08-27 2029-12-25 2029-12-26
`.trim().split(/\s+/);

function asDays(dates: string[]) {
  return new Set(dates.map(date => civilDayFromStoredDate(new Date(date))));
}

const offline = asDays(offlineDates);

export async function bankHolidays(request = fetch): Promise<ReadonlySet<CivilDay>> {
  try {
    const response = await request('https://www.gov.uk/bank-holidays.json', {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error();
    const events = (await response.json())['england-and-wales'].events;
    const dates = events.map(({ date }: { date: string }) => {
      if (new Date(date).toISOString().slice(0, 10) !== date) throw new Error();
      return date;
    });
    if (!dates.length) throw new Error();
    return asDays(dates);
  } catch {
    console.warn('Using bundled bank holidays because GOV.UK dates were unavailable');
    return offline;
  }
}

export function reminderDay(lastDay: CivilDay, threshold: number, holidays: ReadonlySet<CivilDay> = offline): CivilDay {
  if (threshold !== 10) return lastDay - threshold;
  let day = lastDay;
  let remaining = threshold;
  while (remaining > 0) {
    day--;
    // The Unix epoch was a Thursday. Monday is zero.
    const weekday = ((day + 3) % 7 + 7) % 7;
    if (weekday < 5 && !holidays.has(day)) remaining--;
  }
  return day;
}
