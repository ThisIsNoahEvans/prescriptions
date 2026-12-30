/**
 * Stock estimate shared by the web app and the scheduled reminder job.
 *
 * SHARED MODULE: src/utils/supplyMath.ts and functions/src/utils/supplyMath.ts
 * must stay byte-identical. tests/sharedModules.test.ts checks this.
 *
 * It follows ios/Core/Supply.swift, extended with optional dated dose changes:
 * - Days are CivilDay integers (see civilDay.ts), so there is no
 *   daylight-saving drift and a future start is never an elapsed day.
 * - Stock is replayed in segments between arrivals and dose changes. A delivery
 *   is added on its date before that day's dose is taken.
 * - When stock runs out before the next delivery, the gap is not owed: the
 *   balance stops at zero, so a later pack is not used up by days that had
 *   no stock.
 * - Deliveries dated after `asOf` have not arrived and are ignored.
 * - Scheduled dose changes dated after `asOf` still govern future consumption
 *   when estimating `lastDay`, `daysLeft`, and `reorderDay`.
 * - Results are "after today's dose", as before: `remaining` is the stock
 *   left once the dose on `asOf` is taken.
 *
 * Quantities are held in millionths so decimal doses (up to six places, the
 * iOS limit) divide exactly. They are capped at Number.MAX_SAFE_INTEGER
 * millionths (about nine billion units): above that, adding one to a dose
 * count can leave it unchanged, and wholeDoses would never finish.
 */
import type { CivilDay } from './civilDay';

export const DEFAULT_REORDER_BUFFER_DAYS = 10;
const MAX_REORDER_BUFFER_DAYS = 3650;
const MICRO = 1_000_000;

export interface SupplyDelivery {
  day: CivilDay;
  quantity: number;
}

export interface SupplyDoseChange {
  day: CivilDay;
  dailyDose: number;
}

export interface SupplyRecord {
  startDay: CivilDay;
  startSupply: number;
  dailyDose: number;
  deliveries: SupplyDelivery[];
  doseChanges?: SupplyDoseChange[];
  pauseLog?: CivilDay[];
  reorderBufferDays?: unknown;
}

export interface SupplyEstimate {
  /** The day the estimate is for. */
  asOf: CivilDay;
  /** Stock left after the dose on `asOf`. */
  remaining: number;
  /** Whole days of doses left after `asOf`. */
  daysLeft: number;
  /** Last day with a full dose in stock. Meaningful only with coverage. */
  lastDay: CivilDay;
  /** `lastDay` minus the record's lead time. */
  reorderDay: CivilDay;
  /** Daily dose active on `asOf` (or the starting dose when `startsLater`). */
  currentDailyDose: number;
  /** False when the current stock does not cover one full dose. */
  hasCoverage: boolean;
  /** True when the record's start date is after `asOf`. */
  startsLater: boolean;
  /** True when stock ran out before a later delivery arrived. */
  gap: boolean;
  /** False when the record cannot be estimated (no positive daily dose). */
  valid: boolean;
}

/** Alternating pause and resume dates. An unmatched pause stops reminders immediately. */
export function isPaused(record: { pauseLog?: readonly unknown[] }): boolean {
  return (record.pauseLog?.length ?? 0) % 2 === 1;
}

// Counts already include today's dose. A pause on P and resume on R skips
// (P, R]. For an open pause we only calculate stock through the as-of day.
function pauseCalendar(log: CivilDay[], asOf: CivilDay) {
  const breaks: { start: CivilDay; end: CivilDay }[] = [];
  for (let i = 0; i < log.length; i += 2) {
    const start = log[i] + 1;
    const end = (log[i + 1] ?? asOf) + 1;
    if (start < end) breaks.push({ start, end });
  }
  return {
    activeDays(from: CivilDay, until: CivilDay) {
      let count = Math.max(0, until - from);
      for (const { start, end } of breaks) {
        count -= Math.max(0, Math.min(end, until) - Math.max(start, from));
      }
      return count;
    },
    lastCovered(from: CivilDay, doses: number) {
      if (!doses) return from;
      let last = from + doses - 1;
      for (const { start, end } of breaks) {
        if (last < start) break;
        last += Math.max(0, end - Math.max(start, from));
      }
      return last;
    },
  };
}

type ActiveDays = ReturnType<typeof pauseCalendar>['activeDays'];

interface DosePhase {
  day: CivilDay;
  dose: number; // positive micro-units (>= 1)
}

/** The record's lead time: a whole number of days from 1 to 3650, else 10. */
export function reorderBufferDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_REORDER_BUFFER_DAYS;
  const days = Math.floor(value);
  return days >= 1 && days <= MAX_REORDER_BUFFER_DAYS ? days : DEFAULT_REORDER_BUFFER_DAYS;
}

function toMicro(value: number): number {
  return Math.min(Math.round(value * MICRO), Number.MAX_SAFE_INTEGER);
}

/** floor(stock / dose) for whole numbers, corrected for rounding. */
function wholeDoses(stock: number, dose: number): number {
  let doses = Math.floor(stock / dose);
  while (doses > 0 && doses * dose > stock) doses--;
  while ((doses + 1) * dose <= stock) doses++;
  return doses;
}

function buildDosePhases(
  startDay: CivilDay,
  baseDose: number,
  changes?: SupplyDoseChange[]
): DosePhase[] {
  let initialDose = baseDose;
  const byDay = new Map<CivilDay, number>();

  if (Array.isArray(changes)) {
    for (const change of changes) {
      if (
        !change ||
        typeof change.day !== 'number' ||
        !Number.isInteger(change.day) ||
        typeof change.dailyDose !== 'number' ||
        !Number.isFinite(change.dailyDose) ||
        change.dailyDose <= 0
      ) {
        continue;
      }
      const microDose = toMicro(change.dailyDose);
      if (microDose <= 0) continue;
      byDay.set(change.day, microDose);
    }
  }

  const sortedDays = [...byDay.keys()].sort((a, b) => a - b);
  const laterPhases: DosePhase[] = [];

  for (const day of sortedDays) {
    const microDose = byDay.get(day)!;
    if (day <= startDay) {
      initialDose = microDose;
    } else {
      const prevDose = laterPhases.length > 0 ? laterPhases[laterPhases.length - 1].dose : initialDose;
      if (microDose !== prevDose) {
        laterPhases.push({ day, dose: microDose });
      }
    }
  }

  return [{ day: startDay, dose: initialDose }, ...laterPhases];
}

function activeDoseOn(phases: DosePhase[], day: CivilDay): number {
  let dose = phases[0].dose;
  for (let i = 1; i < phases.length; i++) {
    if (phases[i].day <= day) {
      dose = phases[i].dose;
    } else {
      break;
    }
  }
  return dose;
}

/** Consumes doses across calendar days [fromDay, toDayExclusive), clamping at 0. */
function consumeRange(
  initialStock: number,
  fromDay: CivilDay,
  toDayExclusive: CivilDay,
  phases: DosePhase[],
  activeDays: ActiveDays
): { stock: number; gap: boolean } {
  if (toDayExclusive <= fromDay) {
    return { stock: initialStock, gap: false };
  }

  let stock = initialStock;
  let gap = false;
  let day = fromDay;

  for (let i = 0; i < phases.length && day < toDayExclusive; i++) {
    const nextPhaseDay = i + 1 < phases.length ? phases[i + 1].day : null;
    if (nextPhaseDay !== null && nextPhaseDay <= day) {
      continue;
    }
    const segEnd = nextPhaseDay !== null && nextPhaseDay < toDayExclusive ? nextPhaseDay : toDayExclusive;
    const len = activeDays(day, segEnd);
    const dose = phases[i].dose;
    const possible = wholeDoses(stock, dose);
    if (possible < len) {
      gap = true;
      stock = 0;
    } else {
      stock -= len * dose;
    }
    day = segEnd;
  }

  return { stock, gap };
}

/** Counts consecutive full covered days starting on `fromDay`. */
function projectFullDays(
  initialStock: number,
  fromDay: CivilDay,
  phases: DosePhase[],
  activeDays: ActiveDays
): number {
  let stock = initialStock;
  let fullDays = 0;
  let day = fromDay;

  for (let i = 0; i < phases.length; i++) {
    const nextPhaseDay = i + 1 < phases.length ? phases[i + 1].day : null;
    if (nextPhaseDay !== null && nextPhaseDay <= day) {
      continue;
    }
    const dose = phases[i].dose;
    const possible = wholeDoses(stock, dose);
    if (nextPhaseDay !== null) {
      const len = activeDays(day, nextPhaseDay);
      if (possible < len) {
        return fullDays + possible;
      }
      fullDays += len;
      stock -= len * dose;
      day = nextPhaseDay;
    } else {
      return fullDays + possible;
    }
  }

  return fullDays;
}

export function estimateSupply(record: SupplyRecord, asOf: CivilDay): SupplyEstimate {
  const buffer = reorderBufferDays(record.reorderBufferDays);
  const startsLater = asOf < record.startDay;
  const dose = Number.isFinite(record.dailyDose) ? toMicro(record.dailyDose) : 0;
  if (dose <= 0) {
    return {
      asOf,
      remaining: 0,
      daysLeft: 0,
      lastDay: asOf,
      reorderDay: asOf - buffer,
      currentDailyDose: 0,
      hasCoverage: false,
      startsLater,
      gap: false,
      valid: false,
    };
  }

  const phases = buildDosePhases(record.startDay, dose, record.doseChanges);
  const currentDailyDose = activeDoseOn(phases, asOf) / MICRO;

  let stock = Number.isFinite(record.startSupply) && record.startSupply > 0 ? toMicro(record.startSupply) : 0;
  const { activeDays, lastCovered } = pauseCalendar(record.pauseLog ?? [], asOf);
  let cursor = record.startDay;
  let gap = false;

  const arrived = record.deliveries
    .filter((d) => Number.isFinite(d.quantity) && d.quantity > 0 && d.day <= asOf)
    .sort((a, b) => a.day - b.day);

  for (const delivery of arrived) {
    // Doses taken on cursor .. delivery.day - 1. A delivery dated before the
    // start date adds to the opening stock.
    const consumed = consumeRange(stock, cursor, delivery.day, phases, activeDays);
    if (consumed.gap) gap = true;
    stock = Math.min(consumed.stock + toMicro(delivery.quantity), Number.MAX_SAFE_INTEGER);
    cursor = Math.max(cursor, delivery.day);
  }

  const fullDays = projectFullDays(stock, cursor, phases, activeDays);
  // Doses taken on cursor .. asOf, including today's. None before the start.
  const elapsed = activeDays(cursor, asOf + 1);
  const afterToday = consumeRange(stock, cursor, asOf + 1, phases, activeDays);
  const lastDay = lastCovered(cursor, fullDays);

  return {
    asOf,
    remaining: afterToday.stock / MICRO,
    daysLeft: Math.max(0, fullDays - elapsed),
    lastDay,
    reorderDay: lastDay - buffer,
    currentDailyDose,
    hasCoverage: fullDays > 0,
    startsLater,
    gap,
    valid: true,
  };
}
