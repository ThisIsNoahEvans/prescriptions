import { Timestamp } from 'firebase/firestore';
import type { SupplyLogEntry } from '../types';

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

/**
 * The single write a client makes to log a delivery: an atomic Firestore
 * `arrayUnion` of the given entries into `supplyLog`. Implementations must not
 * read and replace the array, so concurrent writers never drop each other's entries.
 */
export interface SupplyLogAppender {
  appendSupplyLogEntries(prescriptionId: string, entries: SupplyLogEntry[]): Promise<void>;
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

export async function recordDelivery(
  appender: SupplyLogAppender,
  prescriptionId: string,
  event: DeliveryEvent
): Promise<SupplyLogEntry> {
  const entry = toSupplyLogEntry(event);
  await appender.appendSupplyLogEntries(prescriptionId, [entry]);
  return entry;
}
