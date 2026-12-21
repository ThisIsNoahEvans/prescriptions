import { User } from 'firebase/auth';
import { collection, deleteDoc, getDocs, limit, query } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase/config';
import { deleteAccount } from './authService';
import { deletePrescriptionRecord, PrescriptionChangedError } from './prescriptionService';
import { deletePrescriptionPhotos, PhotoCleanupError, safeFirebaseErrorCode } from './storageService';

/** Every Firestore collection that holds a user's data, under `users/{uid}`. */
export const USER_DATA_COLLECTIONS = ['prescriptions', 'categories', 'settings'] as const;

/** What a successful `deleteAllUserData` removed. */
export interface UserDataDeletionResult {
  prescriptions: number;
  categories: number;
  settings: number;
  photosDeleted: number;
  /** Photo references outside the user's own Storage folder, left untouched. */
  photosSkipped: number;
}

/**
 * Some of a user's data is still there after an account data delete. The Auth
 * account is always kept in this case, so the delete can be retried.
 * `stage` says how far it got: `photos` means no Firestore data was removed.
 */
export class UserDataDeletionError extends Error {
  readonly stage: 'photos' | 'records';
  readonly code: string;

  constructor(stage: 'photos' | 'records', code: string) {
    super(
      stage === 'photos'
        ? 'Some photos could not be deleted, so nothing else was removed'
        : 'Some account data could not be deleted'
    );
    this.name = 'UserDataDeletionError';
    this.stage = stage;
    this.code = code;
  }
}

/**
 * The user's data is gone but the Auth account could not be deleted, for
 * example because the recent sign-in expired. Retrying is safe.
 */
export class AuthAccountDeletionError extends Error {
  readonly code: string;

  constructor(code: string) {
    super('Your data was deleted, but the sign-in account could not be deleted');
    this.name = 'AuthAccountDeletionError';
    this.code = code;
  }
}

/**
 * Delete every Storage photo and Firestore document that belongs to a user.
 *
 * 1. Every owned photo linked from any prescription is deleted first, while
 *    all records still hold their references. If any fails, nothing in
 *    Firestore is touched and `UserDataDeletionError('photos')` is thrown.
 *    References outside `prescriptions/{userId}/{prescriptionId}/` are never
 *    deleted.
 * 2. Prescriptions (only if their photo list is unchanged), categories and
 *    settings are deleted.
 * 3. Each collection is checked to be empty.
 *
 * Objects or documents that are already gone count as deleted, so a retry
 * after a failure or an interrupted run is safe.
 */
export async function deleteAllUserData(userId: string): Promise<UserDataDeletionResult> {
  const db = getFirebaseDb();

  const [prescriptions, categories, settings] = await Promise.all(
    USER_DATA_COLLECTIONS.map((name) => getDocs(collection(db, 'users', userId, name)))
  );

  // 1. Photos, while every record still holds its references.
  const photoResults = await Promise.allSettled(
    prescriptions.docs.map((record) =>
      deletePrescriptionPhotos({ userId, prescriptionId: record.id }, record.data().photoUrls)
    )
  );
  const photoFailure = photoResults.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  );
  if (photoFailure) {
    const reason: unknown = photoFailure.reason;
    throw new UserDataDeletionError(
      'photos',
      reason instanceof PhotoCleanupError ? reason.code : safeFirebaseErrorCode(reason)
    );
  }

  let photosDeleted = 0;
  let photosSkipped = 0;
  for (const result of photoResults) {
    if (result.status === 'fulfilled') {
      photosDeleted += result.value.deleted;
      photosSkipped += result.value.skipped;
    }
  }

  // 2. Records. A prescription whose photos changed meanwhile is kept.
  try {
    for (const record of prescriptions.docs) {
      await deletePrescriptionRecord(userId, record.id, record.data().photoUrls);
    }
    for (const record of [...categories.docs, ...settings.docs]) {
      await deleteDoc(record.ref);
    }
  } catch (error) {
    throw new UserDataDeletionError(
      'records',
      error instanceof PrescriptionChangedError ? 'prescription-changed' : safeFirebaseErrorCode(error)
    );
  }

  // 3. Nothing written by another device meanwhile may be left behind.
  for (const name of USER_DATA_COLLECTIONS) {
    let remaining;
    try {
      remaining = await getDocs(query(collection(db, 'users', userId, name), limit(1)));
    } catch (error) {
      throw new UserDataDeletionError('records', safeFirebaseErrorCode(error));
    }
    if (!remaining.empty) {
      throw new UserDataDeletionError('records', 'data-remaining');
    }
  }

  return {
    prescriptions: prescriptions.size,
    categories: categories.size,
    settings: settings.size,
    photosDeleted,
    photosSkipped,
  };
}

/**
 * Delete a user's photos, records and settings, then their Auth account last.
 *
 * Call this only after the user has re-authenticated. If the data delete
 * fails the Auth account is kept, so the user can sign in and retry. If only
 * the Auth delete fails, the data is already gone and retrying is safe.
 */
export async function deleteAccountAndData(user: User): Promise<UserDataDeletionResult> {
  const result = await deleteAllUserData(user.uid);
  try {
    await deleteAccount(user);
  } catch (error) {
    throw new AuthAccountDeletionError(safeFirebaseErrorCode(error));
  }
  return result;
}

/**
 * A message for a failed account delete that says what is left and that
 * retrying is safe. It never includes URLs, paths, IDs or email addresses.
 */
export function accountDeleteErrorMessage(error: unknown): string {
  if (error instanceof UserDataDeletionError) {
    return error.stage === 'photos'
      ? "Some photos couldn't be deleted, so your prescriptions, settings and account were kept. Please try again."
      : "Some of your data couldn't be deleted, so your account was kept. Please try again.";
  }
  if (error instanceof AuthAccountDeletionError) {
    return error.code === 'auth/requires-recent-login' || error.code === 'auth/user-token-expired'
      ? 'Your data was deleted, but your sign-in expired before the account could be removed. Please try again to finish.'
      : "Your data was deleted, but the account couldn't be removed. Please try again to finish.";
  }
  return "Couldn't delete your account. Please try again.";
}
