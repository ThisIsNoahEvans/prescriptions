// firebase emulators:exec --only firestore --project demo-delivery --config firebase.delivery.json 'node --import ./tests/support/resolve-ts.mjs --test tests/deliveryLog.emulator.ts'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteApp, initializeApp } from 'firebase/app';
import {
  connectFirestoreEmulator, disableNetwork, doc, enableNetwork, getDocFromServer, getFirestore, setDoc, Timestamp,
} from 'firebase/firestore';
import {
  DeliveryChangedError, prepareDeliverySubmission, recordCorrection, recordDelivery, toSupplyLogEntry,
} from '../src/services/deliveryLog.ts';
import { currentDeliveries } from '../src/utils/deliveryCorrections.ts';
import { emulatorAdmin } from './support/emulatorAdmin.ts';
import { saveDeliveryBatch } from '../src/services/deliveryBatch.ts';

test('concurrent deliveries and retries preserve existing prescription data', async (t) => {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:18551');
  const id = crypto.randomUUID();
  function client(name: string) {
    const app = initializeApp({ projectId: 'demo-delivery' }, name);
    t.after(() => deleteApp(app));
    const db = getFirestore(app);
    connectFirestoreEmulator(db, '127.0.0.1', 18551, {
      mockUserToken: { sub: 'synthetic-owner', email_verified: true },
    });
    return doc(db, 'users', 'synthetic-owner', 'prescriptions', id);
  }

  const a = client('a');
  const b = client('b');
  const day = new Date('2026-12-01');
  const legacy = { date: Timestamp.fromDate(day), quantity: 28 };
  const ios = { ...legacy, eventId: 'ios-event' };
  const original = {
    name: 'Synthetic medicine', packSize: 28, dailyDose: 1, startDate: legacy.date,
    startSupply: 14, photoUrls: [], categoryId: 'cat-a', notes: 'keep',
    emailThresholds: [10, 5], reorderBufferDays: 7, createdAt: legacy.date,
    supplyLog: [legacy, legacy, ios],
  };
  await setDoc(doc(emulatorAdmin(t), a.path), original);
  const first = prepareDeliverySubmission(null, id, day, 28);
  const second = prepareDeliverySubmission(null, id, day, 28);
  await Promise.all([recordDelivery(a, first.event), recordDelivery(b, second.event)]);

  // Check before retrying so that a replay cannot hide a lost concurrent write.
  const after = (await getDocFromServer(b)).data()!;
  assert.deepEqual({ ...after, supplyLog: after.supplyLog.slice(0, 3) }, original);
  assert.deepEqual(new Set(after.supplyLog.slice(3)), new Set([
    toSupplyLogEntry(first.event), toSupplyLogEntry(second.event),
  ]));
  assert.equal(after.supplyLog.length, 5);

  const retry = prepareDeliverySubmission(first, id, new Date(day), 28);
  await recordDelivery(b, retry.event);
  assert.deepEqual((await getDocFromServer(a)).data(), after);
  // A disconnected write should resume without a second submission.
  const offline = prepareDeliverySubmission(null, id, day, 14);
  await disableNetwork(a.firestore);
  const pending = recordDelivery(a, offline.event);
  assert.deepEqual((await getDocFromServer(b)).data(), after);
  await enableNetwork(a.firestore);
  await pending;
  assert.deepEqual((await getDocFromServer(b)).data()!.supplyLog, [
    ...after.supplyLog, toSupplyLogEntry(offline.event),
  ]);

  const missing = doc(a.parent);
  await assert.rejects(recordDelivery(missing, first.event), (error: { code: string }) =>
    error.code === 'permission-denied' || error.code === 'not-found'
  );
  assert.equal((await getDocFromServer(missing)).exists(), false);
});

test('corrections keep the log, reject stale edits and tolerate retries', async (t) => {
  const app = initializeApp({ projectId: 'demo-delivery' }, 'corrections');
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 18551, { mockUserToken: { sub: 'synthetic-owner', email_verified: true } });
  const ref = doc(db, 'users', 'synthetic-owner', 'prescriptions', crypto.randomUUID());
  const day = (iso: string) => Timestamp.fromDate(new Date(iso));
  const legacy = { date: day('2026-12-01'), quantity: 280 };
  const original = {
    name: 'Synthetic medicine', packSize: 28, dailyDose: 1, startDate: legacy.date, startSupply: 14,
    photoUrls: [], createdAt: legacy.date, supplyLog: [legacy, legacy],
  };
  await setDoc(doc(emulatorAdmin(t), ref.path), original);
  const read = async () => (await getDocFromServer(ref)).data()!;

  const fixed = { date: day('2026-12-02'), quantity: 28 };
  await recordCorrection(ref, 'legacy-1', legacy, fixed);
  await recordCorrection(ref, 'legacy-1', legacy, fixed); // A retry after a lost response.
  let data = await read();
  assert.deepEqual(data.supplyLog, original.supplyLog);
  assert.equal(data.supplyCorrections.length, 1);

  const stale = recordCorrection(ref, 'legacy-1', legacy, { ...legacy, quantity: 0 });
  await assert.rejects(stale, DeliveryChangedError);
  await assert.rejects(recordCorrection(ref, 'missing', legacy, fixed), DeliveryChangedError);
  await assert.rejects(recordCorrection(ref, 'legacy-1', fixed, { ...fixed, quantity: 1.5 }));

  // Two devices change the same delivery at once: exactly one succeeds.
  const results = await Promise.allSettled([
    recordCorrection(ref, 'legacy-1', fixed, { ...fixed, quantity: 0 }),
    recordCorrection(ref, 'legacy-1', fixed, { ...fixed, quantity: 14 }),
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);

  // Undo a delivery that has just been logged.
  const { event } = prepareDeliverySubmission(null, ref.id, new Date('2026-12-05'), 28);
  await recordDelivery(ref, event);
  const logged = toSupplyLogEntry(event);
  await recordCorrection(ref, event.eventId, logged, { ...logged, quantity: 0 });
  data = await read();
  assert.equal(data.supplyLog.length, 3);
  assert.equal(data.supplyCorrections.length, 3);
  assert.deepEqual(currentDeliveries(data.supplyLog, data.supplyCorrections).some(({ id }) => id === event.eventId), false);
});

test('a pharmacy collection appends one delivery per prescription under the owner rules', async (t) => {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:18551');
  const app = initializeApp({ projectId: 'demo-delivery' }, 'pharmacy');
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 18551, { mockUserToken: { sub: 'synthetic-owner', email_verified: true } });
  const ref = (id: string) => doc(db, 'users', 'synthetic-owner', 'prescriptions', id);
  const day = new Date('2026-12-01');
  const date = Timestamp.fromDate(day);
  const items = [28, 14].map((quantity) => {
    const prescriptionId = crypto.randomUUID();
    const { event } = prepareDeliverySubmission(null, prescriptionId, day, quantity);
    return { prescriptionId, name: 'Test medicine', event, saved: false };
  });
  for (const item of items) {
    await setDoc(ref(item.prescriptionId), {
      name: item.name, packSize: 28, dailyDose: 1, startDate: date, startSupply: 14,
      photoUrls: [], createdAt: date, supplyLog: [],
    });
  }
  const save = () => saveDeliveryBatch(items, (id, event) => recordDelivery(ref(id), event));
  assert.ok((await save()).every(item => item.saved));
  // Replay the original request as if the server acknowledgement was lost.
  assert.ok((await save()).every(item => item.saved));
  for (const item of items) {
    const snapshot = await getDocFromServer(ref(item.prescriptionId));
    assert.deepEqual(snapshot.get('supplyLog'), [toSupplyLogEntry(item.event)]);
  }
});
