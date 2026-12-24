// Tests for #51: delivery logging must not replace another client's supplyLog changes.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from 'firebase/firestore';
import {
  createDeliveryEventId,
  isValidDeliveryQuantity,
  prepareDeliverySubmission,
  toSupplyLogEntry,
  type DeliveryEvent,
} from '../src/services/deliveryLog.ts';
const RX = 'rx-1';
const DAY = new Date('2026-12-01'); // UTC midnight, as the web date input produces

describe('delivery event IDs', () => {
  it('are unique per call', () => {
    const ids = new Set(Array.from({ length: 2000 }, () => createDeliveryEventId()));
    assert.equal(ids.size, 2000);
  });

  it('reuse the pending event when the same values are retried', () => {
    let n = 0;
    const newId = () => `id-${++n}`;
    const first = prepareDeliverySubmission(null, RX, DAY, 28, newId);
    const retry = prepareDeliverySubmission(first, RX, new Date(DAY.getTime()), 28, newId);
    assert.equal(retry, first);
    assert.equal(retry.event.eventId, 'id-1');
  });

  it('start a new event when the prescription, date or quantity changes', () => {
    let n = 0;
    const newId = () => `id-${++n}`;
    const first = prepareDeliverySubmission(null, RX, DAY, 28, newId);
    assert.equal(prepareDeliverySubmission(first, 'rx-2', DAY, 28, newId).event.eventId, 'id-2');
    assert.equal(prepareDeliverySubmission(first, RX, new Date('2026-12-02'), 28, newId).event.eventId, 'id-3');
    assert.equal(prepareDeliverySubmission(first, RX, DAY, 14, newId).event.eventId, 'id-4');
  });
});

describe('supply log entries', () => {
  it('are identical for every retry of one event, so arrayUnion stores them once', () => {
    const event: DeliveryEvent = { eventId: 'evt-1', date: DAY, quantity: 28 };
    const a = toSupplyLogEntry(event);
    const b = toSupplyLogEntry({ ...event, date: new Date(DAY.getTime()) });
    assert.deepEqual(a, b);
    assert.deepEqual(Object.keys(a).sort(), ['date', 'eventId', 'quantity']);
    assert.ok(a.date.isEqual(Timestamp.fromDate(DAY)));
  });

  it('reject missing IDs, invalid dates and non-integer or non-positive quantities', () => {
    assert.throws(() => toSupplyLogEntry({ eventId: '', date: DAY, quantity: 1 }));
    assert.throws(() => toSupplyLogEntry({ eventId: 'e', date: new Date('nope'), quantity: 1 }));
    for (const quantity of [0, -1, 1.5, 1_000_001, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(isValidDeliveryQuantity(quantity), false);
      assert.throws(() => toSupplyLogEntry({ eventId: 'e', date: DAY, quantity }));
    }
    assert.equal(isValidDeliveryQuantity(28), true);
  });
});
