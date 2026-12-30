import { isPaused } from './supplyMath';
import { Timestamp } from 'firebase/firestore';
import type { DoseLog, DoseStatus, MedicationReminder, Prescription } from '../types';
import {
  civilDayFromLocalDate,
  civilDayFromStoredDate,
  formatCivilDay,
  parseCivilDay,
} from './civilDay';

export const MAX_REMINDER_TIMES = 6;
export const DEFAULT_REMINDER_TIME = '19:00';
export const BROWSER_NOTIFICATION_WINDOW_MINUTES = 60;
const MAX_PRESCRIPTION_NAME_LENGTH = 200;

const REMINDER_TIME_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export interface RecordDoseInput {
  prescriptionId: string;
  prescriptionName: string;
  /** Local calendar date in YYYY-MM-DD format. */
  date: string;
  /** Scheduled daily time in 24-hour HH:MM format. */
  scheduledTime: string;
  status: DoseStatus;
  loggedAt?: Timestamp;
}

export interface DoseLogDocument {
  prescriptionId: string;
  prescriptionName: string;
  date: string;
  scheduledTime: string;
  status: DoseStatus;
  loggedAt: Timestamp;
}

export type ScheduledDoseState = 'taken' | 'skipped' | 'due' | 'upcoming';

export interface ScheduledDose {
  key: string;
  prescription: Prescription;
  /** Local calendar date in YYYY-MM-DD format. */
  date: string;
  /** Scheduled daily time in 24-hour HH:MM format. */
  scheduledTime: string;
  state: ScheduledDoseState;
  log?: DoseLog;
  /** Minutes elapsed since scheduled time (negative when upcoming). */
  minutesSinceScheduled: number;
}

export interface DoseHistorySummary {
  total: number;
  taken: number;
  skipped: number;
  recentTaken: number;
  recentSkipped: number;
}

/** True if `time` is a strict 24-hour HH:MM time (00:00 through 23:59). */
export function isValidReminderTime(time: string): boolean {
  return REMINDER_TIME_PATTERN.test(time);
}

/** Filters valid HH:MM times, deduplicates, sorts chronologically and caps at MAX_REMINDER_TIMES. */
export function normalizeReminderTimes(times: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const raw of times) {
    const trimmed = raw.trim();
    if (isValidReminderTime(trimmed)) {
      unique.add(trimmed);
    }
  }
  return [...unique].sort().slice(0, MAX_REMINDER_TIMES);
}

/** Normalizes a reminder config, returning null if it has no valid times. */
export function normalizeMedicationReminder(
  reminder: MedicationReminder | null | undefined
): MedicationReminder | null {
  if (!reminder) return null;
  const times = normalizeReminderTimes(reminder.times);
  if (times.length === 0) return null;
  return {
    enabled: Boolean(reminder.enabled),
    times,
  };
}

/** Converts valid HH:MM into minutes since midnight (0..1439). */
export function parseReminderMinutes(time: string): number {
  if (!isValidReminderTime(time)) {
    throw new Error(`Invalid reminder time: ${time}`);
  }
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

/** Formats 24-hour HH:MM for display (e.g. "19:00" -> "7:00 PM"). */
export function formatReminderTime(time: string): string {
  if (!isValidReminderTime(time)) return time;
  const [hours24, minutes] = time.split(':').map(Number);
  const period = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `${hours12}:${String(minutes).padStart(2, '0')} ${period}`;
}

/**
 * Deterministic Firestore document ID for a scheduled dose occurrence.
 * Keeps repeated clicks or multi-tab logs idempotent without duplicates.
 */
export function doseLogId(prescriptionId: string, date: string, scheduledTime: string): string {
  return `${prescriptionId}_${date}_${scheduledTime.replace(':', '')}`;
}

/** Local minutes since midnight for `now`. */
export function localTimeMinutes(now: Date): number {
  return now.getHours() * 60 + now.getMinutes();
}

/**
 * Computes all scheduled daily doses for the viewer's local date (`now`),
 * matched against existing dose logs.
 *
 * Prescriptions with reminders disabled, no valid times, or a start date after
 * today are excluded.
 */
export function getScheduledDosesForDate(
  prescriptions: readonly Prescription[],
  doseLogs: readonly DoseLog[],
  now: Date = new Date()
): ScheduledDose[] {
  const todayDay = civilDayFromLocalDate(now);
  const todayStr = formatCivilDay(todayDay);
  const nowMinutes = localTimeMinutes(now);

  const logsByKey = new Map<string, DoseLog>();
  for (const log of doseLogs) {
    if (log.date !== todayStr) continue;
    logsByKey.set(doseLogId(log.prescriptionId, log.date, log.scheduledTime), log);
  }

  const scheduled: ScheduledDose[] = [];
  for (const prescription of prescriptions) {
    if (prescription.asNeeded || isPaused(prescription)) continue;
    const reminder = normalizeMedicationReminder(prescription.medicationReminder);
    if (!reminder || !reminder.enabled) continue;

    const startDay = civilDayFromStoredDate(prescription.startDate.toDate());
    if (startDay > todayDay) continue;

    for (const scheduledTime of reminder.times) {
      const key = doseLogId(prescription.id, todayStr, scheduledTime);
      const log = logsByKey.get(key);
      const minutesSinceScheduled = nowMinutes - parseReminderMinutes(scheduledTime);
      const state: ScheduledDoseState = log
        ? log.status
        : minutesSinceScheduled >= 0
          ? 'due'
          : 'upcoming';

      scheduled.push({
        key,
        prescription,
        date: todayStr,
        scheduledTime,
        state,
        log,
        minutesSinceScheduled,
      });
    }
  }

  scheduled.sort((a, b) => {
    const timeCmp = a.scheduledTime.localeCompare(b.scheduledTime);
    if (timeCmp !== 0) return timeCmp;
    return a.prescription.name.localeCompare(b.prescription.name);
  });

  return scheduled;
}

/**
 * Selects due, unlogged doses that should trigger a browser notification now.
 * Only doses within `windowMinutes` after their scheduled time are triggered
 * so adding an earlier time later in the day does not fire a burst of stale alerts.
 */
export function getNotificationsToTrigger(
  doses: readonly ScheduledDose[],
  alreadyNotifiedKeys: ReadonlySet<string>,
  windowMinutes: number = BROWSER_NOTIFICATION_WINDOW_MINUTES
): ScheduledDose[] {
  return doses.filter(
    (dose) =>
      dose.state === 'due' &&
      dose.minutesSinceScheduled >= 0 &&
      dose.minutesSinceScheduled <= windowMinutes &&
      !alreadyNotifiedKeys.has(dose.key)
  );
}

/** Sorts dose logs newest-first by date, scheduled time, then loggedAt timestamp. */
export function sortDoseLogsDesc(logs: readonly DoseLog[]): DoseLog[] {
  return [...logs].sort((a, b) => {
    const dateCmp = b.date.localeCompare(a.date);
    if (dateCmp !== 0) return dateCmp;
    const timeCmp = b.scheduledTime.localeCompare(a.scheduledTime);
    if (timeCmp !== 0) return timeCmp;
    return b.loggedAt.toMillis() - a.loggedAt.toMillis();
  });
}

/** Computes total and recent (last `windowDays` inclusive of today) adherence counts. */
export function summarizeDoseHistory(
  logs: readonly DoseLog[],
  now: Date = new Date(),
  windowDays: number = 7
): DoseHistorySummary {
  const todayDay = civilDayFromLocalDate(now);
  const cutoffDay = todayDay - Math.max(0, windowDays - 1);

  let taken = 0;
  let skipped = 0;
  let recentTaken = 0;
  let recentSkipped = 0;

  for (const log of logs) {
    const day = parseCivilDay(log.date);
    const inWindow = day !== null && day >= cutoffDay && day <= todayDay;

    if (log.status === 'taken') {
      taken++;
      if (inWindow) recentTaken++;
    } else if (log.status === 'skipped') {
      skipped++;
      if (inWindow) recentSkipped++;
    }
  }

  return {
    total: taken + skipped,
    taken,
    skipped,
    recentTaken,
    recentSkipped,
  };
}

/** Keeps only notification dedupe markers belonging to `todayStr`. */
export function pruneNotifiedKeys(
  entries: Readonly<Record<string, string>>,
  todayStr: string
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [key, date] of Object.entries(entries)) {
    if (date === todayStr) {
      kept[key] = date;
    }
  }
  return kept;
}

/** Builds and validates the Firestore document payload for a dose log entry. */
export function buildDoseLogDocument(input: RecordDoseInput): { id: string; data: DoseLogDocument } {
  const prescriptionId = input.prescriptionId.trim();
  if (!prescriptionId || prescriptionId.length > 128) {
    throw new Error('Invalid prescription ID');
  }
  if (parseCivilDay(input.date) === null) {
    throw new Error('Invalid dose date');
  }
  if (!isValidReminderTime(input.scheduledTime)) {
    throw new Error('Invalid scheduled reminder time');
  }
  if (input.status !== 'taken' && input.status !== 'skipped') {
    throw new Error('Invalid dose status');
  }

  const trimmedName = input.prescriptionName.trim().slice(0, MAX_PRESCRIPTION_NAME_LENGTH);
  const prescriptionName = trimmedName || 'Medication';

  return {
    id: doseLogId(prescriptionId, input.date, input.scheduledTime),
    data: {
      prescriptionId,
      prescriptionName,
      date: input.date,
      scheduledTime: input.scheduledTime,
      status: input.status,
      loggedAt: input.loggedAt ?? Timestamp.now(),
    },
  };
}
