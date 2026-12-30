import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** One case from tests/fixtures/supplyCases.json, shared by web and job tests. */
export interface SupplyCase {
  name: string;
  timeZone?: string;
  localTime?: string;
  today: string;
  record: {
    start: string;
    startSupply: number;
    dailyDose: number;
    deliveries: Array<[string, number]>;
    pauseLog?: string[];
    corrections?: Array<[number, string, number]>;
    doseChanges?: Array<[string, number]>;
    reorderBufferDays?: number;
  };
  expect: {
    remaining: number;
    daysLeft: number;
    lastDay: string;
    reorderDay: string;
    currentDailyDose?: number;
    hasCoverage: boolean;
    startsLater: boolean;
    gap: boolean;
  };
}

export function loadSupplyCases(): SupplyCase[] {
  const file = join(process.cwd(), 'tests', 'fixtures', 'supplyCases.json');
  return (JSON.parse(readFileSync(file, 'utf8')) as { cases: SupplyCase[] }).cases;
}

/** Stored form of a date-only field: 00:00 UTC on that date. */
export function storedDate(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

/** Runs `body` with the process in `timeZone`, then restores the zone. */
export function inTimeZone<T>(timeZone: string, body: () => T): T {
  const previous = process.env.TZ;
  process.env.TZ = timeZone;
  try {
    return body();
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}
