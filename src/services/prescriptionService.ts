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
  arrayUnion,
} from 'firebase/firestore';
import { getFirebaseDb } from '../firebase/config';
import { Prescription } from '../types';
import { DeliveryEvent, SupplyLogAppender, recordDelivery } from './deliveryLog';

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
 * Firestore appender for one user's prescriptions. It writes only `supplyLog`,
 * with an atomic arrayUnion, so it never replaces entries another window or the
 * iOS client added, and leaves every other field untouched.
 */
function supplyLogAppender(userId: string): SupplyLogAppender {
  return {
    async appendSupplyLogEntries(prescriptionId, entries) {
      const db = getFirebaseDb();
      const docRef = doc(db, 'users', userId, COLLECTION_NAME, prescriptionId);
      // updateDoc fails with not-found when the prescription has been deleted.
      await updateDoc(docRef, { supplyLog: arrayUnion(...entries) });
    },
  };
}

/**
 * Log a delivery for a prescription.
 *
 * Pass the same event (same eventId, date and quantity) when retrying a failed
 * submission: the write is idempotent. Two separate deliveries with the same date
 * and quantity have different event IDs, so both are kept.
 */
export async function logDelivery(
  userId: string,
  prescriptionId: string,
  event: DeliveryEvent
): Promise<void> {
  await recordDelivery(supplyLogAppender(userId), prescriptionId, event);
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
 * Delete a prescription
 */
export async function deletePrescription(userId: string, prescriptionId: string): Promise<void> {
  const db = getFirebaseDb();
  const docRef = doc(db, 'users', userId, COLLECTION_NAME, prescriptionId);
  await deleteDoc(docRef);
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

