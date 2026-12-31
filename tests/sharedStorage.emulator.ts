import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import {
  connectStorageEmulator, deleteObject, getMetadata, getStorage, ref, uploadBytes,
} from 'firebase/storage';

test('the shared bucket separates tracker photos, travel photos and public shares', async t => {
  assert.equal(process.env.FIREBASE_STORAGE_EMULATOR_HOST, '127.0.0.1:18553');
  function client(mockUserToken?: { sub: string; email_verified: boolean } | 'owner') {
    const app = initializeApp({
      projectId: 'demo-delivery', storageBucket: 'demo-delivery.appspot.com',
    }, crypto.randomUUID());
    t.after(() => deleteApp(app));
    const storage = getStorage(app);
    connectStorageEmulator(storage, '127.0.0.1', 18553, { mockUserToken });
    return (path: string) => ref(storage, path);
  }

  const uid = crypto.randomUUID();
  const verified = client({ sub: uid, email_verified: true });
  const unverified = client({ sub: uid, email_verified: false });
  const other = client({ sub: crypto.randomUUID(), email_verified: true });
  const anonymous = client();
  const seed = client('owner');
  const denied = { code: 'storage/unauthorized' };
  const upload = (file: ReturnType<typeof verified>, contentType = 'image/jpeg', size = 1) =>
    uploadBytes(file, new Uint8Array(size), { contentType });

  const prescription = `prescriptions/${uid}/rx/photo.jpg`;
  await assert.rejects(upload(verified(prescription), 'text/plain'), denied);
  await upload(verified(prescription));
  await assert.rejects(upload(verified(prescription), 'text/plain'), denied);
  for (const outsider of [unverified, other, anonymous]) {
    await assert.rejects(getMetadata(outsider(prescription)), denied);
    await assert.rejects(upload(outsider(prescription)), denied);
    await assert.rejects(deleteObject(outsider(prescription)), denied);
  }
  assert.equal((await getMetadata(verified(prescription))).contentType, 'image/jpeg');
  await deleteObject(verified(prescription));

  // TravelMapper requires ownership but does not require email verification.
  const travel = `users/${uid}/photos/trip_1.jpg`;
  await upload(unverified(travel));
  await getMetadata(unverified(travel));
  await assert.rejects(upload(verified(travel), 'image/png'), denied);
  await assert.rejects(upload(verified(travel), 'image/jpeg', 2 * 1024 * 1024), denied);
  await assert.rejects(getMetadata(other(travel)), denied);
  await assert.rejects(upload(other(travel)), denied);
  await assert.rejects(deleteObject(other(travel)), denied);
  await deleteObject(unverified(travel));

  const id = uid.replaceAll('-', '');
  for (const path of [`shares/${id}/trip.jpg`, `passports/${id}/profile.jpg`]) {
    await upload(seed(path));
    await getMetadata(anonymous(path));
    await assert.rejects(upload(anonymous(path)), denied);
    await assert.rejects(deleteObject(anonymous(path)), denied);
  }

  const unknown = `unmatched/${uid}/photo.jpg`;
  await upload(seed(unknown));
  await assert.rejects(getMetadata(verified(unknown)), denied);
  await assert.rejects(upload(verified(unknown)), denied);
  await assert.rejects(deleteObject(verified(unknown)), denied);
});
