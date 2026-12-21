/**
 * Privacy-safe diagnostics for Cloud Functions logs.
 *
 * Firebase and network errors can carry personal data: auth errors include
 * `customData.email`, Firestore and Storage errors include document paths,
 * user IDs and download URLs, and messages often echo the request. Never pass
 * an error object, a prescription or a user to `console.*` or the functions logger. Log a fixed
 * context label and the code from `safeErrorCode` instead.
 */

// Firebase style codes such as `auth/invalid-email` or `permission-denied`.
const FIREBASE_CODE = /^[a-z][a-z0-9-]{0,47}(\/[a-z0-9-]{1,48})?$/;
// Node and browser system codes such as `ECONNRESET`.
const SYSTEM_CODE = /^[A-Z][A-Z0-9_]{1,31}$/;
// Built-in error class names such as `TypeError`.
const ERROR_NAME = /^[A-Z][A-Za-z]{0,40}Error$/;

/**
 * Returns a short code that is safe to log: a known-format error code, an
 * HTTP status, an error class name, or `unknown`. Free text is never returned.
 */
export function safeErrorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    const { code, name } = error as { code?: unknown; name?: unknown };
    if (typeof code === 'number' && Number.isInteger(code) && code >= 0 && code < 1000) {
      return String(code);
    }
    if (typeof code === 'string' && (FIREBASE_CODE.test(code) || SYSTEM_CODE.test(code))) {
      return code;
    }
    if (typeof name === 'string' && ERROR_NAME.test(name)) {
      return name;
    }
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
