// firebase emulators:exec --only firestore --project demo-delivery --config firebase.delivery.json 'node --test --experimental-test-module-mocks tests/categoryCleanup.emulator.ts'
import { mock, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { deleteApp, initializeApp } from 'firebase/app';
import * as firestore from 'firebase/firestore';
import type { Firestore, Transaction } from 'firebase/firestore';

const {
  collection, connectFirestoreEmulator, deleteDoc, doc, getDocFromServer, getDocsFromServer,
  getFirestore, setDoc, Timestamp, updateDoc, writeBatch,
} = firestore;

// The real SDK, with two points where a test can make another client write.
let afterQuery = async () => {};
let beforeCommit = async () => {};
let attempts = 0;
mock.module('firebase/firestore', {
  namedExports: {
    ...firestore,
    getDocsFromServer: async (...args: Parameters<typeof getDocsFromServer>) => {
      const result = await getDocsFromServer(...args);
      await afterQuery();
      return result;
    },
    runTransaction: (db: Firestore, update: (transaction: Transaction) => Promise<unknown>) =>
      firestore.runTransaction(db, async (transaction) => {
        const result = await update(transaction);
        attempts++;
        await beforeCommit();
        return result;
      }),
  },
});
const { emulatorAdmin } = await import('./support/emulatorAdmin.ts');
const { deleteCategoryAndReferences } = await import('../src/services/categoryCleanup.ts');

const day = Timestamp.fromDate(new Date('2026-12-01'));

function client(t: TestContext, owner: string): Firestore {
  const app = initializeApp({ projectId: 'demo-delivery' }, crypto.randomUUID());
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 18551, { mockUserToken: { sub: owner, email_verified: true } });
  return db;
}

function prescription(categoryId?: string) {
  return {
    name: 'Synthetic medicine', packSize: 28, dailyDose: 1, startDate: day, startSupply: 14,
    photoUrls: [], notes: 'keep', emailThresholds: [10, 5], reorderBufferDays: 7, createdAt: day,
    supplyLog: [{ date: day, quantity: 28 }, { date: day, quantity: 28, eventId: 'ios-event' }],
    ...(categoryId && { categoryId }),
  };
}

const rx = (db: Firestore, owner: string, id: string) => doc(db, 'users', owner, 'prescriptions', id);
const cat = (db: Firestore, owner: string, id: string) => doc(db, 'users', owner, 'categories', id);

async function seed(t: TestContext, owner: string, prescriptions: Record<string, string | undefined>) {
  const db = emulatorAdmin(t);
  for (const id of ['cat-a', 'cat-b']) {
    await setDoc(cat(db, owner, id), { name: id, color: '#3B82F6', createdAt: day });
  }
  for (const [id, categoryId] of Object.entries(prescriptions)) {
    await setDoc(rx(db, owner, id), prescription(categoryId));
  }
}

test('clears only the deleted category, for this owner, and keeps every other field', async (t) => {
  const owner = crypto.randomUUID();
  const other = crypto.randomUUID();
  const web = client(t, owner);
  const phone = client(t, owner);
  const otherDb = client(t, other);
  await seed(t, owner, { used1: 'cat-a', used2: 'cat-a', unrelated: 'cat-b', none: undefined });
  await seed(t, other, { used: 'cat-a' });

  assert.equal(await deleteCategoryAndReferences(web, owner, 'cat-a'), 2);

  // A second client reads the server state, as the iPhone app or a refresh would.
  assert.equal((await getDocFromServer(cat(phone, owner, 'cat-a'))).exists(), false);
  assert.equal((await getDocFromServer(cat(phone, owner, 'cat-b'))).exists(), true);
  for (const [id, expected] of Object.entries({
    used1: prescription(), used2: prescription(), unrelated: prescription('cat-b'), none: prescription(),
  })) {
    assert.deepEqual((await getDocFromServer(rx(phone, owner, id))).data(), expected, id);
  }
  assert.deepEqual((await getDocFromServer(rx(otherDb, other, 'used'))).data(), prescription('cat-a'));
  assert.equal((await getDocFromServer(cat(otherDb, other, 'cat-a'))).exists(), true);
});

test('finishes a cleanup that stopped after the category was deleted', async (t) => {
  const owner = crypto.randomUUID();
  const db = client(t, owner);
  await seed(t, owner, { used: 'cat-a' });
  await deleteDoc(cat(db, owner, 'cat-a'));

  assert.equal(await deleteCategoryAndReferences(db, owner, 'cat-a'), 1);
  assert.equal(await deleteCategoryAndReferences(db, owner, 'cat-a'), 0);
  assert.deepEqual((await getDocFromServer(rx(db, owner, 'used'))).data(), prescription());
});

test('clears more prescriptions than fit in one transaction chunk', async (t) => {
  const owner = crypto.randomUUID();
  const db = client(t, owner);
  await seed(t, owner, {});
  const admin = emulatorAdmin(t);
  const batch = writeBatch(admin);
  for (let i = 0; i < 101; i++) batch.set(rx(admin, owner, `rx-${i}`), prescription('cat-a'));
  await batch.commit();

  assert.equal(await deleteCategoryAndReferences(db, owner, 'cat-a'), 101);
  const after = await getDocsFromServer(collection(db, 'users', owner, 'prescriptions'));
  assert.equal(after.size, 101);
  assert.ok(after.docs.every((document) => !('categoryId' in document.data())));
});

test('keeps an assignment that another client changes during the deletion', async (t) => {
  const owner = crypto.randomUUID();
  const web = client(t, owner);
  const phone = client(t, owner);
  await seed(t, owner, {
    afterQuery: 'cat-a', beforeCommit: 'cat-a', removed: 'cat-a', untouched: 'cat-a',
  });
  t.after(() => {
    afterQuery = async () => {};
    beforeCommit = async () => {};
  });
  afterQuery = async () => {
    await updateDoc(rx(phone, owner, 'afterQuery'), { categoryId: 'cat-b' });
    await deleteDoc(rx(phone, owner, 'removed'));
  };
  attempts = 0;
  beforeCommit = async () => {
    if (attempts === 1) await updateDoc(rx(phone, owner, 'beforeCommit'), { categoryId: 'cat-b' });
  };

  assert.equal(await deleteCategoryAndReferences(web, owner, 'cat-a'), 1);

  assert.equal(attempts, 2, 'the transaction must run again after the concurrent write');
  for (const id of ['afterQuery', 'beforeCommit']) {
    assert.deepEqual((await getDocFromServer(rx(phone, owner, id))).data(), prescription('cat-b'), id);
  }
  assert.equal((await getDocFromServer(rx(phone, owner, 'removed'))).exists(), false);
  assert.deepEqual((await getDocFromServer(rx(phone, owner, 'untouched'))).data(), prescription());
});
