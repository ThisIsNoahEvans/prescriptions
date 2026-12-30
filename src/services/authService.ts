import {
  signInWithPopup,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithCustomToken,
  onIdTokenChanged,
  User,
  signOut,
  sendEmailVerification,
  sendPasswordResetEmail,
  multiFactor,
  TotpMultiFactorGenerator,
  TotpSecret,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  EmailAuthProvider,
  getMultiFactorResolver,
  MultiFactorResolver,
  MultiFactorError,
  linkWithPopup,
  linkWithCredential,
  unlink,
  deleteUser,
} from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getFirebaseAuth } from '../firebase/config';

/**
 * Sign in with Google
 * Returns the user if successful, or throws an error with code 'auth/multi-factor-auth-required'
 * In that case, use resolveMfaSignIn to complete the sign-in
 */
export async function signInWithGoogle(): Promise<User> {
  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  try {
    const userCredential = await signInWithPopup(auth, provider);
    return userCredential.user;
  } catch (error: unknown) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'auth/multi-factor-auth-required') {
      // Re-throw with the resolver attached
      throw { ...error, resolver: getMultiFactorResolver(auth, error as MultiFactorError) };
    }
    throw error;
  }
}

/**
 * Sign in with email and password
 * Returns the user if successful, or throws an error with code 'auth/multi-factor-auth-required'
 * In that case, use resolveMfaSignIn to complete the sign-in
 */
export async function signInWithEmail(email: string, password: string): Promise<User> {
  const auth = getFirebaseAuth();
  try {
    const userCredential = await signInWithEmailAndPassword(auth, email, password);
    return userCredential.user;
  } catch (error: unknown) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'auth/multi-factor-auth-required') {
      // Re-throw with the resolver attached
      throw { ...error, resolver: getMultiFactorResolver(auth, error as MultiFactorError) };
    }
    throw error;
  }
}

/**
 * Resolve MFA sign-in with TOTP code
 */
export async function resolveMfaSignIn(
  resolver: MultiFactorResolver,
  verificationCode: string
): Promise<User> {
  const totpAssertion = TotpMultiFactorGenerator.assertionForSignIn(
    resolver.hints[0].uid,
    verificationCode
  );
  const userCredential = await resolver.resolveSignIn(totpAssertion);
  return userCredential.user;
}

/**
 * Create account with email and password.
 *
 * The new account stays signed in but unverified, so the app shows the
 * verification screen (as iOS does). `verificationSent` is false when the
 * account was created but the email could not be sent; the user can resend
 * from the verification screen.
 */
export async function createAccountWithEmail(
  email: string,
  password: string
): Promise<{ user: User; verificationSent: boolean }> {
  const auth = getFirebaseAuth();
  const userCredential = await createUserWithEmailAndPassword(auth, email, password);
  const user = userCredential.user;

  try {
    await sendEmailVerification(user);
    return { user, verificationSent: true };
  } catch {
    return { user, verificationSent: false };
  }
}

/**
 * Refresh the signed-in session in place after the user verifies their email.
 *
 * Reloads the profile, then forces a new ID token so Firestore and Storage
 * see the updated `email_verified` claim. The user is never signed out and
 * the Firestore client is not recreated, so writes still queued in it are
 * kept. Returns whether the address is now verified.
 */
export async function refreshAccountSession(user: User): Promise<boolean> {
  await user.reload();
  if (!user.emailVerified) return false;
  const token = await user.getIdTokenResult(true);
  return token.claims.email_verified === true && getFirebaseAuth().currentUser === user;
}

/**
 * Send email verification to the current user
 */
export async function sendVerificationEmail(user: User): Promise<void> {
  await sendEmailVerification(user);
}

/**
 * Send password reset email
 */
export async function sendPasswordReset(email: string): Promise<void> {
  const auth = getFirebaseAuth();
  await sendPasswordResetEmail(auth, email);
}

/**
 * Check if user has MFA enabled
 */
export function hasMFA(user: User): boolean {
  return multiFactor(user).enrolledFactors.length > 0;
}

/**
 * Get enrolled MFA factors
 */
export function getMFAFactors(user: User) {
  return multiFactor(user).enrolledFactors;
}

/**
 * Start TOTP MFA enrollment
 */
export async function startTotpMFAEnrollment(user: User): Promise<{ secret: TotpSecret; qrCodeUrl: string }> {
  const session = await multiFactor(user).getSession();
  const totpSecret = await TotpMultiFactorGenerator.generateSecret(session);
  // Generate QR code URL with account name and issuer
  const accountName = user.email || 'user';
  const issuer = 'Prescription Tracker';
  // generateQrCodeUrl takes accountName and issuer as separate string parameters
  const qrCodeUrl = totpSecret.generateQrCodeUrl(accountName, issuer);
  return { secret: totpSecret, qrCodeUrl };
}

/**
 * Complete TOTP MFA enrollment
 */
export async function completeTotpMFAEnrollment(
  user: User,
  secret: TotpSecret,
  verificationCode: string
): Promise<void> {
  const multiFactorAssertion = TotpMultiFactorGenerator.assertionForEnrollment(secret, verificationCode);
  await multiFactor(user).enroll(multiFactorAssertion, 'TOTP Authenticator');
}

// A successful first factor can still require an authenticator code.
// Only a null result means reauthentication has finished.
async function reauthenticate(request: Promise<unknown>): Promise<MultiFactorResolver | null> {
  try {
    await request;
    return null;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'auth/multi-factor-auth-required') {
      return getMultiFactorResolver(getFirebaseAuth(), error as MultiFactorError);
    }
    throw error;
  }
}

/**
 * Re-authenticate user with password (for email/password users)
 */
export async function reauthenticateWithPassword(user: User, password: string): Promise<MultiFactorResolver | null> {
  if (!user.email) {
    throw new Error('User email is required for re-authentication');
  }
  const credential = EmailAuthProvider.credential(user.email, password);
  return reauthenticate(reauthenticateWithCredential(user, credential));
}

/**
 * Re-authenticate user with Google (for Google sign-in users)
 */
export async function reauthenticateWithGoogle(user: User): Promise<MultiFactorResolver | null> {
  const provider = new GoogleAuthProvider();
  return reauthenticate(reauthenticateWithPopup(user, provider));
}

/**
 * Unenroll MFA factor
 */
export async function unenrollMFA(user: User, factorUid: string): Promise<void> {
  await multiFactor(user).unenroll(
    multiFactor(user).enrolledFactors.find((f) => f.uid === factorUid)!
  );
}

/**
 * Sign in with a custom token
 */
export async function signInWithCustomTokenAuth(token: string): Promise<User> {
  const auth = getFirebaseAuth();
  const userCredential = await signInWithCustomToken(auth, token);
  return userCredential.user;
}

/**
 * Sign out
 */
export async function signOutAuth(): Promise<void> {
  const auth = getFirebaseAuth();
  await signOut(auth);
}

// Firebase mutates the User in place during reload. Snapshot the decision
// separately so a failed token refresh cannot unlock the tracker on re-render.
export interface Session {
  user: User | null;
  verified: boolean;
}

export function onAuthStateChange(callback: (session: Session) => void): () => void {
  let revision = 0;
  const unsubscribe = onIdTokenChanged(getFirebaseAuth(), async (user) => {
    const current = ++revision;
    let verified = false;
    if (user?.emailVerified) {
      try {
        const token = await user.getIdTokenResult();
        verified = token.claims.email_verified === true;
      } catch {
        // Stay on the verification screen with an explicit retry.
      }
    }
    if (current === revision) callback({ user, verified });
  });
  return () => {
    revision++;
    unsubscribe();
  };
}

/**
 * Link Google provider to current user account
 */
export async function linkGoogleProvider(user: User): Promise<User> {
  const provider = new GoogleAuthProvider();
  const userCredential = await linkWithPopup(user, provider);
  return userCredential.user;
}

/**
 * Link email/password provider to current user account
 */
export async function linkEmailPasswordProvider(
  user: User,
  email: string,
  password: string
): Promise<User> {
  const credential = EmailAuthProvider.credential(email, password);
  const userCredential = await linkWithCredential(user, credential);
  return userCredential.user;
}

/**
 * Unlink a provider from the current user account
 */
export async function unlinkProvider(user: User, providerId: string): Promise<User> {
  return await unlink(user, providerId);
}

/**
 * Delete the Auth identity only, after the caller has removed linked data.
 */
export async function deleteAccount(user: User): Promise<void> {
  await deleteUser(user);
}


// An unverified user cannot list records. Let the server clear only this
// account's tracker data, then let Firebase Auth enforce recent login again.
export async function deleteUnverifiedAccount(user: User, password: string): Promise<void> {
  const auth = getFirebaseAuth();
  await reauthenticateWithPassword(user, password);
  if (auth.currentUser !== user || user.emailVerified) throw new Error('Account changed');
  const clear = httpsCallable<{ confirmUid: string }, { cleared: boolean }>(
    getFunctions(auth.app), 'clearUnverifiedPrescriptions'
  );
  const result = await clear({ confirmUid: user.uid });
  if (result.data.cleared !== true || auth.currentUser !== user) throw new Error('Cleanup incomplete');
  await deleteUser(user);
}
