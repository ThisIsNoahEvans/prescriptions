import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { emulatorAdmin } from './support/emulatorAdmin';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, type MultiFactorResolver } from 'firebase/auth';
import { connectFirestoreEmulator, doc, getDocFromServer, getFirestore, Timestamp } from 'firebase/firestore';
import { connectStorageEmulator, getStorage, ref, uploadBytes } from 'firebase/storage';
import { JSDOM } from 'jsdom';

const authUrl = 'http://127.0.0.1:18552';

// Seed verified accounts locally so sign-in doesn't require sending a verification email.
async function createAccount(withMfa = false) {
  const email = `${crypto.randomUUID()}@example.test`;
  const password = crypto.randomUUID();
  const response = await fetch(`${authUrl}/identitytoolkit.googleapis.com/v1/accounts:signUp`, {
    method: 'POST',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email, password, emailVerified: true,
      ...(withMfa && { mfaInfo: [{ phoneInfo: '+16505550123' }] }),
    }),
  });
  assert.equal(response.status, 200);
  return { email, password, uid: (await response.json()).localId };
}

test('Firebase web SDK services', async (t) => {
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:18552');
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:18551');
  assert.equal(process.env.FIREBASE_STORAGE_EMULATOR_HOST, '127.0.0.1:18553');
  const app = initializeApp({
    apiKey: 'demo-key',
    projectId: 'demo-delivery',
    storageBucket: 'demo-delivery.appspot.com',
  });
  t.after(() => deleteApp(app));
  const auth = getAuth(app);
  const db = getFirestore(app);
  const storage = getStorage(app);
  connectAuthEmulator(auth, authUrl);
  connectFirestoreEmulator(db, '127.0.0.1', 18551);
  connectStorageEmulator(storage, '127.0.0.1', 18553);
  mock.module('../src/firebase/config.ts', {
    namedExports: {
      getFirebaseAuth: () => auth,
      getFirebaseDb: () => db,
      getFirebaseStorage: () => storage,
    },
  });
  const { signInWithEmail, signOutAuth, reauthenticateWithPassword } = await import('../src/services/authService.ts');
  const { addPrescription, logDelivery, updatePrescriptionDetails, PrescriptionConflict } = await import('../src/services/prescriptionService.ts');
  const { uploadPrescriptionPhoto } = await import('../src/services/storageService.ts');

  await t.test('a signed-in account can add a prescription, log a delivery and upload a photo', async (t) => {
    t.after(signOutAuth);
    const account = await createAccount();
    const { uid, emailVerified } = await signInWithEmail(account.email, account.password);
    assert.equal(uid, account.uid);
    assert.equal(emailVerified, true);

    const date = new Date('2026-01-01');
    const id = await addPrescription(uid, {
      name: 'Test tablets', packSize: 28, dailyDose: 1, startSupply: 0, startDate: Timestamp.fromDate(date),
    });
    const eventId = crypto.randomUUID();
    await logDelivery(uid, id, { eventId, date, quantity: 28 });
    const record = await getDocFromServer(doc(db, 'users', uid, 'prescriptions', id));
    assert.deepEqual(record.get('supplyLog'), [{ eventId, date: Timestamp.fromDate(date), quantity: 28 }]);

    const original = { ...record.data(), id } as import('../src/types').Prescription;
    await updatePrescriptionDetails(uid, original, { ...original, notes: 'New note' });
    await updatePrescriptionDetails(uid, original, { ...original, name: 'Corrected', packSize: 56 });
    await assert.rejects(updatePrescriptionDetails(uid, original, {
      ...original, name: 'Stale', packSize: 14,
    }), PrescriptionConflict);
    assert.deepEqual((await getDocFromServer(record.ref)).data(), {
      ...record.data(), name: 'Corrected', packSize: 56, notes: 'New note',
    });

    const file = new File([new Uint8Array(5_242_879)], 'photo.png', { type: 'image/png' });
    const url = new URL(await uploadPrescriptionPhoto(uid, id, file));
    assert.equal(url.host, process.env.FIREBASE_STORAGE_EMULATOR_HOST);
    const download = await fetch(url);
    assert.equal(download.status, 200);
    assert.equal((await download.arrayBuffer()).byteLength, file.size);

    for (const size of [5_242_880, 5_242_881]) {
      const oversized = new File([new Uint8Array(size)], 'oversized.png', { type: 'image/png' });
      const path = ref(storage, `prescriptions/${uid}/${id}/oversized.png`);
      await assert.rejects(uploadBytes(path, oversized), { code: 'storage/unauthorized' });
    }
  });

  await t.test('verified deletion clears the stored image, prescription, settings and sign-in', async t => {
    const { updatePrescriptionPhotos } = await import('../src/services/prescriptionService.ts');
    const { updateUserSettings } = await import('../src/services/userSettingsService.ts');
    const { deleteAccountAndData } = await import('../src/services/userDataService.ts');
    const { createPhotoSaveAttempt, photoSaveKey } = await import('../src/services/prescriptionPhotoSave');
    const browser = new JSDOM('', { url: 'https://example.test' });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: browser.window });
    t.after(() => {
      Reflect.deleteProperty(globalThis, 'window');
      browser.window.close();
    });
    const admin = emulatorAdmin(t);
    const account = await createAccount();
    const user = await signInWithEmail(account.email, account.password);
    const { uid } = user;
    const id = await addPrescription(uid, {
      name: 'Test tablets', packSize: 28, dailyDose: 1, startSupply: 0, startDate: Timestamp.now(),
    });
    const file = new File(['test image'], 'pack photo.png', { type: 'image/png' });
    const url = new URL(await uploadPrescriptionPhoto(uid, id, file));
    assert.equal(url.host, process.env.FIREBASE_STORAGE_EMULATOR_HOST);
    // Store the usual HTTPS URL shape. All SDK traffic stays on the emulators.
    await updatePrescriptionPhotos(uid, id, [
      `https://firebasestorage.googleapis.com${url.pathname}${url.search}`,
    ]);
    // Interrupt a second save after the first upload, before any link write.
    // The second planned object never reached Storage.
    const pending = createPhotoSaveAttempt(2);
    await addPrescription(uid, {
      name: 'Interrupted save', packSize: 28, dailyDose: 1, startSupply: 0, startDate: Timestamp.now(),
    }, pending.id);
    const key = photoSaveKey(uid);
    browser.window.localStorage.setItem(key, JSON.stringify({ ...pending, recordConfirmed: true }));
    const unlinked = new URL(await uploadPrescriptionPhoto(uid, pending.id, file, pending.objectNames[0]));
    assert.equal(unlinked.host, process.env.FIREBASE_STORAGE_EMULATOR_HOST);
    const interrupted = doc(admin, 'users', uid, 'prescriptions', pending.id);
    assert.deepEqual((await getDocFromServer(interrupted)).get('photoUrls'), []);
    await updateUserSettings(uid, { defaultEmailThresholds: [10] });
    const settings = doc(admin, 'users', uid, 'settings', 'email');
    const prescription = doc(admin, 'users', uid, 'prescriptions', id);
    assert.ok((await getDocFromServer(settings)).exists());
    // An anonymous request can get 403 for a missing object. Check metadata
    // as the emulator admin to distinguish deletion from lost access.
    const metadata = (photo: URL) => fetch(new URL(photo.pathname, 'http://127.0.0.1:18553'), {
      headers: { Authorization: 'Bearer owner' },
    });
    assert.equal((await metadata(url)).status, 200);
    assert.equal((await metadata(unlinked)).status, 200);

    assert.equal(await reauthenticateWithPassword(user, account.password), null);
    await deleteAccountAndData(user);

    assert.equal((await metadata(url)).status, 404);
    assert.equal((await metadata(unlinked)).status, 404);
    assert.equal(browser.window.localStorage.getItem(key), null);
    assert.equal((await getDocFromServer(interrupted)).exists(), false);
    assert.equal((await getDocFromServer(prescription)).exists(), false);
    assert.equal((await getDocFromServer(settings)).exists(), false);
    assert.equal(auth.currentUser, null);
    await assert.rejects(signInWithEmail(account.email, account.password));
  });

  await t.test('an MFA challenge supplies a resolver without signing the user in', async () => {
    // The Auth emulator supports phone factors only. The app uses TOTP in production.
    const protectedAccount = await createAccount(true);
    await assert.rejects(
      signInWithEmail(protectedAccount.email, protectedAccount.password),
      (error: { code: string; resolver: MultiFactorResolver }) => {
        assert.equal(error.code, 'auth/multi-factor-auth-required');
        assert.ok(error.resolver.hints[0].uid);
        assert.equal(typeof error.resolver.resolveSignIn, 'function');
        return true;
      },
    );
    assert.equal(auth.currentUser, null);
  });

  await t.test('a journaled photo save creates one record and links the Storage objects', async (t) => {
    t.after(signOutAuth);
    const browser = new JSDOM('', { url: 'https://example.test' });
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: browser.window });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { locks: { request: async (_key: string, action: () => Promise<unknown>) => action() } },
    });
    t.after(() => {
      Reflect.deleteProperty(globalThis, 'window');
      Object.defineProperty(globalThis, 'navigator', originalNavigator);
      browser.window.close();
    });

    const account = await createAccount();
    const { uid } = await signInWithEmail(account.email, account.password);
    const { createPhotoSaveAttempt, savePrescriptionWithPhotos } = await import('../src/services/prescriptionPhotoSave');
    const attempt = createPhotoSaveAttempt(2);
    const draft = { name: 'Test tablets', packSize: 28, dailyDose: 1, startSupply: 0, startDate: Timestamp.now() };
    const files = ['one.png', 'two.png'].map((name) => new File(['image'], name, { type: 'image/png' }));
    assert.equal(await savePrescriptionWithPhotos(uid, draft, attempt, files), 'saved');
    assert.equal(await savePrescriptionWithPhotos(uid, draft, attempt, files), 'saved');
    const saved = await getDocFromServer(doc(db, 'users', uid, 'prescriptions', attempt.id));
    const urls: string[] = saved.get('photoUrls');
    assert.equal(urls.length, 2);
    for (const url of urls) {
      assert.equal(new URL(url).host, process.env.FIREBASE_STORAGE_EMULATOR_HOST);
      assert.equal(await (await fetch(url)).text(), 'image');
    }
    assert.equal(browser.window.localStorage.length, 0);
  });
});
