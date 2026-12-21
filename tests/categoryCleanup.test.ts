// Tests for #57: removing a category clears its references without overwriting newer assignments.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Timestamp } from 'firebase/firestore';
import {
  deleteCategoryAndClearReferences,
  resolveCategory,
  type CategoryDeletionStore,
} from '../src/services/categoryCleanup.ts';
import type { Category } from '../src/types.ts';
import { DELETE_FIELD, MemoryFirestore, firestoreValueEquals } from './support/memoryFirestore.ts';

const OWNER = 'synthetic-owner';
const OTHER_OWNER = 'synthetic-other-owner';
const rxPath = (owner: string, id: string) => `users/${owner}/prescriptions/${id}`;
const catPath = (owner: string, id: string) => `users/${owner}/categories/${id}`;

interface Spy {
  transactions: number;
  deletedCategories: string[];
}

/** Same contract as the Firestore adapter in categoryService.ts, scoped to one owner. */
function memoryStore(db: MemoryFirestore, owner: string, spy: Spy = { transactions: 0, deletedCategories: [] }) {
  const store: CategoryDeletionStore = {
    async deleteCategoryDoc(categoryId) {
      spy.deletedCategories.push(categoryId);
      db.delete(catPath(owner, categoryId));
    },
    async findPrescriptionIdsWithCategory(categoryId) {
      return db
        .whereEquals(`users/${owner}/prescriptions`, 'categoryId', categoryId)
        .map((path) => path.split('/').pop()!);
    },
    runTransaction(fn) {
      spy.transactions++;
      return db.runTransaction((tx) =>
        fn({
          async readCategoryId(id) {
            const snapshot = await tx.get(rxPath(owner, id));
            return { exists: snapshot.exists, categoryId: snapshot.data?.categoryId };
          },
          clearCategoryId(id) {
            tx.update(rxPath(owner, id), { categoryId: DELETE_FIELD });
          },
        })
      );
    },
  };
  return { store, spy };
}

function prescription(categoryId?: string, extra: Record<string, unknown> = {}) {
  return {
    name: 'Synthetic medicine',
    packSize: 28,
    dailyDose: 1,
    startDate: Timestamp.fromDate(new Date('2026-11-01')),
    startSupply: 14,
    supplyLog: [{ eventId: 'evt-1', date: Timestamp.fromDate(new Date('2026-11-10')), quantity: 28 }],
    photoUrls: [],
    createdAt: Timestamp.fromMillis(1_790_000_000_000),
    notes: 'synthetic',
    ...(categoryId ? { categoryId } : {}),
    ...extra,
  };
}

function seed() {
  const db = new MemoryFirestore();
  for (const id of ['cat-a', 'cat-b']) {
    db.set(catPath(OWNER, id), { name: id, color: '#3B82F6', createdAt: Timestamp.fromMillis(1) });
  }
  db.set(catPath(OTHER_OWNER, 'cat-a'), { name: 'other', color: '#000000', createdAt: Timestamp.fromMillis(1) });
  db.set(rxPath(OWNER, 'rx-a1'), prescription('cat-a'));
  db.set(rxPath(OWNER, 'rx-a2'), prescription('cat-a', { emailThresholds: [10, 5], reorderBufferDays: 3 }));
  db.set(rxPath(OWNER, 'rx-b'), prescription('cat-b'));
  db.set(rxPath(OWNER, 'rx-none'), prescription());
  // Another owner using the same category ID must never be touched.
  db.set(rxPath(OTHER_OWNER, 'rx-x'), prescription('cat-a'));
  return db;
}

describe('deleteCategoryAndClearReferences', () => {
  it('removes an in-use category and leaves prescriptions and unrelated assignments intact', async () => {
    const db = seed();
    const before = db.get(rxPath(OWNER, 'rx-a2'))!;
    const { store } = memoryStore(db, OWNER);

    const result = await deleteCategoryAndClearReferences(store, 'cat-a');

    assert.deepEqual(result, { cleared: 2, skipped: 0 });
    assert.equal(db.exists(catPath(OWNER, 'cat-a')), false);
    assert.equal(db.exists(catPath(OWNER, 'cat-b')), true);
    for (const id of ['rx-a1', 'rx-a2']) {
      assert.equal(db.exists(rxPath(OWNER, id)), true, `${id} must not be deleted`);
      assert.equal('categoryId' in db.get(rxPath(OWNER, id))!, false);
    }
    // Every other field of a cleared prescription is unchanged.
    const after = db.get(rxPath(OWNER, 'rx-a2'))!;
    const { categoryId: _removed, ...rest } = before;
    assert.equal(_removed, 'cat-a');
    assert.ok(firestoreValueEquals(after, rest));
    // Unrelated assignments and other owners are untouched.
    assert.equal(db.get(rxPath(OWNER, 'rx-b'))!.categoryId, 'cat-b');
    assert.equal('categoryId' in db.get(rxPath(OWNER, 'rx-none'))!, false);
    assert.equal(db.get(rxPath(OTHER_OWNER, 'rx-x'))!.categoryId, 'cat-a');
    assert.equal(db.exists(catPath(OTHER_OWNER, 'cat-a')), true);
  });

  it('leaves no reference behind after a refresh, so every client reads the field as absent', async () => {
    const db = seed();
    const { store } = memoryStore(db, OWNER);
    await deleteCategoryAndClearReferences(store, 'cat-a');
    // A fresh query (web reload, or the iPhone client re-reading) finds nothing.
    assert.deepEqual(await store.findPrescriptionIdsWithCategory('cat-a'), []);
    // iOS reads `data["categoryId"] as? String`; the field is deleted, not set to "" or null.
    for (const id of ['rx-a1', 'rx-a2']) {
      assert.equal(db.get(rxPath(OWNER, id))!.categoryId, undefined);
    }
  });

  it('preserves an assignment changed during deletion (transaction retries and re-reads)', async () => {
    const db = seed();
    const { store } = memoryStore(db, OWNER);
    // Another client reassigns rx-a1 after the cleanup transaction has read it.
    db.beforeNextCommit = () => db.update(rxPath(OWNER, 'rx-a1'), { categoryId: 'cat-b' });

    const result = await deleteCategoryAndClearReferences(store, 'cat-a');

    assert.equal(db.transactionRetries, 1);
    assert.deepEqual(result, { cleared: 1, skipped: 1 });
    assert.equal(db.get(rxPath(OWNER, 'rx-a1'))!.categoryId, 'cat-b');
    assert.equal('categoryId' in db.get(rxPath(OWNER, 'rx-a2'))!, false);
  });

  it('preserves an assignment changed between the query and the transaction', async () => {
    const db = seed();
    const { store: base } = memoryStore(db, OWNER);
    const store: CategoryDeletionStore = {
      ...base,
      async findPrescriptionIdsWithCategory(categoryId) {
        const ids = await base.findPrescriptionIdsWithCategory(categoryId);
        db.update(rxPath(OWNER, 'rx-a2'), { categoryId: 'cat-b' }); // stale query result now
        db.delete(rxPath(OWNER, 'rx-a1')); // and one matching prescription is deleted
        return ids;
      },
    };

    const result = await deleteCategoryAndClearReferences(store, 'cat-a');

    assert.deepEqual(result, { cleared: 0, skipped: 2 });
    assert.equal(db.get(rxPath(OWNER, 'rx-a2'))!.categoryId, 'cat-b');
    assert.equal(db.exists(rxPath(OWNER, 'rx-a1')), false, 'a deleted prescription must not be recreated');
  });

  it('keeps a prescription cleared or deleted concurrently as it is', async () => {
    const db = seed();
    const { store } = memoryStore(db, OWNER);
    db.beforeNextCommit = () => {
      db.update(rxPath(OWNER, 'rx-a1'), { categoryId: DELETE_FIELD });
      db.delete(rxPath(OWNER, 'rx-a2'));
    };
    const result = await deleteCategoryAndClearReferences(store, 'cat-a');
    assert.deepEqual(result, { cleared: 0, skipped: 2 });
    assert.equal('categoryId' in db.get(rxPath(OWNER, 'rx-a1'))!, false);
    assert.equal(db.exists(rxPath(OWNER, 'rx-a2')), false);
  });

  it('deletes the category before clearing, so no new reference can point at a live category mid-cleanup', async () => {
    const db = seed();
    const order: string[] = [];
    const { store: base } = memoryStore(db, OWNER);
    const store: CategoryDeletionStore = {
      deleteCategoryDoc: async (id) => { order.push('delete'); await base.deleteCategoryDoc(id); },
      findPrescriptionIdsWithCategory: async (id) => { order.push('find'); return base.findPrescriptionIdsWithCategory(id); },
      runTransaction: (fn) => { order.push('transaction'); return base.runTransaction(fn); },
    };
    await deleteCategoryAndClearReferences(store, 'cat-a');
    assert.deepEqual(order, ['delete', 'find', 'transaction']);
  });

  it('clears large sets in bounded transactions', async () => {
    const db = new MemoryFirestore();
    for (let i = 0; i < 250; i++) db.set(rxPath(OWNER, `rx-${i}`), prescription('cat-a'));
    db.set(rxPath(OWNER, 'rx-keep'), prescription('cat-b'));
    const { store, spy } = memoryStore(db, OWNER);

    const result = await deleteCategoryAndClearReferences(store, 'cat-a', 100);

    assert.equal(spy.transactions, 3);
    assert.deepEqual(result, { cleared: 250, skipped: 0 });
    assert.deepEqual(await store.findPrescriptionIdsWithCategory('cat-a'), []);
    assert.equal(db.get(rxPath(OWNER, 'rx-keep'))!.categoryId, 'cat-b');
  });

  it('is safe to run again, including after the category document is already gone', async () => {
    const db = seed();
    db.delete(catPath(OWNER, 'cat-a')); // an earlier attempt deleted it, then failed
    const { store, spy } = memoryStore(db, OWNER);
    assert.deepEqual(await deleteCategoryAndClearReferences(store, 'cat-a'), { cleared: 2, skipped: 0 });
    assert.deepEqual(await deleteCategoryAndClearReferences(store, 'cat-a'), { cleared: 0, skipped: 0 });
    assert.equal(spy.transactions, 1, 'nothing to clear means no transaction');
  });

  it('surfaces a transaction that keeps failing instead of reporting success', async () => {
    const db = seed();
    db.maxTransactionAttempts = 1;
    const { store } = memoryStore(db, OWNER);
    db.beforeNextCommit = () => db.update(rxPath(OWNER, 'rx-a1'), { notes: 'edited elsewhere' });
    await assert.rejects(deleteCategoryAndClearReferences(store, 'cat-a'), /too many attempts/);
    assert.equal(db.get(rxPath(OWNER, 'rx-a1'))!.categoryId, 'cat-a', 'nothing half-written');
    assert.equal(db.get(rxPath(OWNER, 'rx-a2'))!.categoryId, 'cat-a');
  });

  it('rejects an empty category ID or chunk size before touching data', async () => {
    const db = seed();
    const { store, spy } = memoryStore(db, OWNER);
    await assert.rejects(deleteCategoryAndClearReferences(store, ''));
    await assert.rejects(deleteCategoryAndClearReferences(store, 'cat-a', 0));
    assert.deepEqual(spy.deletedCategories, []);
  });
});

describe('resolveCategory (UI treats missing categories as uncategorised)', () => {
  const categories: Category[] = [
    { id: 'cat-b', name: 'Morning', color: '#10B981', createdAt: Timestamp.fromMillis(1) },
  ];

  it('returns the category for a live ID', () => {
    assert.equal(resolveCategory(categories, 'cat-b')?.name, 'Morning');
  });

  it('returns undefined for a deleted, legacy, empty or absent ID', () => {
    for (const id of ['cat-deleted', '', undefined, null]) {
      assert.equal(resolveCategory(categories, id), undefined);
    }
    assert.equal(resolveCategory([], 'cat-b'), undefined);
  });
});

describe('firestore.rules compatibility', () => {
  it('allows an update that removes only categoryId', () => {
    const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
    assert.match(
      rules,
      /affectedKeys\(\)\.hasOnly\(\['categoryId'\]\)\s*&& \(!\('categoryId' in request\.resource\.data\) \|\| request\.resource\.data\.categoryId is string\)\)/
    );
  });
});
