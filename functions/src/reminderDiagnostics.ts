import { safeErrorCode } from './utils/safeLog';

// The scheduler logs rejected errors itself. Never propagate the original
// exception, its stack or its cause across that boundary.
export async function runReminderCheck(check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } catch (error) {
    throw new Error(`Reorder check failed (code: ${safeErrorCode(error)})`);
  }
}
