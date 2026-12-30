import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import type { DoseLog, Prescription } from '../src/types';
import {
  BROWSER_NOTIFICATION_WINDOW_MINUTES,
  MAX_REMINDER_TIMES,
  buildDoseLogDocument,
  doseLogId,
  formatReminderTime,
  getNotificationsToTrigger,
  getScheduledDosesForDate,
  isValidReminderTime,
  normalizeMedicationReminder,
  normalizeReminderTimes,
  pruneNotifiedKeys,
  sortDoseLogsDesc,
  summarizeDoseHistory,
} from '../src/utils/medicationReminders';

const utcDay = (iso: string) => Timestamp.fromDate(new Date(`${iso}T00:00:00Z`));
const createdAt = Timestamp.fromDate(new Date('2026-01-01T09:00:00Z'));

function makePrescription(overrides: Partial<Prescription> = {}): Prescription {
  return {
    id: 'rx-1',
    name: 'Atorvastatin',
    packSize: 28,
    dailyDose: 1,
    startDate: utcDay('2026-05-01'),
    startSupply: 28,
    supplyLog: [],
    createdAt,
    ...overrides,
  };
}

function makeDoseLog(overrides: Partial<DoseLog> = {}): DoseLog {
  const prescriptionId = overrides.prescriptionId ?? 'rx-1';
  const date = overrides.date ?? '2026-05-10';
  const scheduledTime = overrides.scheduledTime ?? '19:00';
  return {
    id: overrides.id ?? doseLogId(prescriptionId, date, scheduledTime),
    prescriptionId,
    prescriptionName: overrides.prescriptionName ?? 'Atorvastatin',
    date,
    scheduledTime,
    status: overrides.status ?? 'taken',
    loggedAt: overrides.loggedAt ?? Timestamp.fromDate(new Date('2026-05-10T19:02:00Z')),
  };
}

describe('reminder time validation and formatting', () => {
  test('validates strict 24-hour HH:MM strings', () => {
    assert.equal(isValidReminderTime('00:00'), true);
    assert.equal(isValidReminderTime('08:30'), true);
    assert.equal(isValidReminderTime('19:00'), true);
    assert.equal(isValidReminderTime('23:59'), true);

    for (const invalid of ['', '7:00', '24:00', '19:60', '19:0', '7pm', '19:00:00']) {
      assert.equal(isValidReminderTime(invalid), false, `expected ${invalid} to be invalid`);
    }
  });

  test('normalizes reminder times by sorting, deduplicating, filtering and capping', () => {
    const times = normalizeReminderTimes([
      '19:00',
      '08:00',
      'bad',
      ' 08:00 ',
      '12:00',
      '14:00',
      '16:00',
      '20:00',
      '22:00',
    ]);
    assert.equal(times.length, MAX_REMINDER_TIMES);
    assert.deepEqual(times, ['08:00', '12:00', '14:00', '16:00', '19:00', '20:00']);
  });

  test('normalizes medication reminder config and drops empty schedules', () => {
    assert.equal(normalizeMedicationReminder(undefined), null);
    assert.equal(normalizeMedicationReminder({ enabled: true, times: [] }), null);
    assert.equal(normalizeMedicationReminder({ enabled: true, times: ['bad'] }), null);
    assert.deepEqual(
      normalizeMedicationReminder({ enabled: true, times: ['19:00', '08:00', '19:00'] }),
      { enabled: true, times: ['08:00', '19:00'] }
    );
  });

  test('formats 24-hour times in 12-hour clock labels', () => {
    assert.equal(formatReminderTime('00:00'), '12:00 AM');
    assert.equal(formatReminderTime('08:05'), '8:05 AM');
    assert.equal(formatReminderTime('12:00'), '12:00 PM');
    assert.equal(formatReminderTime('19:00'), '7:00 PM');
    assert.equal(formatReminderTime('23:59'), '11:59 PM');
  });
});

describe('scheduled daily doses and notification triggering', () => {
  test('computes upcoming, due, taken and skipped doses for today in chronological order', () => {
    const prescriptions = [
      makePrescription({
        id: 'rx-evening',
        name: 'Atorvastatin',
        medicationReminder: { enabled: true, times: ['19:00'] },
      }),
      makePrescription({
        id: 'rx-twice',
        name: 'Metformin',
        medicationReminder: { enabled: true, times: ['21:00', '08:00'] },
      }),
      makePrescription({
        id: 'rx-disabled',
        name: 'Disabled Med',
        medicationReminder: { enabled: false, times: ['19:00'] },
      }),
      makePrescription({
        id: 'rx-future',
        name: 'Future Med',
        startDate: utcDay('2026-05-11'),
        medicationReminder: { enabled: true, times: ['08:00'] },
      }),
    ];

    const logs = [
      makeDoseLog({
        prescriptionId: 'rx-twice',
        prescriptionName: 'Metformin',
        date: '2026-05-10',
        scheduledTime: '08:00',
        status: 'taken',
      }),
      // Yesterday's log should not mark today's 19:00 dose taken.
      makeDoseLog({
        prescriptionId: 'rx-evening',
        prescriptionName: 'Atorvastatin',
        date: '2026-05-09',
        scheduledTime: '19:00',
        status: 'taken',
      }),
    ];

    const now = new Date(2026, 4, 10, 19, 10, 0); // May 10, 2026 19:10 local
    const doses = getScheduledDosesForDate(prescriptions, logs, now);

    assert.equal(doses.length, 3);
    assert.deepEqual(
      doses.map((dose) => ({
        id: dose.prescription.id,
        time: dose.scheduledTime,
        state: dose.state,
        minutes: dose.minutesSinceScheduled,
      })),
      [
        { id: 'rx-twice', time: '08:00', state: 'taken', minutes: 670 },
        { id: 'rx-evening', time: '19:00', state: 'due', minutes: 10 },
        { id: 'rx-twice', time: '21:00', state: 'upcoming', minutes: -110 },
      ]
    );
  });

  test('triggers notifications only for unlogged due doses inside the grace window once per key', () => {
    const prescriptions = [
      makePrescription({
        id: 'rx-1',
        name: 'Atorvastatin',
        medicationReminder: { enabled: true, times: ['08:00', '18:30', '19:00', '20:00'] },
      }),
    ];
    const now = new Date(2026, 4, 10, 19, 0, 0); // 19:00 local
    const doses = getScheduledDosesForDate(prescriptions, [], now);

    // 08:00 is 660m old (outside 60m window), 18:30 is 30m old (inside), 19:00 is 0m old (inside), 20:00 is upcoming.
    const first = getNotificationsToTrigger(doses, new Set(), BROWSER_NOTIFICATION_WINDOW_MINUTES);
    assert.deepEqual(
      first.map((dose) => dose.scheduledTime),
      ['18:30', '19:00']
    );

    // Once marked notified, neither fires again.
    const notified = new Set(first.map((dose) => dose.key));
    assert.deepEqual(getNotificationsToTrigger(doses, notified), []);
  });

  test('prunes notification dedupe keys from previous dates', () => {
    const pruned = pruneNotifiedKeys(
      {
        'rx-1_2026-05-09_1900': '2026-05-09',
        'rx-1_2026-05-10_1900': '2026-05-10',
      },
      '2026-05-10'
    );
    assert.deepEqual(pruned, { 'rx-1_2026-05-10_1900': '2026-05-10' });
  });
});

describe('dose history sorting, summaries, and document building', () => {
  test('sorts dose logs newest-first by date, scheduledTime, then loggedAt', () => {
    const sorted = sortDoseLogsDesc([
      makeDoseLog({ id: 'a', date: '2026-05-09', scheduledTime: '19:00' }),
      makeDoseLog({ id: 'b', date: '2026-05-10', scheduledTime: '08:00' }),
      makeDoseLog({ id: 'c', date: '2026-05-10', scheduledTime: '19:00' }),
    ]);
    assert.deepEqual(
      sorted.map((log) => log.id),
      ['c', 'b', 'a']
    );
  });

  test('summarizes all-time and 7-day dose counts accurately', () => {
    const now = new Date(2026, 4, 10, 12, 0, 0); // May 10, 2026 -> 7-day window is May 4..May 10
    const logs = [
      makeDoseLog({ date: '2026-05-10', status: 'taken' }),
      makeDoseLog({ date: '2026-05-04', status: 'skipped' }), // exact 7-day boundary (included)
      makeDoseLog({ date: '2026-05-03', status: 'taken' }), // 8 days ago (excluded from recent)
    ];
    assert.deepEqual(summarizeDoseHistory(logs, now, 7), {
      total: 3,
      taken: 2,
      skipped: 1,
      recentTaken: 1,
      recentSkipped: 1,
    });
  });

  test('builds deterministic, rule-compliant dose log documents and rejects invalid inputs', () => {
    const built = buildDoseLogDocument({
      prescriptionId: 'rx-42',
      prescriptionName: '  Atorvastatin  ',
      date: '2026-05-10',
      scheduledTime: '19:00',
      status: 'taken',
      loggedAt: createdAt,
    });
    assert.equal(built.id, 'rx-42_2026-05-10_1900');
    assert.deepEqual(built.data, {
      prescriptionId: 'rx-42',
      prescriptionName: 'Atorvastatin',
      date: '2026-05-10',
      scheduledTime: '19:00',
      status: 'taken',
      loggedAt: createdAt,
    });

    assert.throws(() =>
      buildDoseLogDocument({
        prescriptionId: '',
        prescriptionName: 'Med',
        date: '2026-05-10',
        scheduledTime: '19:00',
        status: 'taken',
      })
    );
    assert.throws(() =>
      buildDoseLogDocument({
        prescriptionId: 'rx-1',
        prescriptionName: 'Med',
        date: '2026-02-30',
        scheduledTime: '19:00',
        status: 'taken',
      })
    );
    assert.throws(() =>
      buildDoseLogDocument({
        prescriptionId: 'rx-1',
        prescriptionName: 'Med',
        date: '2026-05-10',
        scheduledTime: '25:00',
        status: 'taken',
      })
    );
  });
});

test('pause silences daily reminders without changing the saved times', () => {
  const now = new Date(2026, 4, 10, 12);
  const rx = makePrescription({
    pauseLog: [utcDay('2026-05-01')],
    medicationReminder: { enabled: true, times: ['11:45'] },
  });
  assert.deepEqual(getScheduledDosesForDate([rx], [], now), []);
  rx.pauseLog!.push(utcDay('2026-05-10'));
  assert.equal(getScheduledDosesForDate([rx], [], now).length, 1);
});
