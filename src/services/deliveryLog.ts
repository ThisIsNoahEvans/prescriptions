import { arrayUnion, type DocumentReference, runTransaction, Timestamp, updateDoc } from 'firebase/firestore';
import type { Delivery, SupplyCorrection, SupplyLogEntry } from '../types';
import { resolveDeliveries } from '../utils/deliveryCorrections';

/**
 * One submitted delivery. `eventId` identifies the submission, not its contents:
 * a retry of the same submission reuses it, a genuinely new delivery gets a new one.
 * The field name matches the iOS client (`ios/Cloud/CloudCodec.swift`), so entries
 * written by either client read the same way.
 */
export interface DeliveryEvent {
  eventId: string;
  /** Delivery day as a UTC-midnight Date, as the web date input produces it. */
  date: Date;
  quantity: number;
}

/** A submission waiting to succeed, so a retry can reuse its event ID. */
export interface PendingDelivery {
  prescriptionId: string;
  event: DeliveryEvent;
}

export function createDeliveryEventId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('Secure random IDs are unavailable in this browser.');
}

export function isValidDeliveryQuantity(quantity: number): boolean {
  // The iOS reader rejects non-integer quantities, so never write one.
  return Number.isSafeInteger(quantity) && quantity > 0;
}

/**
 * Builds the Firestore entry for an event. The result depends only on the event,
 * so every retry of one submission produces an identical entry and `arrayUnion`
 * stores it once.
 */
export function toSupplyLogEntry(event: DeliveryEvent): SupplyLogEntry {
  if (!event.eventId) {
    throw new Error('Delivery event ID is required.');
  }
  if (Number.isNaN(event.date.getTime())) {
    throw new Error('Delivery date is invalid.');
  }
  if (!isValidDeliveryQuantity(event.quantity)) {
    throw new Error('Delivery quantity must be a positive whole number.');
  }
  return {
    eventId: event.eventId,
    date: Timestamp.fromDate(event.date),
    quantity: event.quantity,
  };
}

/**
 * Returns the event to submit. Reuses the pending event when the same form values
 * are submitted again for the same prescription (a retry); otherwise starts a new
 * event with a fresh ID.
 */
export function prepareDeliverySubmission(
  pending: PendingDelivery | null,
  prescriptionId: string,
  date: Date,
  quantity: number,
  newId: () => string = createDeliveryEventId
): PendingDelivery {
  if (
    pending &&
    pending.prescriptionId === prescriptionId &&
    pending.event.date.getTime() === date.getTime() &&
    pending.event.quantity === quantity
  ) {
    return pending;
  }
  return { prescriptionId, event: { eventId: newId(), date, quantity } };
}

// Firestore compares the entire entry. Retries keep the timestamp and ID,
// while distinct deliveries on the same day have different IDs.
export async function recordDelivery(ref: DocumentReference, event: DeliveryEvent): Promise<void> {
  await updateDoc(ref, { supplyLog: arrayUnion(toSupplyLogEntry(event)) });
}

/** The largest quantity the rules and the iOS app accept in a correction. */
export const MAX_CORRECTED_QUANTITY = 1_000_000;

/** The date and quantity of a delivery. Quantity 0 removes it. */
export type DeliveryValues = Pick<Delivery, 'date' | 'quantity'>;

/** The delivery no longer has the values the person was looking at. */
export class DeliveryChangedError extends Error {
  constructor() {
    super('The delivery was changed elsewhere.');
    this.name = 'DeliveryChangedError';
  }
}

function sameValues(a: DeliveryValues, b: DeliveryValues): boolean {
  return a.date.isEqual(b.date) && a.quantity === b.quantity;
}

/**
 * Corrects or removes a logged delivery by appending to `supplyCorrections`.
 * `supplyLog` is not touched, so the original stays in the history.
 *
 * `seen` holds the values the person was looking at. If another device has
 * changed the delivery since, nothing is saved and DeliveryChangedError is
 * thrown. Repeating a correction that is already in place does nothing, so a
 * retry after a lost response is safe.
 */
export async function recordCorrection(
  ref: DocumentReference,
  deliveryId: string,
  seen: DeliveryValues,
  next: DeliveryValues
): Promise<void> {
  if (next.quantity !== 0 && !isValidDeliveryQuantity(next.quantity)) {
    throw new Error('Delivery quantity must be a positive whole number.');
  }
  if (next.quantity > MAX_CORRECTED_QUANTITY) {
    throw new Error('Delivery quantity is too large.');
  }
  const correction: SupplyCorrection = {
    correctionId: createDeliveryEventId(),
    deliveryId,
    date: next.date,
    quantity: next.quantity,
    correctedAt: Timestamp.now(),
  };
  await runTransaction(ref.firestore, async (transaction) => {
    const data = (await transaction.get(ref)).data();
    const current = resolveDeliveries<Timestamp>(data?.supplyLog, data?.supplyCorrections)
      .find((delivery) => delivery.id === deliveryId);
    if (!current) throw new DeliveryChangedError();
    if (sameValues(current, next)) return;
    if (!sameValues(current, seen)) throw new DeliveryChangedError();
    transaction.update(ref, { supplyCorrections: arrayUnion(correction) });
  });
}
