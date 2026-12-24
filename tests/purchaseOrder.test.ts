import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from 'firebase/firestore';
import { civilDay, civilDayToUtcDate } from '../src/utils/civilDay.ts';
import { openOrder } from '../src/utils/purchaseOrder.ts';

const ordered = civilDay(2026, 3, 10);
const stored = (day: number) => Timestamp.fromDate(civilDayToUtcDate(day));
const delivery = (day: number, eventId: string) => ({ eventId, date: stored(day), quantity: 28 });
const record = {
  order: { date: stored(ordered), logCount: 1 },
  supplyLog: [delivery(ordered - 30, 'before')],
  reorderBufferDays: 5,
};

test('an order is open until the lead time passes, then late', () => {
  assert.deepEqual(openOrder(record, ordered), { orderedDay: ordered, expectedDay: ordered + 5, late: false });
  assert.equal(openOrder(record, ordered + 5)?.late, false);
  assert.equal(openOrder(record, ordered + 6)?.late, true);
  assert.equal(openOrder({ ...record, reorderBufferDays: undefined }, ordered)?.expectedDay, ordered + 10);
});

test('an as-needed order has no expected day and is never late', () => {
  assert.deepEqual(openOrder({ ...record, asNeeded: true }, ordered + 400),
    { orderedDay: ordered, expectedDay: null, late: false });
});

test('a delivery logged afterwards completes the order', () => {
  const log = [...record.supplyLog, delivery(ordered, 'after')];
  assert.equal(openOrder({ ...record, supplyLog: log }, ordered), null);
});

test('deliveries that are not this order leave it open', () => {
  // Already logged when the order was placed, even though it is dated the same day.
  assert.notEqual(openOrder({ ...record, supplyLog: [delivery(ordered, 'same-day')] }, ordered), null);
  // Logged afterwards but dated before the order: an earlier pack entered late.
  const backdated = [...record.supplyLog, delivery(ordered - 1, 'backdated')];
  assert.notEqual(openOrder({ ...record, supplyLog: backdated }, ordered), null);
  // Dated in the future, so not here yet.
  const future = [...record.supplyLog, delivery(ordered + 3, 'future')];
  assert.notEqual(openOrder({ ...record, supplyLog: future }, ordered + 2), null);
  assert.equal(openOrder({ ...record, supplyLog: future }, ordered + 3), null);
});

test('removing or correcting the delivery is followed', () => {
  const supplyLog = [...record.supplyLog, delivery(ordered + 1, 'after')];
  const fix = (day: number, quantity: number) => ({
    ...record,
    supplyLog,
    supplyCorrections: [{ correctionId: 'c', deliveryId: 'after', date: stored(day), quantity, correctedAt: stored(day) }],
  });
  assert.notEqual(openOrder(fix(ordered + 1, 0), ordered + 2), null);
  assert.notEqual(openOrder(fix(ordered - 1, 28), ordered + 2), null);
  assert.equal(openOrder(fix(ordered, 14), ordered + 2), null);
});

test('a missing or malformed order is ignored', () => {
  for (const order of [undefined, null, {}, { date: stored(ordered) }, { date: '2026-03-10', logCount: 0 }]) {
    assert.equal(openOrder({ order }, ordered), null);
  }
});
