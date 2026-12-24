/**
 * Whether a prescription has an order that has not arrived yet (#37).
 *
 * SHARED MODULE: src/utils/purchaseOrder.ts and
 * functions/src/utils/purchaseOrder.ts must stay byte-identical.
 * tests/sharedModules.test.ts checks this. ios/Core/Supply.swift follows the
 * same rules.
 *
 * A prescription stores its latest order as `order: { date, logCount }`.
 * `logCount` is the length of `supplyLog` when the order was marked, so a
 * delivery logged afterwards, and dated on or after the order, completes it.
 * Nothing is written on arrival: undoing that delivery reopens the order.
 *
 * An order is expected within the record's lead time. After that it is late:
 * it stays on show, but reorder reminders start again.
 */
import { civilDayFromStoredDate } from './civilDay';
import type { CivilDay } from './civilDay';
import { resolveDeliveries } from './deliveryCorrections';
import type { DeliveryCorrection, LoggedDelivery } from './deliveryCorrections';
import { reorderBufferDays } from './supplyMath';

interface StoredDate {
  toDate(): Date;
}

export interface OrderedRecord<T extends StoredDate> {
  order?: unknown;
  asNeeded?: boolean;
  reorderBufferDays?: unknown;
  supplyLog?: readonly LoggedDelivery<T>[] | null;
  supplyCorrections?: readonly DeliveryCorrection<T>[] | null;
}

export interface OpenOrder {
  orderedDay: CivilDay;
  /** Last day the delivery is expected. Null without a lead time (as needed). */
  expectedDay: CivilDay | null;
  /** True once `expectedDay` has passed with nothing logged. */
  late: boolean;
}

/** The order still waiting for its delivery on `today`, or null. */
export function openOrder<T extends StoredDate>(record: OrderedRecord<T>, today: CivilDay): OpenOrder | null {
  const order = record.order as { date?: Partial<StoredDate>; logCount?: unknown } | null | undefined;
  const logCount = order?.logCount;
  if (typeof order?.date?.toDate !== 'function' || typeof logCount !== 'number') return null;
  const orderedDay = civilDayFromStoredDate(order.date.toDate());

  const arrived = resolveDeliveries<T>(record.supplyLog, record.supplyCorrections).some((delivery, index) => {
    if (index < logCount || delivery.removed) return false;
    const day = civilDayFromStoredDate(delivery.date.toDate());
    return day >= orderedDay && day <= today;
  });
  if (arrived) return null;

  const expectedDay = record.asNeeded ? null : orderedDay + reorderBufferDays(record.reorderBufferDays);
  return { orderedDay, expectedDay, late: expectedDay !== null && today > expectedDay };
}
