import type { UserRecord } from 'firebase-admin/auth';
import { logSafeError } from './utils/safeLog';

type Account = Pick<UserRecord, 'email' | 'displayName' | 'disabled' | 'emailVerified'>;
type Recipient = { email: string; name: string };
type Counts = { emailsSent: number; errors: number };

// Look up the current Auth record on every run. Read settings and prescription
// details only inside the callback, once we know who may receive them.
export async function processReminderAccount(
  lookup: () => Promise<Account>,
  deliver: (recipient: Recipient) => Promise<Counts>
): Promise<Counts & { skipped: number }> {
  let account: Account;
  try {
    account = await lookup();
  } catch (error) {
    logSafeError('Reminder account lookup', error);
    return { emailsSent: 0, errors: 1, skipped: 1 };
  }
  const email = account.email?.trim();
  if (!email || account.disabled !== false || account.emailVerified !== true) {
    return { emailsSent: 0, errors: 0, skipped: 1 };
  }
  const result = await deliver({ email, name: account.displayName || email.split('@')[0] || 'there' });
  return { ...result, skipped: 0 };
}
