import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { clearUnverifiedPrescriptions } from '../src/unverifiedCleanup.ts';

test('only the recently authenticated unverified owner can clear their own data', async (t) => {
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:18552');
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:18551');
  assert.equal(process.env.FIREBASE_STORAGE_EMULATOR_HOST, '127.0.0.1:18553');
  const app = initializeApp({ projectId: 'demo-delivery', storageBucket: 'demo-delivery.appspot.com' });
  t.after(() => deleteApp(app));
  const email = `${crypto.randomUUID()}@example.test`;
  const { uid } = await getAuth().createUser({ email, password: crypto.randomUUID() });
  const db = getFirestore('prescriptions');
  const photos = getStorage().bucket();
  const refs = ['prescriptions', 'categories', 'settings', 'doseLogs'].map(name =>
    db.doc(`users/${uid}/${name}/fixture`));
  const other = db.doc(`users/${uid}2/prescriptions/fixture`);
  for (const ref of [...refs, other]) await ref.set({ fixture: true });
  const photo = photos.file(`prescriptions/${uid}/rx/photo.jpg`);
  const sibling = photos.file(`prescriptions/${uid}2/rx/photo.jpg`);
  for (const file of [photo, sibling]) await file.save('fixture', { resumable: false });

  const token = {
    auth_time: Math.floor(Date.now() / 1000), email_verified: false, email,
    firebase: { sign_in_provider: 'password' },
  };
  const run = (auth: unknown, confirmUid = uid) =>
    clearUnverifiedPrescriptions.run({ auth, data: { confirmUid } } as Parameters<typeof clearUnverifiedPrescriptions.run>[0]);
  await assert.rejects(run(undefined), { code: 'unauthenticated' });
  await assert.rejects(run({ uid, token }, uid + '2'), { code: 'permission-denied' });
  await assert.rejects(run({ uid, token: { ...token, auth_time: 0 } }), { code: 'permission-denied' });
  await assert.rejects(run({ uid, token: { ...token, email_verified: true } }), { code: 'permission-denied' });
  await getAuth().updateUser(uid, { emailVerified: true });
  await assert.rejects(run({ uid, token }), { code: 'failed-precondition' });
  assert.equal((await photo.exists())[0], true);
  for (const ref of refs) assert.ok((await ref.get()).exists);

  await getAuth().updateUser(uid, { emailVerified: false });
  token.auth_time = Math.floor(Date.now() / 1000);
  assert.deepEqual(await run({ uid, token }), { cleared: true });
  assert.deepEqual(await run({ uid, token }), { cleared: true });
  for (const ref of refs) assert.equal((await ref.get()).exists, false);
  assert.equal((await photo.exists())[0], false);
  assert.ok((await other.get()).exists);
  assert.equal((await sibling.exists())[0], true);
  assert.equal((await getAuth().getUser(uid)).uid, uid);
});
