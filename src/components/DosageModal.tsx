import { useState, FormEvent } from 'react';
import { Modal } from './Modal';
import { DoseScheduleEditor } from './DoseScheduleEditor';
import type { DoseChange, Prescription } from '../types';
import { civilDayFromStoredDate, formatCivilDay } from '../utils/civilDay';
import { formatDisplayDate, storedDateToLocal } from '../utils/dateUtils';
import { calculateSupplyInfo } from '../utils/supplyCalculator';
import {
  type DoseChangeDraft,
  doseChangesToDrafts,
  formatDailyDose,
  formatDoseLabel,
  validateAndBuildDoseChanges,
} from '../utils/dosage';
import { logSafeError } from '../utils/safeLog';

interface DosageModalProps {
  prescription: Prescription | null;
  isOpen: boolean;
  onClose: () => void;
  onSave: (prescriptionId: string, doseChanges: DoseChange[]) => Promise<void>;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
}

export function DosageModal(props: DosageModalProps) {
  if (!props.isOpen || !props.prescription) return null;
  return <OpenDosageModal key={props.prescription.id} {...props} prescription={props.prescription} />;
}

function OpenDosageModal({
  prescription,
  onClose,
  onSave,
  onError,
  onSuccess,
}: DosageModalProps & { prescription: Prescription }) {
  const [drafts, setDrafts] = useState<DoseChangeDraft[]>(() => doseChangesToDrafts(prescription.doseChanges));
  const [isSubmitting, setIsSubmitting] = useState(false);

  const startDay = civilDayFromStoredDate(prescription.startDate.toDate());
  const startDateStr = formatCivilDay(startDay);
  const startDisplayDate = formatDisplayDate(storedDateToLocal(prescription.startDate.toDate()));
  const initialDailyDoseStr = formatDailyDose(prescription.dailyDose);

  const previewValidation = validateAndBuildDoseChanges(drafts, startDateStr);
  const previewSupply = previewValidation.ok
    ? calculateSupplyInfo({
        ...prescription,
        doseChanges:
          previewValidation.doseChanges.length > 0 ? previewValidation.doseChanges : undefined,
      })
    : null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    const result = validateAndBuildDoseChanges(drafts, startDateStr);
    if (!result.ok) {
      onError(result.error);
      return;
    }

    setIsSubmitting(true);
    try {
      await onSave(prescription.id, result.doseChanges);
      onSuccess(`Dosage schedule updated for ${prescription.name}.`);
      onClose();
    } catch (error) {
      logSafeError('Error updating dosage schedule', error);
      onError('Error updating dosage schedule. Please try again.');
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
            Dosage Schedule
          </h2>
          <p className="text-lg text-gray-700 dark:text-gray-300 mt-1">{prescription.name}</p>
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

      <div className="mb-5 p-3.5 bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-200 dark:border-gray-600">
        <p className="text-xs font-medium text-gray-500 dark:text-gray-400">Starting Dose</p>
        <p className="text-base font-semibold text-gray-900 dark:text-white mt-0.5">
          {formatDoseLabel(prescription.dailyDose)}{' '}
          <span className="text-sm font-normal text-gray-600 dark:text-gray-300">
            from {startDisplayDate}
          </span>
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        <DoseScheduleEditor
          startDate={startDateStr}
          initialDailyDose={initialDailyDoseStr}
          drafts={drafts}
          onChange={setDrafts}
          disabled={isSubmitting}
          idPrefix="modal-dose-change"
        />

        {previewSupply && (
          <div className="p-3.5 bg-gray-50 dark:bg-gray-700/80 rounded-lg border border-gray-200 dark:border-gray-600 text-sm">
            <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">
              Updated Estimate
            </p>
            <p className="text-gray-800 dark:text-gray-200">
              Active dose: <span className="font-semibold">{formatDoseLabel(previewSupply.currentDailyDose)}</span>
              {' · '}
              Reorder: <span className="font-semibold">{formatDisplayDate(previewSupply.reorderDate)}</span>
              {' · '}
              Run out: <span className="font-semibold">{formatDisplayDate(previewSupply.runOutDate)}</span>
            </p>
          </div>
        )}

        <div className="flex justify-end gap-3 pt-2">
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
            {isSubmitting ? 'Saving...' : 'Save Schedule'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
