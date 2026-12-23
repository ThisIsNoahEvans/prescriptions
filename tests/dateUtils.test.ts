import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dateDiffInDays, formatDateYYYYMMDD, storedDateToLocal } from '../src/utils/dateUtils.ts';
import {
  civilDay,
  civilDayFromLocalDate,
  civilDayInTimeZone,
  civilDayToLocalDate,
  formatCivilDay,
  parseCivilDay,
} from '../src/utils/civilDay.ts';
import { inTimeZone, storedDate } from './support/supplyFixtures.ts';

test('civil days are signed Gregorian day numbers', () => {
  assert.equal(civilDay(1970, 1, 1), 0);
  assert.equal(civilDay(1969, 12, 31), -1);
  assert.equal(civilDay(2024, 3, 1) - civilDay(2024, 2, 28), 2); // leap year
  assert.equal(civilDay(2100, 3, 1) - civilDay(2100, 2, 28), 1); // not a leap year
  assert.equal(formatCivilDay(civilDay(2025, 12, 31) + 1), '2026-01-01');
  assert.equal(parseCivilDay('2025-02-29'), null);
  assert.equal(parseCivilDay('2024-02-29'), civilDay(2024, 2, 29));
});

test('dateDiffInDays is signed and counts calendar days across DST changes', () => {
  inTimeZone('Europe/London', () => {
    // 30 March 2025 has 23 hours; 26 October 2025 has 25.
    assert.equal(dateDiffInDays(new Date(2025, 2, 31), new Date(2025, 2, 30)), 1);
    assert.equal(dateDiffInDays(new Date(2025, 2, 31, 0, 30), new Date(2025, 2, 29, 23, 59)), 2);
    assert.equal(dateDiffInDays(new Date(2025, 9, 27), new Date(2025, 9, 26)), 1);
    assert.equal(dateDiffInDays(new Date(2025, 9, 26, 23, 30), new Date(2025, 9, 26, 0, 30)), 0);
    // A later start date gives a negative result, never an elapsed day.
    assert.equal(dateDiffInDays(new Date(2025, 2, 10), new Date(2025, 2, 15)), -5);
  });
});

test('stored dates keep their calendar date west of UTC', () => {
  inTimeZone('America/Los_Angeles', () => {
    const local = storedDateToLocal(storedDate('2025-03-10'));
    assert.deepEqual([local.getFullYear(), local.getMonth() + 1, local.getDate()], [2025, 3, 10]);
  });
  inTimeZone('Pacific/Kiritimati', () => {
    const local = storedDateToLocal(storedDate('2025-03-10'));
    assert.deepEqual([local.getFullYear(), local.getMonth() + 1, local.getDate()], [2025, 3, 10]);
  });
});

test('input defaults use the local date, not the UTC date', () => {
  inTimeZone('America/Los_Angeles', () => {
    // 20:00 on 10 March in Los Angeles is already 11 March in UTC.
    assert.equal(formatDateYYYYMMDD(new Date(2025, 2, 10, 20, 0)), '2025-03-10');
  });
  inTimeZone('Pacific/Auckland', () => {
    // 08:00 on 10 March in Auckland is still 9 March in UTC.
    assert.equal(formatDateYYYYMMDD(new Date(2025, 2, 10, 8, 0)), '2025-03-10');
  });
});

test('local midnight exists even where a DST change skips midnight', () => {
  // Brazil skipped 00:00-01:00 on 4 November 2018.
  inTimeZone('America/Sao_Paulo', () => {
    const day = civilDay(2018, 11, 4);
    assert.equal(civilDayFromLocalDate(civilDayToLocalDate(day)), day);
  });
});

test('civilDayInTimeZone gives the calendar date in that zone', () => {
  const instant = new Date('2025-03-11T03:00:00Z');
  assert.equal(formatCivilDay(civilDayInTimeZone(instant, 'UTC')), '2025-03-11');
  assert.equal(formatCivilDay(civilDayInTimeZone(instant, 'America/Los_Angeles')), '2025-03-10');
  assert.equal(formatCivilDay(civilDayInTimeZone(instant, 'Asia/Tokyo')), '2025-03-11');
});
