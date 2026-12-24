import { Timestamp } from 'firebase/firestore';
import type { DoseChange, Prescription } from '../types';
import {
  type CivilDay,
  civilDayFromStoredDate,
  civilDayToLocalDate,
  civilDayToUtcDate,
  formatCivilDay,
  parseCivilDay,
} from './civilDay';
import { formatDisplayDate } from './dateUtils';

/** Matches the Firestore rules limit on `doseChanges`. */
export const MAX_DOSE_CHANGES = 10;

const MAX_DAILY_DOSE = 1_000_000;
const MICRO = 1_000_000;

export interface DoseChangeDraft {
  id: string;
  effectiveDate: string;
  dailyDose: string;
}

export interface DoseSchedulePhase {
  startDay: CivilDay;
  endDay: CivilDay | null;
  durationDays: number | null;
  dailyDose: number;
}

export interface UpcomingDoseChange {
  effectiveDay: CivilDay;
  dailyDose: number;
}

export function isValidDailyDose(value: number): boolean {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_DAILY_DOSE &&
    Math.round(value * MICRO) > 0
  );
}

/** Formats a daily dose without trailing zeros or floating-point noise. */
export function formatDailyDose(dose: number): string {
  if (!Number.isFinite(dose)) return '0';
  const rounded = Math.round(dose * MICRO) / MICRO;
  return rounded.toString();
}

export function formatDoseLabel(dose: number): string {
  const formatted = formatDailyDose(dose);
  const rounded = Math.round(dose * MICRO) / MICRO;
  return `${formatted} ${rounded === 1 ? 'tablet' : 'tablets'}/day`;
}

export function doseChangesToDrafts(doseChanges?: DoseChange[]): DoseChangeDraft[] {
  if (!Array.isArray(doseChanges)) return [];
  return doseChanges
    .filter(
      (entry) =>
        entry &&
        typeof entry.effectiveDate?.toDate === 'function' &&
        isValidDailyDose(entry.dailyDose)
    )
    .map((entry) => ({
      day: civilDayFromStoredDate(entry.effectiveDate.toDate()),
      dailyDose: entry.dailyDose,
    }))
    .sort((a, b) => a.day - b.day)
    .map((entry, index) => ({
      id: `dose-${index}-${entry.day}`,
      effectiveDate: formatCivilDay(entry.day),
      dailyDose: formatDailyDose(entry.dailyDose),
    }));
}

/** Suggests +7 days after the latest valid date in the start date or drafts. */
export function suggestNextDoseChangeDate(
  startDateStr: string,
  drafts: DoseChangeDraft[]
): string {
  const days: CivilDay[] = [];
  const startDay = parseCivilDay(startDateStr);
  if (startDay !== null) days.push(startDay);
  for (const draft of drafts) {
    const day = parseCivilDay(draft.effectiveDate);
    if (day !== null) days.push(day);
  }
  if (days.length === 0) return startDateStr;
  return formatCivilDay(Math.max(...days) + 7);
}

export function validateAndBuildDoseChanges(
  drafts: DoseChangeDraft[],
  startDateStr: string
): { ok: true; doseChanges: DoseChange[] } | { ok: false; error: string } {
  const startDay = parseCivilDay(startDateStr);
  if (startDay === null) {
    return { ok: false, error: 'Please enter a valid tracking start date.' };
  }

  if (drafts.length > MAX_DOSE_CHANGES) {
    return { ok: false, error: `You can add at most ${MAX_DOSE_CHANGES} dose changes.` };
  }

  const seenDays = new Set<CivilDay>();
  const parsed: Array<{ day: CivilDay; dailyDose: number }> = [];

  for (const draft of drafts) {
    const day = parseCivilDay(draft.effectiveDate.trim());
    if (day === null) {
      return { ok: false, error: 'Please enter a valid date for each dose change.' };
    }
    if (day <= startDay) {
      return {
        ok: false,
        error: 'Each dose change date must be after the tracking start date.',
      };
    }
    if (seenDays.has(day)) {
      return {
        ok: false,
        error: 'Each dose change must use a different effective date.',
      };
    }
    seenDays.add(day);

    const doseText = draft.dailyDose.trim();
    const doseNum = Number(doseText);
    if (!doseText || !isValidDailyDose(doseNum)) {
      return { ok: false, error: 'Please enter a valid positive daily dose for each change.' };
    }

    parsed.push({ day, dailyDose: doseNum });
  }

  parsed.sort((a, b) => a.day - b.day);

  return {
    ok: true,
    doseChanges: parsed.map(({ day, dailyDose }) => ({
      effectiveDate: Timestamp.fromDate(civilDayToUtcDate(day)),
      dailyDose,
    })),
  };
}

/** Builds chronological dosage phases for display (from startDay onward). */
export function buildDoseSchedulePhases(
  startDay: CivilDay,
  initialDailyDose: number,
  doseChanges?: Array<{ day: CivilDay; dailyDose: number }>
): DoseSchedulePhase[] {
  if (!isValidDailyDose(initialDailyDose)) return [];

  let initialDose = initialDailyDose;
  const byDay = new Map<CivilDay, number>();

  if (Array.isArray(doseChanges)) {
    for (const change of doseChanges) {
      if (!Number.isInteger(change.day) || !isValidDailyDose(change.dailyDose)) continue;
      byDay.set(change.day, change.dailyDose);
    }
  }

  const sortedDays = [...byDay.keys()].sort((a, b) => a - b);
  const points: Array<{ day: CivilDay; dailyDose: number }> = [];

  for (const day of sortedDays) {
    const dose = byDay.get(day)!;
    if (day <= startDay) {
      initialDose = dose;
    } else {
      points.push({ day, dailyDose: dose });
    }
  }

  const allPoints = [{ day: startDay, dailyDose: initialDose }, ...points];
  return allPoints.map((point, index) => {
    const next = index + 1 < allPoints.length ? allPoints[index + 1] : null;
    const endDay = next ? next.day - 1 : null;
    const durationDays = next ? next.day - point.day : null;
    return {
      startDay: point.day,
      endDay,
      durationDays,
      dailyDose: point.dailyDose,
    };
  });
}

export function getNextDoseChange(
  prescription: Prescription,
  todayDay: CivilDay
): UpcomingDoseChange | null {
  if (!Array.isArray(prescription.doseChanges) || prescription.doseChanges.length === 0) {
    return null;
  }

  const startDay = civilDayFromStoredDate(prescription.startDate.toDate());
  const byDay = new Map<CivilDay, number>();

  for (const entry of prescription.doseChanges) {
    if (!entry || typeof entry.effectiveDate?.toDate !== 'function') continue;
    if (!isValidDailyDose(entry.dailyDose)) continue;
    const day = civilDayFromStoredDate(entry.effectiveDate.toDate());
    if (day > startDay) {
      byDay.set(day, entry.dailyDose);
    }
  }

  const nextDay = [...byDay.keys()].filter((day) => day > todayDay).sort((a, b) => a - b)[0];
  if (nextDay === undefined) return null;
  return { effectiveDay: nextDay, dailyDose: byDay.get(nextDay)! };
}

export function formatPhaseDateRange(phase: DoseSchedulePhase): string {
  const startText = formatDisplayDate(civilDayToLocalDate(phase.startDay));
  if (phase.endDay === null || phase.durationDays === null) {
    return `From ${startText}`;
  }
  const endText = formatDisplayDate(civilDayToLocalDate(phase.endDay));
  const dayWord = phase.durationDays === 1 ? 'day' : 'days';
  return `${startText} – ${endText} (${phase.durationDays} ${dayWord})`;
}
