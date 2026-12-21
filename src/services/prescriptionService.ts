import {
  collection,
  addDoc,
  updateDoc,
  doc,
  getDoc,
  runTransaction,
  onSnapshot,
  query,
  Timestamp,
  QuerySnapshot,
  DocumentData,
} from 'firebase/firestore';
import { getFirebaseDb } from '../firebase/config';
import { Prescription, SupplyLogEntry } from '../types';
import { deletePrescriptionPhotos, PhotoCleanupError, PhotoCleanupResult } from './storageService';

const COLLECTION_NAME = 'prescriptions';

/**
 * Get the Firestore collection reference for prescriptions
 */
function getPrescriptionCollection(userId: string) {
  const db = getFirebaseDb();
  return collection(db, 'users', userId, COLLECTION_NAME);
}

/**
 * Add a new prescription
 */
export async function addPrescription(
  userId: string,
  prescription: Omit<Prescription, 'id' | 'createdAt' | 'supplyLog'>
): Promise<string> {
  const collectionRef = getPrescriptionCollection(userId);
  const docRef = await addDoc(collectionRef, {
    ...prescription,
    supplyLog: [],
    photoUrls: prescription.photoUrls || [], // Ensure photoUrls is always present
    createdAt: Timestamp.now(),
  });
  return docRef.id;
}

/**
 * Log a delivery for a prescription
 */
export async function logDelivery(
  userId: string,
  prescriptionId: string,
  deliveryDate: Date,
  quantity: number
): Promise<void> {
  const db = getFirebaseDb();
  const docRef = doc(db, 'users', userId, COLLECTION_NAME, prescriptionId);

  // Get current prescription to update supply log
  const { getDoc } = await import('firebase/firestore');
  const docSnap = await getDoc(docRef);

  if (!docSnap.exists()) {
    throw new Error('Prescription not found');
  }

  const currentData = docSnap.data() as Prescription;
  const newLogEntry: SupplyLogEntry = {
    date: Timestamp.fromDate(deliveryDate),
    quantity,
  };

  const updatedLog = [...currentData.supplyLog, newLogEntry];

  await updateDoc(docRef, {
    supplyLog: updatedLog,
  });
}

/**
 * Update prescription photos
 */
export async function updatePrescriptionPhotos(
  userId: string,
  prescriptionId: string,
  photoUrls: string[]
): Promise<void> {
  const db = getFirebaseDb();
  const docRef = doc(db, 'users', userId, COLLECTION_NAME, prescriptionId);
  await updateDoc(docRef, { photoUrls });
}

/**
 * The record's photo references changed while it was being deleted, for
 * example another device added a photo. The record is kept; try again.
 */
export class PrescriptionChangedError extends Error {
  constructor() {
    super('This prescription changed while it was being deleted, so it was kept. Please try again.');
    this.name = 'PrescriptionChangedError';
  }
}

function samePhotoReferences(a: unknown, b: unknown): boolean {
  const left = Array.isArray(a) ? a : a == null ? [] : [a];
  const right = Array.isArray(b) ? b : b == null ? [] : [b];
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/**
 * Delete a prescription and the Storage photos it links to.
 *
 * Photos go first while the record still holds their references. If any of
 * the user's own photos cannot be deleted, `PhotoCleanupError` is thrown and
 * the record stays, so retrying deletes what is left. References outside
 * `prescriptions/{userId}/{prescriptionId}/` are never deleted. The record is
 * removed in a transaction only if its photo list is unchanged, so a photo
 * attached meanwhile is not orphaned.
 */
export async function deletePrescription(userId: string, prescriptionId: string): Promise<PhotoCleanupResult> {
  const db = getFirebaseDb();
  const docRef = doc(db, 'users', userId, COLLECTION_NAME, prescriptionId);

  const snapshot = await getDoc(docRef);
  if (!snapshot.exists()) {
    return { deleted: 0, skipped: 0 };
  }

  const photoUrls: unknown = snapshot.data().photoUrls;
  const result = await deletePrescriptionPhotos({ userId, prescriptionId }, photoUrls);
  await deletePrescriptionRecord(userId, prescriptionId, photoUrls);
  return result;
}

/**
 * Delete a prescription record whose photos have already been removed.
 * Throws `PrescriptionChangedError`, keeping the record, if its photo list no
 * longer matches `expectedPhotoUrls`. A record that is already gone is fine.
 */
export async function deletePrescriptionRecord(
  userId: string,
  prescriptionId: string,
  expectedPhotoUrls: unknown
): Promise<void> {
  const db = getFirebaseDb();
  const docRef = doc(db, 'users', userId, COLLECTION_NAME, prescriptionId);

  await runTransaction(db, async (transaction) => {
    const current = await transaction.get(docRef);
    if (!current.exists()) {
      return;
    }
    if (!samePhotoReferences(current.data().photoUrls, expectedPhotoUrls)) {
      throw new PrescriptionChangedError();
    }
    transaction.delete(docRef);
  });
}

/**
 * A message for a failed prescription delete that says what happened and
 * whether retrying is safe. It never includes URLs, paths or IDs.
 */
export function prescriptionDeleteErrorMessage(error: unknown): string {
  if (error instanceof PhotoCleanupError) {
    const photos = error.failed === 1 ? '1 of its photos' : `${error.failed} of its photos`;
    return `Couldn't delete ${photos}, so the prescription was kept. Please try again.`;
  }
  if (error instanceof PrescriptionChangedError) {
    return error.message;
  }
  return "Couldn't delete this prescription. Please try again.";
}

/**
 * Subscribe to prescription changes
 */
export function subscribeToPrescriptions(
  userId: string,
  callback: (prescriptions: Prescription[]) => void
): () => void {
  const collectionRef = getPrescriptionCollection(userId);
  const q = query(collectionRef);

  return onSnapshot(
    q,
    (snapshot: QuerySnapshot<DocumentData>) => {
      const prescriptions: Prescription[] = snapshot.docs.map((doc) => ({
        id: doc.id,
        ...(doc.data() as Omit<Prescription, 'id'>),
      }));
      callback(prescriptions);
    },
    (error) => {
      console.error('Error listening to prescriptions:', error);
      callback([]);
    }
  );
}

