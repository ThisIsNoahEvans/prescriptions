import {
  collection,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  Timestamp,
  QuerySnapshot,
  DocumentData,
  where,
  getDocsFromServer,
  runTransaction,
  deleteField,
} from 'firebase/firestore';
import { getFirebaseDb } from '../firebase/config';
import { Category } from '../types';
import {
  CategoryDeletionResult,
  CategoryDeletionStore,
  deleteCategoryAndClearReferences,
} from './categoryCleanup';

const COLLECTION_NAME = 'categories';

/**
 * Get the Firestore collection reference for categories
 */
function getCategoryCollection(userId: string) {
  const db = getFirebaseDb();
  return collection(db, 'users', userId, COLLECTION_NAME);
}

/**
 * Add a new category
 */
export async function addCategory(
  userId: string,
  category: Omit<Category, 'id' | 'createdAt'>
): Promise<string> {
  const collectionRef = getCategoryCollection(userId);
  const docRef = await addDoc(collectionRef, {
    ...category,
    createdAt: Timestamp.now(),
  });
  return docRef.id;
}

/**
 * Update a category
 */
export async function updateCategory(
  userId: string,
  categoryId: string,
  updates: Partial<Omit<Category, 'id' | 'createdAt'>>
): Promise<void> {
  const db = getFirebaseDb();
  const docRef = doc(db, 'users', userId, COLLECTION_NAME, categoryId);
  await updateDoc(docRef, updates);
}

/**
 * Firestore operations for one owner. Every path is under users/{userId}, so the
 * cleanup can only see and change that owner's prescriptions.
 */
function categoryDeletionStore(userId: string): CategoryDeletionStore {
  const db = getFirebaseDb();
  const prescriptionRef = (prescriptionId: string) =>
    doc(db, 'users', userId, 'prescriptions', prescriptionId);

  return {
    async deleteCategoryDoc(categoryId) {
      await deleteDoc(doc(db, 'users', userId, COLLECTION_NAME, categoryId));
    },
    async findPrescriptionIdsWithCategory(categoryId) {
      // From the server, so references only in another client's writes are not missed.
      const snapshot = await getDocsFromServer(
        query(collection(db, 'users', userId, 'prescriptions'), where('categoryId', '==', categoryId))
      );
      return snapshot.docs.map((prescription) => prescription.id);
    },
    runTransaction(fn) {
      return runTransaction(db, (transaction) =>
        fn({
          async readCategoryId(prescriptionId) {
            const snapshot = await transaction.get(prescriptionRef(prescriptionId));
            return {
              exists: snapshot.exists(),
              categoryId: snapshot.exists() ? snapshot.get('categoryId') : undefined,
            };
          },
          clearCategoryId(prescriptionId) {
            // Only categoryId changes, which firestore.rules allows on its own.
            transaction.update(prescriptionRef(prescriptionId), { categoryId: deleteField() });
          },
        })
      );
    },
  };
}

/**
 * Delete a category and remove it from the owner's prescriptions that still use it.
 * A prescription reassigned to another category while this runs keeps its new one.
 */
export async function deleteCategory(
  userId: string,
  categoryId: string
): Promise<CategoryDeletionResult> {
  return deleteCategoryAndClearReferences(categoryDeletionStore(userId), categoryId);
}

/**
 * Subscribe to category changes
 */
export function subscribeToCategories(
  userId: string,
  callback: (categories: Category[]) => void
): () => void {
  const collectionRef = getCategoryCollection(userId);
  const q = query(collectionRef);

  return onSnapshot(
    q,
    (snapshot: QuerySnapshot<DocumentData>) => {
      const categories: Category[] = snapshot.docs.map((doc) => ({
        id: doc.id,
        ...(doc.data() as Omit<Category, 'id'>),
      }));
      callback(categories);
    },
    (error) => {
      console.error('Error listening to categories:', error);
      callback([]);
    }
  );
}

