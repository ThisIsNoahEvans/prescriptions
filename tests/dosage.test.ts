import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import type { Prescription } from '../src/types';
import { civilDay, civilDayFromStoredDate, formatCivilDay } from '../src/utils/civilDay';
import {
  MAX_DOSE_CHANGES,
  buildDoseSchedulePhases,
  doseChangesToDrafts,
  formatDailyDose,
  formatDoseLabel,
  formatPhaseDateRange,
  getNextDoseChange,
  isValidDailyDose,
  suggestNextDoseChangeDate,
  validateAndBuildDoseChanges,
} from '../src/utils/dosage';

const ts = (iso: string) => Timestamp.fromDate(new Date(`${iso}T00:00:00.000Z`));

test('formatDailyDose and formatDoseLabel handle whole and decimal doses cleanly', () => {
  assert.equal(formatDailyDose(1), '1');
  assert.equal(formatDailyDose(2), '2');
  assert.equal(formatDailyDose(0.5), '0.5');
  assert.equal(formatDailyDose(0.25), '0.25');
  assert.equal(formatDailyDose(0.1 + 0.2), '0.3');

  assert.equal(formatDoseLabel(1), '1 tablet/day');
  assert.equal(formatDoseLabel(2), '2 tablets/day');
  assert.equal(formatDoseLabel(0.5), '0.5 tablets/day');
});

test('isValidDailyDose validates bounds and precision', () => {
  assert.equal(isValidDailyDose(1), true);
  assert.equal(isValidDailyDose(0.25), true);
  assert.equal(isValidDailyDose(0.000001), true);
  assert.equal(isValidDailyDose(0), false);
  assert.equal(isValidDailyDose(-1), false);
  assert.equal(isValidDailyDose(Number.NaN), false);
  assert.equal(isValidDailyDose(Number.POSITIVE_INFINITY), false);
  assert.equal(isValidDailyDose(1e-9), false);
  assert.equal(isValidDailyDose(1_000_001), false);
});

test('suggestNextDoseChangeDate adds 7 days to the latest valid date', () => {
  assert.equal(suggestNextDoseChangeDate('2026-03-01', []), '2026-03-08');
  assert.equal(
    suggestNextDoseChangeDate('2026-03-01', [
      { id: '1', effectiveDate: '2026-03-08', dailyDose: '1' },
    ]),
    '2026-03-15'
  );
  assert.equal(
    suggestNextDoseChangeDate('2026-03-01', [
      { id: '1', effectiveDate: '2026-03-20', dailyDose: '1' },
      { id: '2', effectiveDate: '2026-03-10', dailyDose: '1.5' },
    ]),
    '2026-03-27'
  );
});

test('validateAndBuildDoseChanges sorts valid entries and rejects invalid schedules', () => {
  const valid = validateAndBuildDoseChanges(
    [
      { id: 'b', effectiveDate: '2026-03-15', dailyDose: '0.5' },
      { id: 'a', effectiveDate: '2026-03-08', dailyDose: '1' },
    ],
    '2026-03-01'
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.deepEqual(
      valid.doseChanges.map((entry) => [
        formatCivilDay(civilDayFromStoredDate(entry.effectiveDate.toDate())),
        entry.dailyDose,
      ]),
      [
        ['2026-03-08', 1],
        ['2026-03-15', 0.5],
      ]
    );
  }

  const onStart = validateAndBuildDoseChanges(
    [{ id: 'a', effectiveDate: '2026-03-01', dailyDose: '1' }],
    '2026-03-01'
  );
  assert.equal(onStart.ok, false);

  const duplicate = validateAndBuildDoseChanges(
    [
      { id: 'a', effectiveDate: '2026-03-08', dailyDose: '1' },
      { id: 'b', effectiveDate: '2026-03-08', dailyDose: '2' },
    ],
    '2026-03-01'
  );
  assert.equal(duplicate.ok, false);

  const badDose = validateAndBuildDoseChanges(
    [{ id: 'a', effectiveDate: '2026-03-08', dailyDose: '0' }],
    '2026-03-01'
  );
  assert.equal(badDose.ok, false);

  const badDate = validateAndBuildDoseChanges(
    [{ id: 'a', effectiveDate: '2026-02-30', dailyDose: '1' }],
    '2026-03-01'
  );
  assert.equal(badDate.ok, false);

  const tooMany = validateAndBuildDoseChanges(
    Array.from({ length: MAX_DOSE_CHANGES + 1 }, (_, i) => ({
      id: `d-${i}`,
      effectiveDate: `2026-03-${String(i + 2).padStart(2, '0')}`,
      dailyDose: '1',
    })),
    '2026-03-01'
  );
  assert.equal(tooMany.ok, false);
});

test('buildDoseSchedulePhases and getNextDoseChange reflect chronological phases', () => {
  const startDay = civilDay(2026, 3, 1);
  const phases = buildDoseSchedulePhases(startDay, 2, [
    { day: civilDay(2026, 3, 8), dailyDose: 1 },
    { day: civilDay(2026, 3, 22), dailyDose: 0.5 },
  ]);
  assert.equal(phases.length, 3);
  assert.equal(phases[0].durationDays, 7);
  assert.equal(phases[0].dailyDose, 2);
  assert.equal(phases[1].durationDays, 14);
  assert.equal(phases[1].dailyDose, 1);
  assert.equal(phases[2].durationDays, null);
  assert.equal(phases[2].dailyDose, 0.5);
  assert.match(formatPhaseDateRange(phases[0]), /7 days/);
  assert.match(formatPhaseDateRange(phases[2]), /^From /);

  const rx: Prescription = {
    id: 'rx-1',
    name: 'Example',
    packSize: 28,
    dailyDose: 2,
    doseChanges: [
      { effectiveDate: ts('2026-03-08'), dailyDose: 1 },
      { effectiveDate: ts('2026-03-22'), dailyDose: 0.5 },
    ],
    startDate: ts('2026-03-01'),
    startSupply: 30,
    supplyLog: [],
    createdAt: ts('2026-03-01'),
  };

  assert.deepEqual(getNextDoseChange(rx, civilDay(2026, 3, 3)), {
    effectiveDay: civilDay(2026, 3, 8),
    dailyDose: 1,
  });
  assert.deepEqual(getNextDoseChange(rx, civilDay(2026, 3, 8)), {
    effectiveDay: civilDay(2026, 3, 22),
    dailyDose: 0.5,
  });
  assert.equal(getNextDoseChange(rx, civilDay(2026, 3, 22)), null);

  const drafts = doseChangesToDrafts(rx.doseChanges);
  assert.deepEqual(
    drafts.map((d) => [d.effectiveDate, d.dailyDose]),
    [
      ['2026-03-08', '1'],
      ['2026-03-22', '0.5'],
    ]
  );
});
