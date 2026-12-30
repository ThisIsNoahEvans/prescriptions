import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { PhotoCleanupError } from './deletionErrors';
import { safeErrorCode } from '../utils/safeLog';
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

/** The outcome of removing every photo linked to one prescription. */
export interface PhotoCleanupResult {
  /** Objects deleted now, or already absent from a previous attempt. */
  deleted: number;
  /** References that failed ownership checks and were left untouched. */
  skipped: number;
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
  expectedBucket: string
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

  if (!expectedBucket || bucket !== expectedBucket) {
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

async function deletePhoto(path: string): Promise<void> {
  try {
    await deleteObject(ref(getFirebaseStorage(), path));
  } catch (error) {
    // An interrupted attempt may already have removed this object.
    if (safeErrorCode(error) !== 'storage/object-not-found') throw error;
  }
}

/** Never delete foreign references. Keep the record if any owned delete fails. */
export async function deletePrescriptionPhotos(
  owner: PhotoOwner,
  photoUrls: unknown
): Promise<PhotoCleanupResult> {
  const entries = Array.isArray(photoUrls) ? photoUrls : photoUrls == null ? [] : [photoUrls];
  if (!entries.length) return { deleted: 0, skipped: 0 };

  const bucket = getFirebaseStorage().app.options.storageBucket;
  if (!bucket) throw new PhotoCleanupError(entries.length, 'unknown');

  const paths = new Set<string>();
  let skipped = 0;
  for (const entry of entries) {
    try {
      paths.add(resolveOwnedPhotoPath(entry, owner, bucket));
    } catch (error) {
      if (!(error instanceof PhotoOwnershipError)) throw error;
      skipped++;
    }
  }

  const results = await Promise.allSettled(Array.from(paths, deletePhoto));
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failures.length) {
    throw new PhotoCleanupError(failures.length, safeErrorCode(failures[0].reason));
  }
  return { deleted: paths.size, skipped };
}
