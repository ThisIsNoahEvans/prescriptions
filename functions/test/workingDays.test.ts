import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bankHolidays, reminderDay } from '../src/utils/workingDays.ts';
import { civilDay } from '../src/utils/civilDay.ts';

test('ten working days exclude Easter, substitute holidays, weekends and the last day', () => {
  assert.equal(reminderDay(civilDay(2026, 4, 10), 10), civilDay(2026, 3, 25));
  assert.equal(reminderDay(civilDay(2027, 1, 5), 10), civilDay(2026, 12, 17));
  assert.equal(reminderDay(civilDay(2025, 6, 29), 10), civilDay(2025, 6, 16));
  assert.equal(reminderDay(civilDay(2026, 4, 10), 5), civilDay(2026, 4, 5));
});

test('newly declared holidays are picked up and a failed feed uses bundled dates', async () => {
  const holidays = await bankHolidays(async () => Response.json({
    'england-and-wales': { events: [{ date: '2026-05-19' }] },
  }));
  assert.equal(reminderDay(civilDay(2026, 5, 20), 10, holidays), civilDay(2026, 5, 5));
  const fallback = await bankHolidays(async () => Response.error());
  assert.equal(reminderDay(civilDay(2026, 4, 10), 10, fallback), civilDay(2026, 3, 25));
});
