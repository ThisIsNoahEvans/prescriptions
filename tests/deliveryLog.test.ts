// Tests for #51: delivery logging must not replace another client's supplyLog changes.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Timestamp } from 'firebase/firestore';
import {
  createDeliveryEventId,
  isValidDeliveryQuantity,
  prepareDeliverySubmission,
  recordDelivery,
  toSupplyLogEntry,
  type DeliveryEvent,
  type SupplyLogAppender,
} from '../src/services/deliveryLog.ts';
import { MemoryFirestore, NotFoundError, firestoreValueEquals, tick } from './support/memoryFirestore.ts';

const OWNER = 'users/synthetic-owner/prescriptions';
const RX = 'rx-1';
const RX_PATH = `${OWNER}/${RX}`;
const DAY = new Date('2026-12-01'); // UTC midnight, as the web date input produces

function seedPrescription(db: MemoryFirestore, supplyLog: unknown[] = []) {
  const fields = {
    name: 'Synthetic medicine',
    packSize: 28,
    dailyDose: 1,
    startDate: Timestamp.fromDate(new Date('2026-11-01')),
    startSupply: 14,
    supplyLog,
    photoUrls: ['https://example.test/photo.jpg'],
    categoryId: 'cat-a',
    notes: 'synthetic note',
    emailThresholds: [10, 5],
    reorderBufferDays: 7,
    createdAt: Timestamp.fromMillis(1_790_000_000_000),
  };
  db.set(RX_PATH, fields);
  return fields;
}

/** An appender with the same contract as the production one: one atomic arrayUnion. */
function memoryAppender(db: MemoryFirestore, delay = false): SupplyLogAppender {
  return {
    async appendSupplyLogEntries(prescriptionId, entries) {
      if (delay) await tick();
      db.arrayUnion(`${OWNER}/${prescriptionId}`, 'supplyLog', entries);
    },
  };
}

function supplyLog(db: MemoryFirestore) {
  return db.get(RX_PATH)!.supplyLog as Array<Record<string, unknown>>;
}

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
    assert.ok(firestoreValueEquals(a, b));
    assert.deepEqual(Object.keys(a).sort(), ['date', 'eventId', 'quantity']);
    assert.ok(a.date.isEqual(Timestamp.fromDate(DAY)));
  });

  it('reject missing IDs, invalid dates and non-integer or non-positive quantities', () => {
    assert.throws(() => toSupplyLogEntry({ eventId: '', date: DAY, quantity: 1 }));
    assert.throws(() => toSupplyLogEntry({ eventId: 'e', date: new Date('nope'), quantity: 1 }));
    for (const quantity of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(isValidDeliveryQuantity(quantity), false);
      assert.throws(() => toSupplyLogEntry({ eventId: 'e', date: DAY, quantity }));
    }
    assert.equal(isValidDeliveryQuantity(28), true);
  });
});

describe('recordDelivery (atomic arrayUnion)', () => {
  it('keeps both events when two clients concurrently add the same quantity and date', async () => {
    const db = new MemoryFirestore();
    seedPrescription(db);
    const windowA = prepareDeliverySubmission(null, RX, DAY, 28);
    const windowB = prepareDeliverySubmission(null, RX, new Date(DAY.getTime()), 28);
    assert.notEqual(windowA.event.eventId, windowB.event.eventId);

    await Promise.all([
      recordDelivery(memoryAppender(db, true), RX, windowA.event),
      recordDelivery(memoryAppender(db, true), RX, windowB.event),
    ]);

    const log = supplyLog(db);
    assert.equal(log.length, 2);
    assert.deepEqual(
      log.map((entry) => entry.eventId).sort(),
      [windowA.event.eventId, windowB.event.eventId].sort()
    );
    assert.ok(log.every((entry) => entry.quantity === 28));
  });

  it('does not duplicate when one request is replayed with the same ID', async () => {
    const db = new MemoryFirestore();
    seedPrescription(db);
    const appender = memoryAppender(db);
    // First attempt commits but the client never hears back (lost acknowledgement).
    let pending = prepareDeliverySubmission(null, RX, DAY, 28);
    const flaky: SupplyLogAppender = {
      async appendSupplyLogEntries(id, entries) {
        await appender.appendSupplyLogEntries(id, entries);
        throw new Error('network: response lost');
      },
    };
    await assert.rejects(recordDelivery(flaky, RX, pending.event));

    // The user presses Save again with the same values: same event, same ID.
    pending = prepareDeliverySubmission(pending, RX, new Date('2026-12-01'), 28);
    await recordDelivery(appender, RX, pending.event);
    await recordDelivery(appender, RX, pending.event);

    assert.equal(supplyLog(db).length, 1);
    assert.equal(supplyLog(db)[0].eventId, pending.event.eventId);
  });

  it('preserves legacy entries, timestamps, iOS entries and every other field', async () => {
    const db = new MemoryFirestore();
    const legacy = { date: Timestamp.fromDate(new Date('2026-11-10')), quantity: 28 };
    const legacyTwin = { date: Timestamp.fromDate(new Date('2026-11-10')), quantity: 28 };
    const ios = { eventId: 'B1F0C0DE-0000-4000-8000-000000000001', date: Timestamp.fromDate(new Date('2026-11-20')), quantity: 56 };
    const original = seedPrescription(db, [legacy, legacyTwin, ios]);

    const event = prepareDeliverySubmission(null, RX, DAY, 28).event;
    await recordDelivery(memoryAppender(db), RX, event);

    const after = db.get(RX_PATH)!;
    const log = after.supplyLog as Array<Record<string, unknown>>;
    assert.equal(log.length, 4);
    // Existing entries are untouched, in order, including the identical legacy pair.
    assert.ok(firestoreValueEquals(log.slice(0, 3), [legacy, legacyTwin, ios]));
    assert.equal('eventId' in log[0], false);
    assert.ok((log[1].date as Timestamp).isEqual(legacy.date));
    assert.equal(log[3].eventId, event.eventId);
    // No other field changed.
    for (const [key, value] of Object.entries(original)) {
      if (key !== 'supplyLog') assert.ok(firestoreValueEquals(after[key], value), `${key} changed`);
    }
    assert.deepEqual(Object.keys(after).sort(), Object.keys(original).sort());
  });

  it('keeps an entry another client adds between this client opening the form and saving', async () => {
    const db = new MemoryFirestore();
    seedPrescription(db);
    const event = prepareDeliverySubmission(null, RX, DAY, 28).event;
    // iOS logs a delivery while the web form is open.
    db.arrayUnion(RX_PATH, 'supplyLog', [{ eventId: 'ios-evt', date: Timestamp.fromDate(DAY), quantity: 28 }]);
    await recordDelivery(memoryAppender(db), RX, event);
    assert.deepEqual(supplyLog(db).map((e) => e.eventId), ['ios-evt', event.eventId]);
  });

  it('fails when the prescription no longer exists instead of creating it', async () => {
    const db = new MemoryFirestore();
    const event = prepareDeliverySubmission(null, RX, DAY, 28).event;
    await assert.rejects(recordDelivery(memoryAppender(db), RX, event), NotFoundError);
    assert.equal(db.exists(RX_PATH), false);
  });

  it('documents the old bug: read-modify-replace loses a concurrent delivery', async () => {
    const db = new MemoryFirestore();
    seedPrescription(db);
    async function legacyLogDelivery(quantity: number) {
      const current = db.get(RX_PATH)!.supplyLog as unknown[];
      await tick();
      db.update(RX_PATH, { supplyLog: [...current, { date: Timestamp.fromDate(DAY), quantity }] });
    }
    await Promise.all([legacyLogDelivery(28), legacyLogDelivery(28)]);
    assert.equal(supplyLog(db).length, 1, 'the replaced-array approach drops one write');
  });
});

describe('firestore.rules compatibility', () => {
  it('allows supplyLog-only updates without constraining entry keys, so eventId is accepted', () => {
    const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
    assert.match(
      rules,
      /affectedKeys\(\)\.hasOnly\(\['supplyLog'\]\)\s*&& request\.resource\.data\.supplyLog is list\)/
    );
    // No rule inspects individual supplyLog entries (which would need updating for eventId).
    assert.doesNotMatch(rules, /supplyLog\[|supplyLog\.(?!size)\w+\(|eventId/);
  });
});
