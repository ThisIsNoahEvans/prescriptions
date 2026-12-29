import { useState, FormEvent } from 'react';
import { Modal } from './Modal';
import { TabletIconPicker } from './TabletIconPicker';
import type { Prescription, TabletIcon } from '../types';
import { DEFAULT_TABLET_ICON, normalizeTabletIcon } from '../utils/tabletIcon';
import { logSafeError } from '../utils/safeLog';

interface TabletIconModalProps {
  prescription: Prescription | null;
  isOpen: boolean;
  onClose: () => void;
  onSave: (prescriptionId: string, icon: TabletIcon | null) => Promise<void>;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
}

export function TabletIconModal(props: TabletIconModalProps) {
  if (!props.isOpen || !props.prescription) return null;
  return <OpenTabletIconModal key={props.prescription.id} {...props} prescription={props.prescription} />;
}

function OpenTabletIconModal({
  prescription,
  onClose,
  onSave,
  onError,
  onSuccess,
}: TabletIconModalProps & { prescription: Prescription }) {
  const [draft, setDraft] = useState<TabletIcon>(prescription.tabletIcon ?? DEFAULT_TABLET_ICON);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const normalized = normalizeTabletIcon(draft);
    if (!normalized) {
      onError('Please choose a valid tablet icon.');
      return;
    }

    setIsSubmitting(true);
    try {
      await onSave(prescription.id, normalized);
      onSuccess(`Tablet icon saved for ${prescription.name}.`);
      onClose();
    } catch (error) {
      logSafeError('Error saving tablet icon', error);
      onError('Error saving tablet icon. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRemove = async () => {
    setIsSubmitting(true);
    try {
      await onSave(prescription.id, null);
      onSuccess(`Tablet icon removed from ${prescription.name}.`);
      onClose();
    } catch (error) {
      logSafeError('Error removing tablet icon', error);
      onError('Error removing tablet icon. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      maxWidth="xl"
      contentClassName="p-6 sm:p-8"
      closeOnBackdropClick={!isSubmitting}
    >
      <div className="flex justify-between items-start mb-4">
        <div>
          <h2 className="text-2xl font-semibold text-gray-900 dark:text-white">
            Tablet Icon
          </h2>
          <p className="text-lg text-gray-700 dark:text-gray-300 mt-1">
            {prescription.name}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={isSubmitting}
          className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors disabled:opacity-50"
          aria-label="Close"
        >
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        <TabletIconPicker
          value={draft}
          onChange={setDraft}
          disabled={isSubmitting}
          idPrefix="modal-tablet-icon"
        />

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div>
            {prescription.tabletIcon && (
              <button
                type="button"
                onClick={handleRemove}
                disabled={isSubmitting}
                className="text-sm font-medium text-red-600 dark:text-red-400 hover:underline disabled:opacity-50"
              >
                Remove Icon
              </button>
            )}
          </div>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold py-2 px-5 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="bg-blue-600 text-white font-bold py-2 px-5 rounded-lg hover:bg-blue-700 shadow-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSubmitting ? 'Saving...' : 'Save Icon'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
