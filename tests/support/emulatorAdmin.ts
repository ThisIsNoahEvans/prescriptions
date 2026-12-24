import type { TestContext } from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, getFirestore, type Firestore } from 'firebase/firestore';

/**
 * A local emulator client that skips the rules, for seeding records with
 * history. Rules only let clients create a prescription with an empty log.
 */
export function emulatorAdmin(t: TestContext): Firestore {
  const app = initializeApp({ projectId: 'demo-delivery' }, crypto.randomUUID());
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 18551, { mockUserToken: 'owner' });
  return db;
}
