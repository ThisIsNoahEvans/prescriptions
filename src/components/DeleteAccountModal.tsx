import { useState, useEffect, useRef } from 'react';
import { Modal } from './Modal';
import { User } from 'firebase/auth';
import { accountDeleteErrorMessage, deleteAccountAndData } from '../services/userDataService';
import { safeFirebaseErrorCode } from '../services/storageService';
import { ReauthenticateModal } from './ReauthenticateModal';

interface DeleteAccountModalProps {
  user: User;
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  onError: (message: string) => void;
}

export function DeleteAccountModal({
  user,
  isOpen,
  onClose,
  onConfirm,
  onError,
}: DeleteAccountModalProps) {
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [showReauthModal, setShowReauthModal] = useState(false);
  // Set once re-authentication succeeds, so the re-auth modal closing itself
  // afterwards is not mistaken for the user cancelling.
  const reauthenticatedRef = useRef(false);
  const requiredText = 'DELETE';

  useEffect(() => {
    if (isOpen) {
      setConfirmText('');
    }
  }, [isOpen]);

  // Deletion only ever starts here, after re-authentication has succeeded.
  // Photos, records and settings go first and the Auth account last, so an
  // interrupted or failed run leaves an account the user can retry from.
  const performDelete = async () => {
    setIsDeleting(true);
    try {
      await deleteAccountAndData(user);
    } catch (error) {
      console.error(`[Delete account] failed (code: ${safeFirebaseErrorCode(error)})`);
      onError(accountDeleteErrorMessage(error));
      setIsDeleting(false);
      return;
    }

    // The account is gone: let the parent sign out and tidy up.
    try {
      await onConfirm();
    } catch (error) {
      console.error(`[Delete account] sign-out after delete failed (code: ${safeFirebaseErrorCode(error)})`);
    }
    setIsDeleting(false);
    onClose();
  };

  const handleConfirm = () => {
    if (confirmText !== requiredText) {
      onError(`Please type "${requiredText}" to confirm.`);
      return;
    }

    // Always re-authenticate first. Nothing is deleted until it succeeds.
    reauthenticatedRef.current = false;
    setShowReauthModal(true);
  };

  const handleReauthSuccess = () => {
    reauthenticatedRef.current = true;
    setShowReauthModal(false);
    void performDelete();
  };

  const handleReauthCancel = () => {
    // Cancelled or dismissed before re-authenticating: delete nothing.
    setShowReauthModal(false);
    if (!reauthenticatedRef.current) {
      setIsDeleting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} maxWidth="lg" contentClassName="p-8">
        <h2 className="text-2xl font-semibold mb-2 text-red-600 dark:text-red-400">Delete Account</h2>
        <p className="text-lg mb-4 text-gray-700 dark:text-gray-300">
          Are you sure you want to delete your account?
        </p>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">
          This action cannot be undone. All your prescriptions, categories, photos, settings, and account data will be permanently deleted. You'll be asked to sign in again first.
        </p>

        <div className="mb-6">
          <label
            htmlFor="confirm-delete"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2"
          >
            Type <strong>{requiredText}</strong> to confirm:
          </label>
          <input
            type="text"
            id="confirm-delete"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-red-500 focus:border-red-500 dark:bg-gray-700 dark:text-white"
            placeholder={requiredText}
            disabled={isDeleting}
          />
        </div>

        <div className="flex justify-end gap-4">
          <button
            type="button"
            onClick={onClose}
            disabled={isDeleting}
            className="bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold py-2 px-6 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Cancel
          </button>
          <button
            onClick={handleConfirm}
            disabled={isDeleting || showReauthModal || confirmText !== requiredText}
            className="bg-red-600 text-white font-bold py-2 px-6 rounded-lg hover:bg-red-700 shadow-md focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isDeleting ? 'Deleting...' : 'Delete Account'}
          </button>
        </div>

      <ReauthenticateModal
        user={user}
        isOpen={showReauthModal}
        onClose={handleReauthCancel}
        onSuccess={handleReauthSuccess}
        onError={(message) => {
          // Re-authentication failed: nothing has been deleted.
          onError(message);
          handleReauthCancel();
        }}
      />
    </Modal>
  );
}

