import {
  signInWithPopup,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithCustomToken,
  onAuthStateChanged,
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
  if (user.emailVerified) {
    await user.getIdToken(true);
  }
  return user.emailVerified;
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

/**
 * Re-authenticate user with password (for email/password users)
 */
export async function reauthenticateWithPassword(user: User, password: string): Promise<void> {
  if (!user.email) {
    throw new Error('User email is required for re-authentication');
  }
  const credential = EmailAuthProvider.credential(user.email, password);
  await reauthenticateWithCredential(user, credential);
}

/**
 * Re-authenticate user with Google (for Google sign-in users)
 */
export async function reauthenticateWithGoogle(user: User): Promise<void> {
  const provider = new GoogleAuthProvider();
  await reauthenticateWithPopup(user, provider);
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

/**
 * Subscribe to auth state changes
 */
export function onAuthStateChange(
  callback: (user: User | null) => void
): () => void {
  const auth = getFirebaseAuth();
  return onAuthStateChanged(auth, callback);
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
 * Delete the current user account
 * Note: This will also delete all user data from Firestore
 */
export async function deleteAccount(user: User): Promise<void> {
  await deleteUser(user);
}

