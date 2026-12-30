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

export class PrescriptionChangedError extends Error {
  constructor() {
    super('This prescription changed while it was being deleted, so it was kept. Please try again.');
    this.name = 'PrescriptionChangedError';
  }
}

export function prescriptionDeleteErrorMessage(error: unknown): string {
  if (error instanceof PhotoCleanupError) {
    const photos = error.failed === 1 ? '1 of its photos' : `${error.failed} of its photos`;
    return `Couldn't delete ${photos}, so the prescription was kept. Please try again.`;
  }
  if (error instanceof PrescriptionChangedError) {
    return error.message;
  }
  return 'Error deleting prescription. Please try again.';
}
