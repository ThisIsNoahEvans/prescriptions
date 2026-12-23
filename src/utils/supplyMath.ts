/**
 * Stock estimate shared by the web app and the scheduled reminder job.
 *
 * SHARED MODULE: src/utils/supplyMath.ts and functions/src/utils/supplyMath.ts
 * must stay byte-identical. tests/sharedModules.test.ts checks this.
 *
 * It follows ios/Core/Supply.swift:
 * - Days are CivilDay integers (see civilDay.ts), so there is no
 *   daylight-saving drift and a future start is never an elapsed day.
 * - Stock is replayed in segments between arrivals. A delivery is added on
 *   its date before that day's dose is taken.
 * - When stock runs out before the next delivery, the gap is not owed: the
 *   balance stops at zero, so a later pack is not used up by days that had
 *   no stock.
 * - Deliveries dated after `asOf` have not arrived and are ignored.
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

export interface SupplyRecord {
  startDay: CivilDay;
  startSupply: number;
  dailyDose: number;
  deliveries: SupplyDelivery[];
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
  /** False when the current stock does not cover one full dose. */
  hasCoverage: boolean;
  /** True when the record's start date is after `asOf`. */
  startsLater: boolean;
  /** True when stock ran out before a later delivery arrived. */
  gap: boolean;
  /** False when the record cannot be estimated (no positive daily dose). */
  valid: boolean;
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
      hasCoverage: false,
      startsLater,
      gap: false,
      valid: false,
    };
  }

  let stock = Number.isFinite(record.startSupply) && record.startSupply > 0 ? toMicro(record.startSupply) : 0;
  let cursor = record.startDay;
  let gap = false;

  const arrived = record.deliveries
    .filter((d) => Number.isFinite(d.quantity) && d.quantity > 0 && d.day <= asOf)
    .sort((a, b) => a.day - b.day);

  for (const delivery of arrived) {
    // Doses taken on cursor .. delivery.day - 1. A delivery dated before the
    // start date adds to the opening stock.
    const elapsed = Math.max(0, delivery.day - cursor);
    const consumed = elapsed * dose;
    if (consumed > stock) gap = true;
    stock = Math.min(Math.max(0, stock - consumed) + toMicro(delivery.quantity), Number.MAX_SAFE_INTEGER);
    cursor = Math.max(cursor, delivery.day);
  }

  const fullDays = wholeDoses(stock, dose);
  // Doses taken on cursor .. asOf, including today's. None before the start.
  const elapsed = Math.max(0, asOf - cursor + 1);
  const lastDay = cursor + Math.max(0, fullDays - 1);

  return {
    asOf,
    remaining: Math.max(0, stock - elapsed * dose) / MICRO,
    daysLeft: Math.max(0, fullDays - elapsed),
    lastDay,
    reorderDay: lastDay - buffer,
    hasCoverage: fullDays > 0,
    startsLater,
    gap,
    valid: true,
  };
}
