import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { logSafeError } from './utils/safeLog';

// The verification screen cannot enumerate private records under the rules.
// Return no records or paths. Auth deletion stays in the client, last, so
// Firebase also enforces recent sign-in and cleanup can safely be retried.
export const clearUnverifiedPrescriptions = onCall(async ({ auth, data }) => {
  if (!auth) throw new HttpsError('unauthenticated', 'Sign in again.');
  const { uid, token } = auth;
  const age = Date.now() / 1000 - token.auth_time;
  if (data?.confirmUid !== uid || !uid || uid.includes('/') || uid === '.' || uid === '..' ||
      token.email_verified !== false || token.firebase.sign_in_provider !== 'password' ||
      !Number.isFinite(age) || age < -30 || age > 300) {
    throw new HttpsError('permission-denied', 'Confirm the unverified account again.');
  }
  try {
    const current = await getAuth().getUser(uid);
    if (current.disabled || current.emailVerified || !current.email || current.email !== token.email ||
        (current.tokensValidAfterTime && token.auth_time * 1000 < Date.parse(current.tokensValidAfterTime))) {
      throw new HttpsError('failed-precondition', 'Check the account and try again.');
    }

    // Never follow a stored download URL or accept a path from the caller.
    await getStorage().bucket().deleteFiles({ prefix: `prescriptions/${uid}/` });
    const db = getFirestore('prescriptions');
    const owner = db.collection('users').doc(uid);
    for (const name of ['prescriptions', 'categories', 'settings', 'doseLogs']) {
      const query = owner.collection(name).select().limit(400);
      for (;;) {
        const page = await query.get();
        if (page.empty) break;
        const batch = db.batch();
        for (const doc of page.docs) batch.delete(doc.ref);
        await batch.commit();
        if (page.size < 400) break;
      }
    }
    return { cleared: true };
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    logSafeError('Unverified account cleanup', error);
    throw new HttpsError('internal', 'Cleanup incomplete. Please retry.');
  }
});
