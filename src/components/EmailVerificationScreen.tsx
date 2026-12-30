import { useCallback, useEffect, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import { deleteUnverifiedAccount, refreshAccountSession, sendVerificationEmail, signOutAuth } from '../services/authService';
import { logSafeError, safeErrorCode } from '../utils/safeLog';

interface EmailVerificationScreenProps {
  user: User;
  onVerified: () => void;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
}

/**
 * Shown instead of the tracker while a signed-in account's email address is
 * unverified, for new registrations and restored sessions alike. Matches the
 * iOS EmailVerificationView: check again, resend or sign out.
 */
export function EmailVerificationScreen({ user, onVerified, onError, onSuccess }: EmailVerificationScreenProps) {
  const [isChecking, setIsChecking] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const checking = useRef(false);

  const check = useCallback(
    async (quiet: boolean) => {
      if (checking.current) return;
      checking.current = true;
      if (!quiet) setIsChecking(true);
      try {
        if (await refreshAccountSession(user)) {
          onVerified();
          onSuccess('Email verified. Welcome!');
        } else if (!quiet) {
          onError('This address is still unverified. Open the latest link in your email and try again.');
        }
      } catch (error) {
        logSafeError('Email verification check', error);
        if (!quiet) onError('Could not check verification. Check your connection and try again.');
      } finally {
        checking.current = false;
        if (!quiet) setIsChecking(false);
      }
    },
    [user, onVerified, onError, onSuccess]
  );

  // Pick up a link opened in another tab or device when the user returns.
  useEffect(() => {
    if (confirmDelete) return;
    const onReturn = () => {
      if (document.visibilityState === 'visible') void check(true);
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [check, confirmDelete]);

  const handleResend = async () => {
    setIsResending(true);
    try {
      await sendVerificationEmail(user);
      onSuccess('Check your inbox for the new link.');
    } catch (error) {
      logSafeError('Resend verification email', error);
      if (safeErrorCode(error) === 'auth/too-many-requests') {
        onError('Too many requests. Please wait a few minutes before requesting another verification email.');
      } else {
        onError('Error sending verification email. Please try again.');
      }
    } finally {
      setIsResending(false);
    }
  };

  const handleSignOut = async () => {
    setIsSigningOut(true);
    try {
      await signOutAuth();
    } catch (error) {
      logSafeError('Sign out from verification screen', error);
      onError('Error signing out. Please try again.');
      setIsSigningOut(false);
    }
  };

  const busy = isChecking || isResending || isSigningOut;
  const buttonBase =
    'w-full font-bold py-3 px-6 rounded-lg shadow-md focus:outline-none focus:ring-2 focus:ring-offset-2 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed';

  if (confirmDelete) {
    return (
      <form className="mx-auto max-w-md space-y-4 rounded-xl bg-white p-6 dark:bg-gray-800 dark:text-white"
        onSubmit={async (event) => {
          event.preventDefault();
          const password = new FormData(event.currentTarget).get('password');
          if (deleting || typeof password !== 'string' || !password) return;
          setDeleting(true);
          try {
            await deleteUnverifiedAccount(user, password);
            onSuccess('Account deleted.');
          } catch (error) {
            logSafeError('Delete unverified account', error);
            onError('Couldn’t finish deleting this account. Check your password and connection, then try again.');
            setDeleting(false);
          }
        }}>
        <h2 className="text-xl font-semibold">Delete this account?</h2>
        <p className="break-words">This permanently deletes your sign-in for {user.email} and all your
          Prescription Tracker records and photos. You can’t undo this.</p>
        <label className="block">
          Enter your password to confirm
          <input type="password" autoComplete="current-password" required name="password" disabled={deleting}
            className="mt-1 w-full rounded-lg border p-3 dark:bg-gray-700" />
        </label>
        <button type="button" disabled={deleting} className={buttonBase} onClick={() => setConfirmDelete(false)}>
          Cancel
        </button>
        <button type="submit" disabled={deleting} className={`${buttonBase} bg-red-700 text-white`}>
          {deleting ? 'Deleting…' : 'Permanently Delete Account'}
        </button>
      </form>
    );
  }

  return (
    <div className="bg-white dark:bg-gray-800 p-8 rounded-2xl shadow-lg border border-gray-200 dark:border-gray-700 max-w-xl mx-auto">
      <h2 className="text-2xl font-semibold text-gray-900 dark:text-white mb-4 text-center">Verify Your Email</h2>
      <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4 mb-6">
        <p className="text-blue-800 dark:text-blue-200 text-sm mb-2">
          <strong>Check your inbox</strong>
        </p>
        <p className="text-blue-700 dark:text-blue-300 text-sm mb-4 break-words">
          Open the verification link for <strong>{user.email}</strong>, then return here to access your
          prescriptions. Reminder emails start only after the address is verified.
        </p>
        <p className="text-blue-600 dark:text-blue-400 text-xs">
          Didn’t receive it? Check your spam folder or resend the email.
        </p>
      </div>

      <div className="space-y-3">
        <button
          onClick={() => void check(false)}
          disabled={busy}
          className={`${buttonBase} bg-blue-600 text-white hover:bg-blue-700 focus:ring-blue-500`}
        >
          {isChecking ? 'Checking...' : 'I’ve Verified My Email'}
        </button>
        <button
          onClick={handleResend}
          disabled={busy}
          className={`${buttonBase} bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 hover:bg-gray-300 dark:hover:bg-gray-600 focus:ring-gray-500`}
        >
          {isResending ? 'Sending...' : 'Resend Verification Email'}
        </button>
        <button
          onClick={handleSignOut}
          disabled={busy}
          className={`${buttonBase} bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 hover:bg-gray-300 dark:hover:bg-gray-600 focus:ring-gray-500`}
        >
          {isSigningOut ? 'Signing out...' : 'Sign Out'}
        </button>
        {user.providerData.some(provider => provider.providerId === 'password') && (
          <button type="button" onClick={() => setConfirmDelete(true)} disabled={busy}
            className="w-full py-2 text-sm text-red-700 dark:text-red-400 hover:underline">
            Delete this account
          </button>
        )}
      </div>
    </div>
  );
}
