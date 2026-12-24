import {
  collection,
  deleteDoc,
  doc,
  type DocumentData,
  onSnapshot,
  query,
  type QuerySnapshot,
  setDoc,
  Timestamp,
} from 'firebase/firestore';
import { getFirebaseDb } from '../firebase/config';
import type { DoseLog, DoseStatus } from '../types';
import { parseCivilDay } from '../utils/civilDay';
import {
  doseLogId,
  isValidReminderTime,
  sortDoseLogsDesc,
} from '../utils/medicationReminders';
import { logSafeError } from '../utils/safeLog';

const COLLECTION_NAME = 'doseLogs';
const MAX_PRESCRIPTION_NAME_LENGTH = 200;

export interface RecordDoseInput {
  prescriptionId: string;
  prescriptionName: string;
  /** Local calendar date in YYYY-MM-DD format. */
  date: string;
  /** Scheduled daily time in 24-hour HH:MM format. */
  scheduledTime: string;
  status: DoseStatus;
  loggedAt?: Timestamp;
}

export interface DoseLogDocument {
  prescriptionId: string;
  prescriptionName: string;
  date: string;
  scheduledTime: string;
  status: DoseStatus;
  loggedAt: Timestamp;
}

/** Builds and validates the Firestore document payload for a dose log entry. */
export function buildDoseLogDocument(input: RecordDoseInput): { id: string; data: DoseLogDocument } {
  const prescriptionId = input.prescriptionId.trim();
  if (!prescriptionId || prescriptionId.length > 128) {
    throw new Error('Invalid prescription ID');
  }
  if (parseCivilDay(input.date) === null) {
    throw new Error('Invalid dose date');
  }
  if (!isValidReminderTime(input.scheduledTime)) {
    throw new Error('Invalid scheduled reminder time');
  }
  if (input.status !== 'taken' && input.status !== 'skipped') {
    throw new Error('Invalid dose status');
  }

  const trimmedName = input.prescriptionName.trim().slice(0, MAX_PRESCRIPTION_NAME_LENGTH);
  const prescriptionName = trimmedName || 'Medication';

  return {
    id: doseLogId(prescriptionId, input.date, input.scheduledTime),
    data: {
      prescriptionId,
      prescriptionName,
      date: input.date,
      scheduledTime: input.scheduledTime,
      status: input.status,
      loggedAt: input.loggedAt ?? Timestamp.now(),
    },
  };
}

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
