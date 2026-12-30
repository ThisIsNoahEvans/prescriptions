// Keep this exclusive limit aligned with storage.rules.
const PHOTO_SIZE_LIMIT = 5 * 1024 * 1024;

export function getPrescriptionPhotoSizeError(file: File): string | null {
  return file.size >= PHOTO_SIZE_LIMIT ? 'Photo must be smaller than 5 MiB.' : null;
}
