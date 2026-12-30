import { useState } from 'react';
import { Modal } from './Modal';
import { User } from 'firebase/auth';
import { accountDeleteErrorMessage, deleteAccountAndData } from '../services/userDataService';
import { ReauthenticateModal } from './ReauthenticateModal';
import { logSafeError } from '../utils/safeLog';

interface DeleteAccountModalProps {
  user: User;
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  onError: (message: string) => void;
}

export function DeleteAccountModal(props: DeleteAccountModalProps) {
  if (!props.isOpen) return null;
  return <OpenDeleteAccountModal key={props.user.uid} {...props} />;
}

function OpenDeleteAccountModal({
  user,
  onClose,
  onConfirm,
  onError,
}: DeleteAccountModalProps) {
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [showReauthModal, setShowReauthModal] = useState(false);
  const requiredText = 'DELETE';

  const handleReauthSuccess = async () => {
    setShowReauthModal(false);
    setIsDeleting(true);
    try {
      await deleteAccountAndData(user);
    } catch (error) {
      logSafeError('Error deleting account', error);
      setIsDeleting(false);
      onError(accountDeleteErrorMessage(error));
      return;
    }

    try {
      await onConfirm();
    } catch (error) {
      logSafeError('Sign out after account deletion', error);
    }
    onClose();
  };

  return (
    <Modal isOpen onClose={onClose} closeOnBackdropClick={!isDeleting && !showReauthModal} maxWidth="lg" contentClassName="p-8">
        <h2 className="text-2xl font-semibold mb-2 text-red-600 dark:text-red-400">Delete Account</h2>
        <p className="text-lg mb-4 text-gray-700 dark:text-gray-300">
          Are you sure you want to delete your account?
        </p>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">
          This action cannot be undone. All your prescriptions, categories, photos, dose logs and settings will be permanently deleted. You’ll be asked to sign in again first.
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
            disabled={isDeleting || showReauthModal}
          />
        </div>

        <div className="flex justify-end gap-4">
          <button
            type="button"
            onClick={onClose}
            disabled={isDeleting || showReauthModal}
            className="bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold py-2 px-6 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Cancel
          </button>
          <button
            onClick={() => setShowReauthModal(true)}
            disabled={isDeleting || showReauthModal || confirmText !== requiredText}
            className="bg-red-600 text-white font-bold py-2 px-6 rounded-lg hover:bg-red-700 shadow-md focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isDeleting ? 'Deleting...' : 'Delete Account'}
          </button>
        </div>

      {showReauthModal && (
        <ReauthenticateModal
          user={user}
          isOpen
          onClose={() => setShowReauthModal(false)}
          onSuccess={handleReauthSuccess}
          onError={(message) => {
            setShowReauthModal(false);
            onError(message);
          }}
        />
      )}
    </Modal>
  );
}
