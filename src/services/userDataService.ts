import type { User } from 'firebase/auth';
import { collection, deleteDoc, getDocsFromServer, limit, query } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase/config';
import { safeErrorCode } from '../utils/safeLog';
import { deleteAccount } from './authService';
import { deletePrescriptionRecord } from './prescriptionService';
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

async function deleteAllUserData(userId: string): Promise<void> {
  const db = getFirebaseDb();
  const collections = ['prescriptions', 'categories', 'doseLogs', 'settings'].map(
    name => collection(db, 'users', userId, name)
  );
  // Cached snapshots cannot establish that an account is empty.
  const [prescriptions, ...otherData] = await Promise.all(
    collections.map(ref => getDocsFromServer(ref))
  );

  // Keep every reference until all linked photos have been dealt with.
  // Finish outstanding requests before offering a retry.
  const photos = await Promise.allSettled(prescriptions.docs.map(record =>
    deletePrescriptionPhotos({ userId, prescriptionId: record.id }, record.data().photoUrls)
  ));
  const failure = photos.find(result => result.status === 'rejected');
  if (failure?.status === 'rejected') {
    throw new AccountDeletionError(
      "Some photos couldn't be deleted, so your records and account were kept. Please try again.",
      failure.reason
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
  } catch (error) {
    throw new AccountDeletionError(
      "Some of your data couldn't be deleted, so your account was kept. Please try again.",
      error
    );
  }
}

/** Called only after reauthentication. Retain the sign-in until cleanup succeeds. */
export async function deleteAccountAndData(user: User): Promise<void> {
  await deleteAllUserData(user.uid);
  try {
    await deleteAccount(user);
  } catch (error) {
    throw new AccountDeletionError(
      "Your data was deleted, but the account couldn't be removed. Please try again to finish.",
      error
    );
  }
}
