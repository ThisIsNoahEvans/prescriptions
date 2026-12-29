import { useState, FormEvent, useRef } from 'react';
import { DeliverySaveNotice } from './DeliverySaveNotice';
import { Modal } from './Modal';
import { Prescription } from '../types';
import { formatDateYYYYMMDD } from '../utils/dateUtils';
import { logSafeError } from '../utils/safeLog';
import {
  MAX_DELIVERY_QUANTITY,
  type DeliveryEvent,
  type PendingDelivery,
  isValidDeliveryQuantity,
  prepareDeliverySubmission,
} from '../services/deliveryLog';

interface LogDeliveryModalProps {
  prescription: Prescription | null;
  isOpen: boolean;
  onClose: () => void;
  onSave: (prescriptionId: string, event: DeliveryEvent) => Promise<void>;
  onError: (message: string) => void;
  onSuccess: (message: string, prescriptionId: string, event: DeliveryEvent) => void;
}

export function LogDeliveryModal({
  prescription,
  isOpen,
  onClose,
  onSave,
  onError,
  onSuccess,
}: LogDeliveryModalProps) {
  const [deliveryDate, setDeliveryDate] = useState(() => formatDateYYYYMMDD(new Date()));
  const [quantity, setQuantity] = useState(() => prescription?.packSize.toString() ?? '');
  const [isSubmitting, setIsSubmitting] = useState(false);
  // The last submission that has not succeeded yet. Submitting the same values
  // again reuses its event ID, so a retry after a lost response cannot log the
  // delivery twice. Cleared on success, so the next delivery gets a new ID.
  const pendingDelivery = useRef<PendingDelivery | null>(null);

  // Reset only the draft. A retry after reopening still needs the pending event ID.
  const openId = isOpen ? prescription?.id : undefined;
  const [previousId, setPreviousId] = useState(openId);
  if (previousId !== openId) {
    setPreviousId(openId);
    if (openId && prescription) {
      setQuantity(prescription.packSize.toString());
      setDeliveryDate(formatDateYYYYMMDD(new Date()));
    }
  }

  if (!prescription) {
    return null;
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const deliveryDateObj = new Date(deliveryDate);
    const quantityNum = Number(quantity);

    if (isNaN(deliveryDateObj.getTime()) || !isValidDeliveryQuantity(quantityNum)) {
      onError('Please enter a valid date and a whole number of tablets between 1 and 1,000,000.');
      return;
    }

    setIsSubmitting(true);
    try {
      const submission = prepareDeliverySubmission(
        pendingDelivery.current,
        prescription.id,
        deliveryDateObj,
        quantityNum
      );
      pendingDelivery.current = submission;
      await onSave(prescription.id, submission.event);
      if (pendingDelivery.current === submission) {
        pendingDelivery.current = null;
      }
      onSuccess(`Delivery logged for ${prescription.name}.`, prescription.id, submission.event);
      onClose();
      setQuantity(prescription.packSize.toString());
      setDeliveryDate(formatDateYYYYMMDD(new Date()));
    } catch (error) {
      logSafeError('Error logging delivery', error);
      onError('Error logging delivery. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} closeOnBackdropClick={!isSubmitting} maxWidth="lg" contentClassName="p-8">
        <h2 className="text-2xl font-semibold mb-2 text-gray-900 dark:text-white">Log Delivery</h2>
        <p className="text-lg mb-6 text-gray-700 dark:text-gray-300">{prescription.name}</p>

        <form onSubmit={handleSubmit}>
          <div className="mb-5">
            <label
              htmlFor="delivery-date"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
            >
              Delivery Date
            </label>
            <input
              type="date"
              id="delivery-date"
              value={deliveryDate}
              onChange={(e) => setDeliveryDate(e.target.value)}
              disabled={isSubmitting}
              required
              className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white"
            />
          </div>

          <div className="mb-8">
            <label
              htmlFor="delivery-quantity"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
            >
              Quantity Delivered
            </label>
            <input
              type="number"
              id="delivery-quantity"
              min="1"
              max={MAX_DELIVERY_QUANTITY}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              disabled={isSubmitting}
              required
              className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white"
              placeholder="Defaults to pack size"
            />
          </div>

          {isSubmitting && <DeliverySaveNotice />}
          <div className="flex justify-end gap-4">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold py-2 px-6 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="bg-green-600 text-white font-bold py-2 px-6 rounded-lg hover:bg-green-700 shadow-md focus:outline-none focus:ring-2 focus:ring-green-500 focus:ring-offset-2 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSubmitting ? 'Saving...' : 'Save Delivery'}
            </button>
          </div>
        </form>
    </Modal>
  );
}

