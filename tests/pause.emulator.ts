import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, doc, getDocFromServer, getFirestore, Timestamp } from 'firebase/firestore';

test('pause and resume preserve the prescription and reject stale writes', async (t) => {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:18551');
  const uid = crypto.randomUUID();
  const app = initializeApp({ projectId: 'demo-delivery' }, uid);
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 18551, { mockUserToken: { sub: uid, email_verified: true } });
  mock.module('../src/firebase/config.ts', {
    namedExports: {
      getFirebaseDb: () => db,
      getFirebaseStorage: () => assert.fail('Changing tracking must leave stored photos alone'),
    },
  });
  const { addPrescription, logDelivery, togglePrescriptionPause } = await import('../src/services/prescriptionService.ts');
  const date = new Date(2026, 2, 29, 20);
  const day = Timestamp.fromDate(new Date('2026-03-29'));
  const id = await addPrescription(uid, {
    name: 'Test pack', startSupply: 21, dailyDose: 1, packSize: 28, startDate: day,
    notes: 'Keep', photoUrls: ['https://example.test/pack.png'], emailThresholds: [5],
    medicationReminder: { enabled: true, times: ['10:00'] },
  });
  await logDelivery(uid, id, { eventId: crypto.randomUUID(), date, quantity: 28 });
  const ref = doc(db, 'users', uid, 'prescriptions', id);
  const read = async () => (await getDocFromServer(ref)).data()!;
  const original = await read();
  await togglePrescriptionPause(uid, { id }, date);
  assert.deepEqual(await read(), { ...original, pauseLog: [day] });
  await togglePrescriptionPause(uid, { id, pauseLog: [day] }, date);
  await assert.rejects(togglePrescriptionPause(uid, { id }, date), { code: 'permission-denied' });
  assert.deepEqual(await read(), { ...original, pauseLog: [day, day] });
});
