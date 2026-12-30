import type { User } from 'firebase/auth';
import { collection, deleteDoc, getDocsFromServer, limit, query } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getFirebaseAuth, getFirebaseDb } from '../firebase/config';
import { safeErrorCode } from '../utils/safeLog';
import { deleteAccount } from './authService';
import { deletePrescriptionRecord } from './prescriptionService';
import { deletePendingPhotos, parsePhotoSaveJournal, photoSaveKey } from './prescriptionPhotoSave';
import { deletePrescriptionPhotos } from './storageService';

class AccountDeletionError extends Error {
  readonly code: string;

  constructor(message: string, error?: unknown) {
    super(message);
    this.code = safeErrorCode(error);
  }
}

export function accountDeleteErrorMessage(error: unknown): string {
  return error instanceof AccountDeletionError
    ? error.message
    : "Couldn't delete your account. Please try again.";
}

async function deleteAllUserData(userId: string, key: string): Promise<void> {
  let entry: string | null;
  try {
    entry = window.localStorage.getItem(key);
  } catch (error) {
    throw new AccountDeletionError(
      "Couldn't check unfinished photo uploads. Enable site storage in this browser and try again.",
      error
    );
  }
  let pending: ReturnType<typeof parsePhotoSaveJournal> | null;
  try {
    pending = entry === null ? null : parsePhotoSaveJournal(entry);
  } catch (error) {
    throw new AccountDeletionError(
      "Couldn't verify unfinished photo uploads. Nothing was deleted. Contact support before clearing site data.",
      error
    );
  }

  const db = getFirebaseDb();
  const collections = ['prescriptions', 'categories', 'doseLogs', 'settings'].map(
    name => collection(db, 'users', userId, name)
  );
  // Cached snapshots cannot establish that an account is empty.
  const [prescriptions, ...otherData] = await Promise.all(
    collections.map(ref => getDocsFromServer(ref))
  );

  // An upload may have succeeded before its URL reached Firestore. The same
  // object can also be linked after a lost acknowledgement, so sequence the
  // two passes and tolerate already-missing objects in both.
  try {
    if (pending) await deletePendingPhotos(userId, pending);
    const photos = await Promise.allSettled(prescriptions.docs.map(record =>
      deletePrescriptionPhotos({ userId, prescriptionId: record.id }, record.data().photoUrls)
    ));
    const failure = photos.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  } catch (error) {
    throw new AccountDeletionError(
      "Some photos couldn't be deleted, so your records and account were kept. Please try again.",
      error
    );
  }

  try {
    for (const record of prescriptions.docs) {
      await deletePrescriptionRecord(userId, record.id, record.data().photoUrls);
    }
    for (const snapshot of otherData) {
      for (const record of snapshot.docs) await deleteDoc(record.ref);
    }

    // Another device may have added data while cleanup was in progress.
    const remaining = await Promise.all(
      collections.map(ref => getDocsFromServer(query(ref, limit(1))))
    );
    if (remaining.some(snapshot => !snapshot.empty)) {
      throw new Error('Account data remains');
    }
    // Do not discard a newer journal, even if another writer ignored the lock.
    if (window.localStorage.getItem(key) !== entry) throw new Error('Photo recovery entry changed');
    if (pending) window.localStorage.removeItem(key);
  } catch (error) {
    throw new AccountDeletionError(
      "Some of your data couldn't be deleted, so your account was kept. Please try again.",
      error
    );
  }
}

// Unverified owners cannot list their records. The callable clears the
// entire UID prefix, including uploads that never reached a document.
async function clearUnverifiedData(user: User, key: string): Promise<void> {
  const auth = getFirebaseAuth();
  if (auth.currentUser !== user || user.emailVerified) throw new AccountDeletionError('Account changed. Please try again.');
  const entry = window.localStorage.getItem(key);
  const clear = httpsCallable<{ confirmUid: string }, { cleared: boolean }>(
    getFunctions(auth.app), 'clearUnverifiedPrescriptions'
  );
  const result = await clear({ confirmUid: user.uid });
  if (result.data.cleared !== true || auth.currentUser !== user || window.localStorage.getItem(key) !== entry) {
    throw new AccountDeletionError("Couldn't finish cleanup. Your sign-in was kept. Please try again.");
  }
  if (entry !== null) window.localStorage.removeItem(key);
}

/** Called only after reauthentication. Retain the sign-in until cleanup succeeds. */
export async function deleteAccountAndData(user: User): Promise<void> {
  if (!navigator.locks) {
    throw new AccountDeletionError(
      "This browser can't coordinate unfinished photo uploads. Update this browser and try again."
    );
  }
  const key = photoSaveKey(user.uid);
  // Read the journal only after any in-flight upload finishes. Hold the same
  // account lock through Auth deletion so another tab cannot race cleanup.
  await navigator.locks.request(key, async () => {
    if (user.emailVerified) await deleteAllUserData(user.uid, key);
    else await clearUnverifiedData(user, key);
    try {
      await deleteAccount(user);
    } catch (error) {
      throw new AccountDeletionError(
        "Your data was deleted, but the account couldn't be removed. Please try again to finish.",
        error
      );
    }
  });
}
