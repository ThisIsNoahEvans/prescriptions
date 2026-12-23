// A plausible-looking code may itself be a document ID or credential.
// Only emit recognised constants and numeric gRPC or HTTP error statuses.
const knownCodes = new Set([
  'auth/email-already-in-use', 'auth/invalid-credential', 'auth/invalid-email',
  'auth/network-request-failed', 'auth/requires-recent-login', 'auth/too-many-requests',
  'auth/user-disabled', 'auth/user-not-found', 'auth/weak-password',
  'auth/invalid-verification-code', 'auth/wrong-password', 'auth/email-not-verified',
  'storage/object-not-found', 'storage/unauthorized', 'permission-denied',
  'invalid-argument', 'not-found', 'unauthenticated', 'unavailable',
  'deadline-exceeded', 'resource-exhausted', 'ECONNRESET', 'ETIMEDOUT',
]);

export function safeErrorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    const { code } = error as { code?: unknown };
    if (typeof code === 'number' && Number.isInteger(code) &&
        ((code >= 1 && code <= 16) || (code >= 400 && code <= 599))) {
      return String(code);
    }
    if (typeof code === 'string' && knownCodes.has(code)) return code;
    if (error instanceof TypeError) return 'TypeError';
    if (error instanceof RangeError) return 'RangeError';
  }
  return 'unknown';
}

/**
 * Logs a failure with a fixed context label and a safe code only.
 * `context` must be a constant string, never built from user data.
 */
export function logSafeError(context: string, error: unknown): void {
  console.error(`[${context}] failed (code: ${safeErrorCode(error)})`);
}
