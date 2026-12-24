import { FormEvent, useState } from 'react';
import { Timestamp } from 'firebase/firestore';
import { Modal } from './Modal';
import { Delivery, Prescription } from '../types';
import {
  DeliveryChangedError,
  type DeliveryValues,
  isValidDeliveryQuantity,
  MAX_CORRECTED_QUANTITY,
} from '../services/deliveryLog';
import { civilDayFromStoredDate, formatCivilDay } from '../utils/civilDay';
import { formatDisplayDate, storedDateToLocal } from '../utils/dateUtils';
import { resolveDeliveries } from '../utils/deliveryCorrections';
import { logSafeError } from '../utils/safeLog';

interface DeliveryLogsModalProps {
  prescription: Prescription | null;
  isOpen: boolean;
  onClose: () => void;
  onCorrect: (
    prescriptionId: string,
    deliveryId: string,
    seen: DeliveryValues,
    next: DeliveryValues
  ) => Promise<void>;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
}

/** The entry being changed, with the values shown when the change started. */
interface OpenChange {
  delivery: Delivery;
  kind: 'edit' | 'remove';
  date: string;
  quantity: string;
}

const displayStoredDate = (date: Timestamp) => formatDisplayDate(storedDateToLocal(date.toDate()));

const secondaryButton =
  'bg-gray-200 dark:bg-gray-600 text-gray-800 dark:text-gray-200 font-bold py-2 px-4 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-500 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed';
const inputClass =
  'w-full p-3 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-800 dark:text-white';

export function DeliveryLogsModal({
  prescription,
  isOpen,
  onClose,
  onCorrect,
  onError,
  onSuccess,
}: DeliveryLogsModalProps) {
  const [change, setChange] = useState<OpenChange | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  if (!prescription) {
    return null;
  }

  // Sort logs by date (newest first)
  const sortedLogs = resolveDeliveries(prescription.supplyLog, prescription.supplyCorrections)
    .sort((a, b) => b.date.toMillis() - a.date.toMillis());
  const counted = sortedLogs.filter((log) => !log.removed);
  const totalDelivered = counted.reduce((sum, log) => sum + log.quantity, 0);

  const startDate = formatDisplayDate(storedDateToLocal(prescription.startDate.toDate()));

  const openChange = (delivery: Delivery, kind: OpenChange['kind']) => {
    setChange({
      delivery,
      kind,
      date: formatCivilDay(civilDayFromStoredDate(delivery.date.toDate())),
      quantity: delivery.quantity.toString(),
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!change) return;
    const { delivery: seen, kind } = change;

    let next: DeliveryValues = { date: seen.date, quantity: 0 };
    if (kind === 'edit') {
      const date = new Date(change.date);
      const quantity = Number(change.quantity);
      if (
        isNaN(date.getTime())
        || !isValidDeliveryQuantity(quantity)
        || quantity > MAX_CORRECTED_QUANTITY
      ) {
        onError('Please enter a valid date and a whole number of tablets, up to 1,000,000.');
        return;
      }
      next = { date: Timestamp.fromDate(date), quantity };
      if (next.date.isEqual(seen.date) && quantity === seen.quantity) {
        setChange(null);
        return;
      }
    }

    setIsSaving(true);
    try {
      await onCorrect(prescription.id, seen.id, seen, next);
      setChange(null);
      onSuccess(kind === 'edit'
        ? 'Delivery corrected.'
        : 'Delivery removed. It no longer counts towards your stock.');
    } catch (error) {
      if (error instanceof DeliveryChangedError) {
        // The log updates by itself, so start again from what it shows now.
        setChange(null);
        onError('This delivery was changed on another device. Check the log and try again.');
      } else {
        logSafeError('Error correcting delivery', error);
        onError('Could not save the change. Check your connection and try again.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} maxWidth="2xl" contentClassName="p-8" closeOnBackdropClick={!isSaving}>
        <div className="flex justify-between items-start mb-6">
          <div>
            <h2 className="text-2xl font-semibold mb-2 text-gray-900 dark:text-white">
              Delivery Logs
            </h2>
            <p className="text-lg text-gray-700 dark:text-gray-300">
              {prescription.name}
            </p>
          </div>
          <button
            onClick={onClose}
            disabled={isSaving}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors"
            aria-label="Close"
          >
            <svg
              className="w-6 h-6"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        <div className="space-y-4">
          {/* Initial Supply */}
          <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded-lg border border-gray-200 dark:border-gray-600">
            <div className="flex justify-between items-center">
              <div>
                <p className="text-sm font-medium text-gray-500 dark:text-gray-400">
                  Initial Supply
                </p>
                <p className="text-sm text-gray-600 dark:text-gray-300 mt-1">
                  Tracking started on {startDate}
                </p>
              </div>
              <div className="text-right">
                <p className="text-xl font-bold text-gray-900 dark:text-white">
                  {prescription.startSupply}
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  tablets
                </p>
              </div>
            </div>
          </div>

          {/* Delivery Logs */}
          {sortedLogs.length === 0 ? (
            <div className="text-center p-8 text-gray-500 dark:text-gray-400">
              <p>No deliveries logged yet.</p>
              <p className="text-sm mt-2">
                Log your first delivery to see it here.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">
                Deliveries ({counted.length})
              </h3>
              {sortedLogs.map((log) => (
                <div
                  key={log.id}
                  className="bg-gray-50 dark:bg-gray-700 p-4 rounded-lg border border-gray-200 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors"
                >
                  <div className="flex justify-between items-center">
                    <div>
                      <p className="text-sm font-medium text-gray-500 dark:text-gray-400">
                        Delivery Date
                      </p>
                      <p className="text-base text-gray-900 dark:text-white mt-1">
                        {displayStoredDate(log.date)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-medium text-gray-500 dark:text-gray-400">
                        Quantity
                      </p>
                      {log.removed ? (
                        <p className="text-base font-bold text-gray-700 dark:text-gray-300 mt-1">
                          Removed
                        </p>
                      ) : (
                        <>
                          <p className="text-xl font-bold text-blue-600 dark:text-blue-400 mt-1">
                            {log.quantity}
                          </p>
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            tablets
                          </p>
                        </>
                      )}
                    </div>
                  </div>

                  {log.correctedAt && (
                    <p className="text-sm text-gray-600 dark:text-gray-300 mt-2">
                      {log.removed ? 'Removed' : 'Corrected'} on {formatDisplayDate(log.correctedAt.toDate())}.
                      {' '}First logged as {log.original.quantity} tablets on {displayStoredDate(log.original.date)}.
                    </p>
                  )}

                  {change?.delivery.id === log.id ? (
                    <form onSubmit={handleSubmit} className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-600">
                      {change.kind === 'edit' ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label htmlFor="correct-date" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                              Correct date
                            </label>
                            <input
                              type="date"
                              id="correct-date"
                              value={change.date}
                              onChange={(e) => setChange({ ...change, date: e.target.value })}
                              disabled={isSaving}
                              autoFocus
                              required
                              className={inputClass}
                            />
                          </div>
                          <div>
                            <label htmlFor="correct-quantity" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                              Correct quantity
                            </label>
                            <input
                              type="number"
                              id="correct-quantity"
                              min="1"
                              max={MAX_CORRECTED_QUANTITY}
                              value={change.quantity}
                              onChange={(e) => setChange({ ...change, quantity: e.target.value })}
                              disabled={isSaving}
                              required
                              className={inputClass}
                            />
                          </div>
                        </div>
                      ) : (
                        <p className="text-sm text-gray-700 dark:text-gray-300">
                          Remove this delivery? It will stop counting towards your stock and reminders.
                          The log will still show what was entered.
                        </p>
                      )}
                      <div className="flex justify-end gap-3 mt-4">
                        <button
                          type="button"
                          onClick={() => setChange(null)}
                          disabled={isSaving}
                          autoFocus={change.kind === 'remove'}
                          className={secondaryButton}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={isSaving}
                          className={`${
                            change.kind === 'edit' ? 'bg-green-600 hover:bg-green-700' : 'bg-red-600 hover:bg-red-700'
                          } text-white font-bold py-2 px-4 rounded-lg shadow-md transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed`}
                        >
                          {isSaving ? 'Saving...' : change.kind === 'edit' ? 'Save Correction' : 'Remove Delivery'}
                        </button>
                      </div>
                    </form>
                  ) : !log.removed && (
                    <div className="flex justify-end gap-3 mt-3">
                      <button
                        type="button"
                        onClick={() => openChange(log, 'edit')}
                        disabled={isSaving}
                        aria-label={`Edit delivery of ${log.quantity} tablets on ${displayStoredDate(log.date)}`}
                        className={secondaryButton}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => openChange(log, 'remove')}
                        disabled={isSaving}
                        aria-label={`Remove delivery of ${log.quantity} tablets on ${displayStoredDate(log.date)}`}
                        className={secondaryButton}
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Summary */}
          <div className="mt-6 pt-6 border-t border-gray-200 dark:border-gray-600">
            <div className="flex justify-between items-center">
              <p className="text-sm font-medium text-gray-700 dark:text-gray-300">
                Total Delivered:
              </p>
              <p className="text-lg font-bold text-gray-900 dark:text-white">
                {totalDelivered}{' '}
                tablets
              </p>
            </div>
            <div className="flex justify-between items-center mt-2">
              <p className="text-sm font-medium text-gray-700 dark:text-gray-300">
                Total Supply (Initial + Deliveries):
              </p>
              <p className="text-lg font-bold text-blue-600 dark:text-blue-400">
                {prescription.startSupply + totalDelivered}{' '}
                tablets
              </p>
            </div>
          </div>
        </div>

        <div className="mt-6 flex justify-end">
          <button
            onClick={onClose}
            disabled={isSaving}
            className="bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold py-2 px-6 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-all duration-200"
          >
            Close
          </button>
        </div>
    </Modal>
  );
}