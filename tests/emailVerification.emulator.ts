import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import {
  applyActionCode, connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential, updateCurrentUser,
} from 'firebase/auth';
import {
  connectFirestoreEmulator, deleteDoc, disableNetwork, doc, enableNetwork, getDocFromServer, getFirestore,
  setDoc, updateDoc,
} from 'firebase/firestore';
import {
  connectStorageEmulator, deleteObject, getMetadata, getStorage, ref, uploadBytes,
} from 'firebase/storage';
import { emulatorAdmin } from './support/emulatorAdmin.ts';

test('restored sessions, claim refresh, queued edits and Google sign-in', async (t) => {
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:18552');
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:18551');
  assert.equal(process.env.FIREBASE_STORAGE_EMULATOR_HOST, '127.0.0.1:18553');
  const authUrl = 'http://127.0.0.1:18552';
  function client() {
    const app = initializeApp({
      apiKey: 'demo-key', projectId: 'demo-delivery', storageBucket: 'demo-delivery.appspot.com',
    }, crypto.randomUUID());
    t.after(() => deleteApp(app));
    const auth = getAuth(app);
    const db = getFirestore(app);
    const storage = getStorage(app);
    connectAuthEmulator(auth, authUrl);
    connectFirestoreEmulator(db, '127.0.0.1', 18551);
    connectStorageEmulator(storage, '127.0.0.1', 18553);
    return { auth, db, storage };
  }
  const first = client();
  let active = first;
  mock.module('../src/firebase/config.ts', { namedExports: { getFirebaseAuth: () => active.auth } });
  const { createAccountWithEmail, refreshAccountSession } = await import('../src/services/authService.ts');
  const email = `${crypto.randomUUID()}@example.test`;
  const { user, verificationSent } = await createAccountWithEmail(email, crypto.randomUUID());
  assert.equal(verificationSent, true);
  assert.equal(user.emailVerified, false);
  const path = `users/${user.uid}/prescriptions/legacy`;
  const photo = `prescriptions/${user.uid}/legacy/photo.jpg`;
  const upload = (session: typeof first, name = photo) =>
    uploadBytes(ref(session.storage, name), new Uint8Array([1]), { contentType: 'image/jpeg' });
  await setDoc(doc(emulatorAdmin(t), path), { name: 'Existing', notes: 'original' });
  const denied = { code: 'permission-denied' };
  const forbidden = { code: 'storage/unauthorized' };
  await assert.rejects(getDocFromServer(doc(first.db, path)), denied);
  await assert.rejects(upload(first), forbidden);

  // Restore the same credentials in a new client with no prior Firestore cache.
  active = client();
  await updateCurrentUser(active.auth, user);
  const restored = active.auth.currentUser!;
  const legacy = doc(active.db, path);
  await assert.rejects(getDocFromServer(legacy), denied);
  await assert.rejects(updateDoc(legacy, { notes: 'blocked' }), denied);
  assert.equal(await refreshAccountSession(restored), false);

  const response = await fetch(authUrl + '/emulator/v1/projects/demo-delivery/oobCodes');
  const links: { email: string; oobCode: string }[] = (await response.json()).oobCodes;
  const link = links.find(item => item.email === email);
  assert.ok(link);
  await applyActionCode(first.auth, link.oobCode);
  // Applying the link elsewhere does not grant the old token access.
  await assert.rejects(getDocFromServer(legacy), denied);
  await disableNetwork(active.db);
  const queued = updateDoc(legacy, { notes: 'queued edit' });
  assert.equal(await refreshAccountSession(restored), true);
  assert.equal(active.auth.currentUser, restored);
  await enableNetwork(active.db);
  await queued;
  assert.deepEqual((await getDocFromServer(legacy)).data(), { name: 'Existing', notes: 'queued edit' });
  await upload(active);
  await assert.rejects(getMetadata(ref(first.storage, photo)), forbidden);
  await assert.rejects(deleteObject(ref(first.storage, photo)), forbidden);

  const verified = client();
  await updateCurrentUser(verified.auth, restored);
  assert.equal((await getDocFromServer(doc(verified.db, path))).get('notes'), 'queued edit');
  assert.equal((await getMetadata(ref(verified.storage, photo))).size, 1);

  const google = client();
  const credential = GoogleAuthProvider.credential(JSON.stringify({
    sub: crypto.randomUUID(), email: `${crypto.randomUUID()}@example.test`, email_verified: true,
  }));
  const signedIn = await signInWithCredential(google.auth, credential);
  assert.equal(signedIn.user.emailVerified, true);
  const own = doc(google.db, 'users', signedIn.user.uid, 'settings', 'email');
  await setDoc(own, { defaultEmailThresholds: [5] });
  await upload(google, `prescriptions/${signedIn.user.uid}/own/photo.jpg`);
  await assert.rejects(getDocFromServer(doc(google.db, path)), denied);
  await assert.rejects(deleteDoc(doc(google.db, path)), denied);
  await assert.rejects(getMetadata(ref(google.storage, photo)), forbidden);
  await assert.rejects(upload(google), forbidden);
  await assert.rejects(deleteObject(ref(google.storage, photo)), forbidden);
  await deleteObject(ref(verified.storage, photo));
  await deleteDoc(doc(verified.db, path));
});
