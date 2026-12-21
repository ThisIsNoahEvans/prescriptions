import type { Category } from '../types';

/** The reads and writes one cleanup transaction may make. */
export interface CategoryCleanupTransaction {
  /** Reads a prescription's current categoryId inside the transaction. */
  readCategoryId(prescriptionId: string): Promise<{ exists: boolean; categoryId: unknown }>;
  /** Removes the categoryId field. Only call after reading the same prescription. */
  clearCategoryId(prescriptionId: string): void;
}

/** Storage operations scoped to one owner's categories and prescriptions. */
export interface CategoryDeletionStore {
  deleteCategoryDoc(categoryId: string): Promise<void>;
  /** IDs of the owner's prescriptions whose categoryId equals the given ID, from the server. */
  findPrescriptionIdsWithCategory(categoryId: string): Promise<string[]>;
  /**
   * Runs `fn` atomically. If a document it read changes before commit, the store
   * re-runs `fn` against the new data (Firestore's optimistic transactions).
   */
  runTransaction<T>(fn: (tx: CategoryCleanupTransaction) => Promise<T>): Promise<T>;
}

export interface CategoryDeletionResult {
  /** References that pointed at the category and were removed. */
  cleared: number;
  /** Matches that had changed (reassigned, cleared or deleted) by commit time, left alone. */
  skipped: number;
}

/** Well under Firestore's 500-write transaction limit, to keep contention low. */
export const CATEGORY_CLEANUP_CHUNK_SIZE = 100;

/**
 * Deletes a category, then clears `categoryId` on the owner's prescriptions that
 * still point at it.
 *
 * The category is deleted first, matching the iOS client: its assignment
 * transaction checks the category exists, so nothing can attach the deleted ID
 * while the references are being cleared. Each chunk of references is cleared in
 * a transaction that re-reads every prescription and only clears a categoryId
 * that still equals the deleted ID, so an assignment changed concurrently is kept.
 * Safe to run again: a second run finds nothing to clear.
 */
export async function deleteCategoryAndClearReferences(
  store: CategoryDeletionStore,
  categoryId: string,
  chunkSize = CATEGORY_CLEANUP_CHUNK_SIZE
): Promise<CategoryDeletionResult> {
  if (!categoryId) {
    throw new Error('Category ID is required.');
  }
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new Error('Chunk size must be a positive integer.');
  }

  await store.deleteCategoryDoc(categoryId);

  const prescriptionIds = [...new Set(await store.findPrescriptionIdsWithCategory(categoryId))];
  const result: CategoryDeletionResult = { cleared: 0, skipped: 0 };

  for (let start = 0; start < prescriptionIds.length; start += chunkSize) {
    const chunk = prescriptionIds.slice(start, start + chunkSize);
    const chunkResult = await store.runTransaction(async (tx) => {
      // Firestore transactions need every read before any write.
      const current = await Promise.all(chunk.map((id) => tx.readCategoryId(id)));
      let cleared = 0;
      current.forEach((snapshot, index) => {
        if (snapshot.exists && snapshot.categoryId === categoryId) {
          tx.clearCategoryId(chunk[index]);
          cleared++;
        }
      });
      return { cleared, skipped: chunk.length - cleared };
    });
    result.cleared += chunkResult.cleared;
    result.skipped += chunkResult.skipped;
  }

  return result;
}

/**
 * The category a prescription belongs to, or undefined when it has none or its
 * ID points at a category that no longer exists (treated as uncategorised).
 */
export function resolveCategory(
  categories: readonly Category[],
  categoryId: string | undefined | null
): Category | undefined {
  if (!categoryId) return undefined;
  return categories.find((category) => category.id === categoryId);
}
