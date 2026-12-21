import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { getFirebaseStorage } from '../firebase/config';

/**
 * Upload a photo to Firebase Storage for a prescription
 * @param userId - The user's ID
 * @param prescriptionId - The prescription's ID
 * @param file - The image file to upload
 * @returns The download URL of the uploaded photo
 */
export async function uploadPrescriptionPhoto(
  userId: string,
  prescriptionId: string,
  file: File
): Promise<string> {
  const storage = getFirebaseStorage();
  
  // Validate file type
  if (!file.type.startsWith('image/')) {
    throw new Error('File must be an image');
  }
  
  // Validate file size (max 5MB)
  const maxSize = 5 * 1024 * 1024; // 5MB
  if (file.size > maxSize) {
    throw new Error('Image size must be less than 5MB');
  }
  
  // Create a unique filename with timestamp
  const timestamp = Date.now();
  const fileName = `${timestamp}_${file.name}`;
  const storageRef = ref(storage, `prescriptions/${userId}/${prescriptionId}/${fileName}`);
  
  // Upload the file
  await uploadBytes(storageRef, file);
  
  // Get the download URL
  const downloadURL = await getDownloadURL(storageRef);
  
  return downloadURL;
}

/** The only host that serves Firebase Storage download URLs for this app. */
const DOWNLOAD_HOST = 'firebasestorage.googleapis.com';

/** Matches a download URL path: /v0/b/{bucket}/o/{url-encoded object path}. */
const DOWNLOAD_PATH = /^\/v0\/b\/([^/]+)\/o\/([^/]+)$/;

// Control characters are never part of a name this app uploads.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** The owner a photo must belong to before this app will delete it. */
export interface PhotoOwner {
  userId: string;
  prescriptionId: string;
}

/**
 * A photo reference that does not point at one of the current user's objects
 * for this prescription. It is never deleted. The message never repeats the
 * URL, because a download URL carries an access token.
 */
export class PhotoOwnershipError extends Error {
  constructor() {
    super('Photo reference does not belong to this prescription');
    this.name = 'PhotoOwnershipError';
  }
}

/**
 * One or more of the user's own photos could not be deleted. The caller must
 * keep the record that refers to them so the delete can be retried.
 */
export class PhotoCleanupError extends Error {
  readonly failed: number;
  readonly code: string;

  constructor(failed: number, code: string) {
    super(`${failed} photo${failed === 1 ? '' : 's'} could not be deleted`);
    this.name = 'PhotoCleanupError';
    this.failed = failed;
    this.code = code;
  }
}

/** The outcome of removing every photo linked to one prescription. */
export interface PhotoCleanupResult {
  /** Objects deleted now, or already absent from a previous attempt. */
  deleted: number;
  /** References that failed ownership checks and were left untouched. */
  skipped: number;
}

const FIREBASE_CODE = /^[a-z][a-z0-9-]{0,47}(\/[a-z0-9-]{1,48})?$/;

/**
 * A code that is safe to log or show, such as `storage/unauthorized`.
 * Firebase errors can carry object paths, document paths and request URLs in
 * their messages, so free text is never returned.
 */
export function safeFirebaseErrorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    const { code } = error as { code?: unknown };
    if (typeof code === 'string' && FIREBASE_CODE.test(code)) {
      return code;
    }
  }
  return 'unknown';
}

function isSafeSegment(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 1024 &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('/') &&
    !CONTROL_CHARACTERS.test(value)
  );
}

/**
 * Resolve a stored photo download URL to its Storage object path, only if
 * the object is `prescriptions/{userId}/{prescriptionId}/{fileName}` in this
 * app's bucket. Anything else throws `PhotoOwnershipError`.
 *
 * Download URLs look like
 * `https://firebasestorage.googleapis.com/v0/b/{bucket}/o/{encoded path}?alt=media&token=...`.
 * The object path is read from `URL.pathname`, which never contains the
 * query, and the token is ignored.
 */
export function resolveOwnedPhotoPath(
  photoUrl: unknown,
  owner: PhotoOwner,
  expectedBucket?: string
): string {
  if (typeof photoUrl !== 'string' || !isSafeSegment(owner.userId) || !isSafeSegment(owner.prescriptionId)) {
    throw new PhotoOwnershipError();
  }

  let url: URL;
  try {
    url = new URL(photoUrl);
  } catch {
    throw new PhotoOwnershipError();
  }

  if (
    url.protocol !== 'https:' ||
    url.hostname !== DOWNLOAD_HOST ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== ''
  ) {
    throw new PhotoOwnershipError();
  }

  const match = url.pathname.match(DOWNLOAD_PATH);
  if (!match) {
    throw new PhotoOwnershipError();
  }

  let bucket: string;
  let objectPath: string;
  try {
    bucket = decodeURIComponent(match[1]);
    objectPath = decodeURIComponent(match[2]);
  } catch {
    throw new PhotoOwnershipError();
  }

  if (expectedBucket && bucket !== expectedBucket) {
    throw new PhotoOwnershipError();
  }

  const segments = objectPath.split('/');
  if (
    segments.length !== 4 ||
    segments[0] !== 'prescriptions' ||
    segments[1] !== owner.userId ||
    segments[2] !== owner.prescriptionId ||
    !isSafeSegment(segments[3])
  ) {
    throw new PhotoOwnershipError();
  }

  return objectPath;
}

/**
 * Delete one of the current user's prescription photos.
 *
 * The URL must resolve to an object the user owns for this prescription, or
 * `PhotoOwnershipError` is thrown and nothing is deleted. An object that is
 * already gone counts as deleted, so a retry after a partial failure is safe.
 * Other Storage failures are rethrown with only their code.
 */
export async function deletePrescriptionPhoto(photoUrl: unknown, owner: PhotoOwner): Promise<void> {
  const storage = getFirebaseStorage();
  const path = resolveOwnedPhotoPath(photoUrl, owner, storage.app.options.storageBucket);

  try {
    await deleteObject(ref(storage, path));
  } catch (error) {
    const code = safeFirebaseErrorCode(error);
    if (code === 'storage/object-not-found') {
      return;
    }
    throw new PhotoCleanupError(1, code);
  }
}

/**
 * Delete every photo linked to one prescription before its record goes.
 *
 * References that fail the ownership check are skipped and never deleted.
 * If any owned photo cannot be deleted, `PhotoCleanupError` is thrown once
 * every attempt has settled, and the caller must keep the record so the
 * references survive for a retry.
 */
export async function deletePrescriptionPhotos(
  owner: PhotoOwner,
  photoUrls: unknown
): Promise<PhotoCleanupResult> {
  const entries = Array.isArray(photoUrls) ? photoUrls : photoUrls == null ? [] : [photoUrls];
  const unique = Array.from(new Set(entries));

  let skipped = 0;
  const owned: unknown[] = [];
  const storage = getFirebaseStorage();
  for (const entry of unique) {
    try {
      resolveOwnedPhotoPath(entry, owner, storage.app.options.storageBucket);
      owned.push(entry);
    } catch {
      skipped += 1;
    }
  }

  const results = await Promise.allSettled(owned.map((entry) => deletePrescriptionPhoto(entry, owner)));
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');

  if (skipped > 0) {
    console.warn(`[Delete photos] skipped ${skipped} reference(s) outside this prescription`);
  }

  if (failures.length > 0) {
    const reason: unknown = failures[0].reason;
    const firstCode = reason instanceof PhotoCleanupError ? reason.code : safeFirebaseErrorCode(reason);
    console.error(`[Delete photos] failed for ${failures.length} photo(s) (code: ${firstCode})`);
    throw new PhotoCleanupError(failures.length, firstCode);
  }

  return { deleted: owned.length, skipped };
}
