import { doc, runTransaction } from 'firebase/firestore';
import { deleteObject, getDownloadURL, ref } from 'firebase/storage';
import { getFirebaseDb, getFirebaseStorage } from '../firebase/config';
import type { Prescription } from '../types';
import { addPrescription } from './prescriptionService';
import { uploadPrescriptionPhoto } from './storageService';
import { logSafeError } from '../utils/safeLog';

type Draft = Omit<Prescription, 'id' | 'createdAt' | 'supplyLog'>;

export interface PhotoSaveAttempt {
  id: string;
  objectNames: string[];
}

type PhotoSaveJournal = PhotoSaveAttempt & { recordConfirmed?: boolean };

export function createPhotoSaveAttempt(count: number): PhotoSaveAttempt {
  return {
    id: crypto.randomUUID(),
    objectNames: Array.from({ length: count }, () => crypto.randomUUID()),
  };
}

function isMissingObject(error: unknown) {
  return (error as { code?: string } | null)?.code === 'storage/object-not-found';
}

export async function savePrescriptionWithPhotos(
  userId: string,
  draft: Draft,
  attempt: PhotoSaveAttempt | null,
  files: File[],
): Promise<'saved' | 'recovered' | 'retry'> {
  const key = `prescriptions:photo-save:${userId}`;
  // A normal photo-free save also works when browser storage is unavailable.
  let journal: Storage | undefined;
  let entry: string | null = null;
  try {
    journal = window.localStorage;
    entry = journal.getItem(key);
  } catch (error) {
    if (attempt) throw error;
  }
  if (!journal || (!attempt && !entry)) {
    await addPrescription(userId, draft);
    return 'saved';
  }
  const storageJournal = journal;

  // Serialize recovery and uploads for the same account across browser tabs.
  return navigator.locks.request(key, async () => {
    const entry = storageJournal.getItem(key);
    const pending: PhotoSaveJournal | null = entry ? JSON.parse(entry) as PhotoSaveJournal : attempt;
    if (!pending) {
      await addPrescription(userId, draft);
      return 'saved';
    }
    const isCurrentAttempt = attempt?.id === pending.id;
    if (!entry) storageJournal.setItem(key, JSON.stringify(pending));

    if (isCurrentAttempt && !pending.recordConfirmed) {
      await addPrescription(userId, draft, pending.id);
      pending.recordConfirmed = true;
      storageJournal.setItem(key, JSON.stringify(pending));
    }

    const db = getFirebaseDb();
    const record = doc(db, 'users', userId, 'prescriptions', pending.id);
    const storage = getFirebaseStorage();
    const paths = pending.objectNames.map((name) => ref(storage, `prescriptions/${userId}/${pending.id}/${name}`));
    const results = await Promise.allSettled(paths.map(async (path, index) => {
      try {
        return await getDownloadURL(path);
      } catch (error) {
        if (!isMissingObject(error)) throw error;
        if (!isCurrentAttempt) return null;
        return uploadPrescriptionPhoto(userId, pending.id, files[index], pending.objectNames[index]);
      }
    }));
    const urls = results.flatMap((result) => result.status === 'fulfilled' && result.value ? [result.value] : []);

    // A fresh server transaction reconciles a lost acknowledgement. Replaying
    // it preserves existing links and only adds URLs that are still missing.
    const recordExists = await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(record);
      if (!snapshot.exists()) return false;
      const existing: string[] = snapshot.get('photoUrls') ?? [];
      const merged = [...new Set([...existing, ...urls])];
      if (merged.length !== existing.length) transaction.update(record, { photoUrls: merged });
      return true;
    });

    if (!recordExists) {
      // The server confirmed there is no owner record. Keep the journal if
      // cleanup fails so the next attempt can finish deleting these paths.
      const cleanup = await Promise.allSettled(paths.map(async (path) => {
        try {
          await deleteObject(path);
        } catch (error) {
          if (!isMissingObject(error)) throw error;
        }
      }));
      const failure = cleanup.find((result) => result.status === 'rejected');
      if (failure) throw failure.reason;
    } else {
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) {
        logSafeError('Saving prescription photos', failed.reason);
        return 'retry';
      }
    }
    storageJournal.removeItem(key);
    return isCurrentAttempt && recordExists ? 'saved' : 'recovered';
  });
}
