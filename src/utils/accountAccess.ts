/**
 * What a signed-in account may see. Mirrors `AccountAccess` in the iOS app
 * (ios/Core/Vault.swift).
 *
 * Signing in proves the password, not ownership of the address that will
 * receive reminder email. Password accounts start unverified and must stay on
 * the verification screen, for new and restored sessions alike. Google
 * sign-ins arrive with a verified address.
 */
export type AccountAccess = 'signedOut' | 'verifyEmail' | 'verified';

export function accountAccess(user: { uid: string; emailVerified: boolean } | null): AccountAccess {
  if (!user) return 'signedOut';
  return user.emailVerified ? 'verified' : 'verifyEmail';
}
