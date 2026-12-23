import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  type Firestore,
  getDocsFromServer,
  query,
  runTransaction,
  where,
} from 'firebase/firestore';

/** Prescriptions cleared per transaction. Small, so an edit elsewhere retries little work. */
const CHUNK_SIZE = 100;

/**
 * Deletes a category, then removes `categoryId` from the owner's prescriptions
 * that still point at it. Returns how many prescriptions were cleared.
 *
 * The category goes first, as in the iOS client (`ios/Cloud/FirebaseBackend.swift`):
 * its assignment transaction checks that the category exists, so it cannot attach
 * the deleted ID during the cleanup. Each transaction reads the prescriptions again
 * and leaves any that were reassigned or deleted in the meantime.
 *
 * If the cleanup fails part way, running it again finishes the job.
 */
export async function deleteCategoryAndReferences(
  db: Firestore,
  userId: string,
  categoryId: string
): Promise<number> {
  await deleteDoc(doc(db, 'users', userId, 'categories', categoryId));

  // Read from the server: the local cache can miss another client's assignments.
  const linked = await getDocsFromServer(
    query(collection(db, 'users', userId, 'prescriptions'), where('categoryId', '==', categoryId))
  );
  const refs = linked.docs.map((prescription) => prescription.ref);

  let cleared = 0;
  for (let start = 0; start < refs.length; start += CHUNK_SIZE) {
    const chunk = refs.slice(start, start + CHUNK_SIZE);
    cleared += await runTransaction(db, async (transaction) => {
      const current = await Promise.all(chunk.map((ref) => transaction.get(ref)));
      const stale = current.filter((prescription) => prescription.get('categoryId') === categoryId);
      stale.forEach(({ ref }) => transaction.update(ref, { categoryId: deleteField() }));
      return stale.length;
    });
  }
  return cleared;
}
