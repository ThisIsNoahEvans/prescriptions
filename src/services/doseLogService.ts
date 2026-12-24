import {
  collection,
  deleteDoc,
  doc,
  type DocumentData,
  onSnapshot,
  query,
  type QuerySnapshot,
  setDoc,
} from 'firebase/firestore';
import { getFirebaseDb } from '../firebase/config';
import type { DoseLog } from '../types';
import {
  buildDoseLogDocument,
  sortDoseLogsDesc,
  type DoseLogDocument,
  type RecordDoseInput,
} from '../utils/medicationReminders';
import { logSafeError } from '../utils/safeLog';

export { buildDoseLogDocument, type DoseLogDocument, type RecordDoseInput };

const COLLECTION_NAME = 'doseLogs';

function getDoseLogsCollection(userId: string) {
  return collection(getFirebaseDb(), 'users', userId, COLLECTION_NAME);
}

/**
 * Records (or updates) a dose occurrence as taken or skipped.
 * Uses a deterministic ID per (prescription, date, scheduledTime) so repeated
 * submissions stay idempotent and never create duplicate history entries.
 */
export async function recordDose(userId: string, input: RecordDoseInput): Promise<string> {
  const { id, data } = buildDoseLogDocument(input);
  const docRef = doc(getFirebaseDb(), 'users', userId, COLLECTION_NAME, id);
  await setDoc(docRef, data);
  return id;
}

/** Removes a logged dose entry (for example when undoing an accidental tap). */
export async function deleteDoseLog(userId: string, logId: string): Promise<void> {
  const docRef = doc(getFirebaseDb(), 'users', userId, COLLECTION_NAME, logId);
  await deleteDoc(docRef);
}

/** Subscribes to the signed-in user's medication dose history, sorted newest first. */
export function subscribeToDoseLogs(
  userId: string,
  callback: (logs: DoseLog[]) => void
): () => void {
  const q = query(getDoseLogsCollection(userId));

  return onSnapshot(
    q,
    (snapshot: QuerySnapshot<DocumentData>) => {
      const logs: DoseLog[] = snapshot.docs.map((entry) => ({
        ...(entry.data() as Omit<DoseLog, 'id'>),
        id: entry.id,
      }));
      callback(sortDoseLogsDesc(logs));
    },
    (error) => {
      logSafeError('Error listening to dose logs', error);
      callback([]);
    }
  );
}
