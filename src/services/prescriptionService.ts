import {
  collection,
  addDoc,
  updateDoc,
  getDocFromServer,
  deleteField,
  doc,
  onSnapshot,
  query,
  runTransaction,
  Timestamp,
  QuerySnapshot,
  DocumentData,
  type FirestoreError,
} from 'firebase/firestore';
import { civilDayFromLocalDate, civilDayToUtcDate } from '../utils/civilDay';
import { getFirebaseDb } from '../firebase/config';
import { logSafeError } from '../utils/safeLog';
import { DoseChange, MedicationReminder, Prescription, PurchaseOrder, TabletIcon } from '../types';
import { normalizeMedicationReminder } from '../utils/medicationReminders';
import { normalizeTabletIcon } from '../utils/tabletIcon';
import { type DeliveryEvent, type DeliveryValues, recordCorrection, recordDelivery } from './deliveryLog';
import { deletePrescriptionPhotos, type PhotoCleanupResult } from './storageService';
import { PrescriptionChangedError } from './deletionErrors';

const COLLECTION_NAME = 'prescriptions';

/**
 * Get the Firestore collection reference for prescriptions
 */
function getPrescriptionCollection(userId: string) {
  const db = getFirebaseDb();
  return collection(db, 'users', userId, COLLECTION_NAME);
}

/**
 * Add a new prescription. The record has no `id` field: its Firestore
 * document ID (returned here) is its identity everywhere, including the
 * scheduled reminder job.
 */
export async function addPrescription(
  userId: string,
  prescription: Omit<Prescription, 'id' | 'createdAt' | 'supplyLog'>,
  retryId?: string
): Promise<string> {
  const collectionRef = getPrescriptionCollection(userId);
  const data = {
    ...prescription,
    supplyLog: [],
    photoUrls: prescription.photoUrls || [], // Ensure photoUrls is always present
    createdAt: Timestamp.now(),
  };
  if (retryId) {
    const docRef = doc(collectionRef, retryId);
    await runTransaction(getFirebaseDb(), async (transaction) => {
      const existing = await transaction.get(docRef);
      if (!existing.exists()) transaction.set(docRef, data);
    });
    return retryId;
  }
  const docRef = await addDoc(collectionRef, data);
  return docRef.id;
}

const detailKeys = ['name', 'packSize', 'categoryId', 'notes', 'reorderBufferDays', 'emailThresholds'] as const;
export type PrescriptionDetails = Pick<Prescription, typeof detailKeys[number]>;

export class PrescriptionConflict extends Error {}

export async function updatePrescriptionDetails(
  userId: string,
  original: Prescription,
  details: PrescriptionDetails
): Promise<void> {
  const db = getFirebaseDb();
  const ref = doc(db, 'users', userId, COLLECTION_NAME, original.id);
  const changed = detailKeys.filter(key =>
    JSON.stringify(details[key]) !== JSON.stringify(original[key])
  );
  if (!changed.length) return;

  await runTransaction(db, async transaction => {
    const current = await transaction.get(ref);
    if (!current.exists() || changed.some(key =>
      JSON.stringify(current.get(key)) !== JSON.stringify(original[key])
    )) {
      throw new PrescriptionConflict();
    }
    transaction.update(ref, Object.fromEntries(
      changed.map(key => [key, details[key] ?? deleteField()])
    ));
  });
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
  const ref = doc(getFirebaseDb(), 'users', userId, COLLECTION_NAME, prescriptionId);
  await recordDelivery(ref, event);
}

/**
 * Correct a logged delivery, or remove it with quantity 0. The original entry
 * stays in the history. See recordCorrection for conflicts and retries.
 */
export async function correctDelivery(
  userId: string,
  prescriptionId: string,
  deliveryId: string,
  seen: DeliveryValues,
  next: DeliveryValues
): Promise<void> {
  const ref = doc(getFirebaseDb(), 'users', userId, COLLECTION_NAME, prescriptionId);
  await recordCorrection(ref, deliveryId, seen, next);
}

/** The rules verify the prior log. arrayUnion would lose a same-day resume. */
export async function togglePrescriptionPause(
  userId: string,
  prescription: Pick<Prescription, 'id' | 'pauseLog'>,
  now = new Date()
): Promise<void> {
  const ref = doc(getFirebaseDb(), 'users', userId, COLLECTION_NAME, prescription.id);
  const log = prescription.pauseLog ?? [];
  const today = Timestamp.fromDate(civilDayToUtcDate(civilDayFromLocalDate(now)));
  // Travelling west can put the device a day behind the previous change.
  const previous = log[log.length - 1];
  const date = previous && previous.toMillis() > today.toMillis() ? previous : today;
  await updateDoc(ref, { pauseLog: [...log, date] });
}

/** Record the latest order for a prescription, or clear it with null (#37). */
export async function updatePrescriptionOrder(
  userId: string,
  prescriptionId: string,
  order: PurchaseOrder | null
): Promise<void> {
  const docRef = doc(getFirebaseDb(), 'users', userId, COLLECTION_NAME, prescriptionId);
  await updateDoc(docRef, { order: order ?? deleteField() });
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
 * Update scheduled dose changes for a prescription. Passing an empty list
 * clears the field so the prescription returns to its base dailyDose.
 */
export async function updatePrescriptionDoseChanges(
  userId: string,
  prescriptionId: string,
  doseChanges: DoseChange[]
): Promise<void> {
  const db = getFirebaseDb();
  const docRef = doc(db, 'users', userId, COLLECTION_NAME, prescriptionId);
  await updateDoc(docRef, {
    doseChanges: doseChanges.length > 0 ? doseChanges : deleteField(),
  });
}

/**
 * Update or clear a prescription's daily medication reminder schedule (#11).
 */
export async function updatePrescriptionReminder(
  userId: string,
  prescriptionId: string,
  reminder: MedicationReminder | null
): Promise<void> {
  const db = getFirebaseDb();
  const docRef = doc(db, 'users', userId, COLLECTION_NAME, prescriptionId);
  const normalized = normalizeMedicationReminder(reminder);
  if (!normalized) {
    await updateDoc(docRef, { medicationReminder: deleteField() });
    return;
  }
  await updateDoc(docRef, { medicationReminder: normalized });
}

export async function updatePrescriptionExpiry(userId: string, id: string, date: string): Promise<void> {
  const ref = doc(getFirebaseDb(), 'users', userId, COLLECTION_NAME, id);
  await updateDoc(ref, { expiryDate: date ? Timestamp.fromDate(new Date(date)) : deleteField() });
}

/**
 * Update or clear a prescription's tablet icon (#35).
 */
export async function updatePrescriptionTabletIcon(
  userId: string,
  prescriptionId: string,
  icon: TabletIcon | null
): Promise<void> {
  const db = getFirebaseDb();
  const docRef = doc(db, 'users', userId, COLLECTION_NAME, prescriptionId);
  const normalized = normalizeTabletIcon(icon);
  await updateDoc(docRef, {
    tabletIcon: normalized ?? deleteField(),
  });
}

export async function updateRenewalDate(userId: string, prescriptionId: string, date: Timestamp | null) {
  const ref = doc(getFirebaseDb(), 'users', userId, COLLECTION_NAME, prescriptionId);
  await updateDoc(ref, { renewalDate: date ?? deleteField() });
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

  const snapshot = await getDocFromServer(docRef);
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
 * Subscribe to prescription changes
 */
export function subscribeToPrescriptions(
  userId: string,
  callback: (prescriptions: Prescription[]) => void,
  onError: (error: FirestoreError) => void
): () => void {
  const collectionRef = getPrescriptionCollection(userId);
  const q = query(collectionRef);

  return onSnapshot(
    q,
    (snapshot: QuerySnapshot<DocumentData>) => {
      // The document ID is the identity. Spread the data first so a stray
      // embedded `id` field can never replace it (#52).
      const prescriptions: Prescription[] = snapshot.docs.map((doc) => ({
        ...(doc.data() as Omit<Prescription, 'id'>),
        id: doc.id,
      }));
      callback(prescriptions);
    },
    (error) => {
      logSafeError('Error listening to prescriptions', error);
      onError(error);
    }
  );
}

