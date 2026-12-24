/**
 * Applies corrections to the delivery log.
 *
 * SHARED MODULE: src/utils/deliveryCorrections.ts and
 * functions/src/utils/deliveryCorrections.ts must stay byte-identical.
 * tests/sharedModules.test.ts checks this.
 *
 * `supplyLog` is append-only, so a logged delivery is never rewritten. To fix
 * or undo one, a client appends an entry to `supplyCorrections` that refers to
 * the delivery and holds its new date and quantity. Quantity 0 removes the
 * delivery. The last correction for a delivery wins. ios/Core/Records.swift
 * follows the same rules.
 *
 * Read deliveries through this module: `supplyLog` alone holds the values as
 * first logged, which may be wrong.
 */

/** A `supplyLog` entry. `T` is the Timestamp type of the Firestore SDK in use. */
export interface LoggedDelivery<T> {
  eventId?: string;
  date: T;
  quantity: number;
}

/** A `supplyCorrections` entry. */
export interface DeliveryCorrection<T> {
  correctionId: string;
  /** The delivery's `eventId`, or `legacy-<index in supplyLog>` without one. */
  deliveryId: string;
  date: T;
  /** The corrected quantity, or 0 if the delivery was removed. */
  quantity: number;
  correctedAt: T;
}

export interface ResolvedDelivery<T> {
  id: string;
  /** Date and quantity now. A removed delivery has quantity 0. */
  date: T;
  quantity: number;
  removed: boolean;
  /** The values as first logged. */
  original: LoggedDelivery<T>;
  /** When the last correction was made. Absent if there is none. */
  correctedAt?: T;
}

/** Every logged delivery with its latest correction applied, in log order. */
export function resolveDeliveries<T>(
  log: readonly LoggedDelivery<T>[] | null | undefined,
  corrections: readonly DeliveryCorrection<T>[] | null | undefined
): ResolvedDelivery<T>[] {
  const latest = new Map((corrections ?? []).map((entry) => [entry.deliveryId, entry]));
  return (log ?? []).map((original, index) => {
    // The log only grows, so an entry's index never changes. The iOS app
    // gives deliveries without an eventId the same ID.
    const id = original.eventId ?? `legacy-${index}`;
    const correction = latest.get(id);
    const { date, quantity } = correction ?? original;
    return {
      id,
      date,
      quantity,
      removed: correction?.quantity === 0,
      original,
      ...(correction && { correctedAt: correction.correctedAt }),
    };
  });
}

/** The deliveries that count towards stock: corrected, without removed ones. */
export function currentDeliveries<T>(
  log: readonly LoggedDelivery<T>[] | null | undefined,
  corrections: readonly DeliveryCorrection<T>[] | null | undefined
): ResolvedDelivery<T>[] {
  return resolveDeliveries(log, corrections).filter((delivery) => !delivery.removed);
}
