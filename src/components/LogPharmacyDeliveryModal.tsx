import { useState, FormEvent } from 'react';
import { DeliverySaveNotice } from './DeliverySaveNotice';
import { Modal } from './Modal';
import { Prescription } from '../types';
import { formatDateYYYYMMDD, formatDisplayDate, storedDateToLocal } from '../utils/dateUtils';
import { logSafeError } from '../utils/safeLog';
import {
  MAX_DELIVERY_QUANTITY,
  createDeliveryEventId,
  isValidDeliveryQuantity,
  type DeliveryEvent,
} from '../services/deliveryLog';
import { saveDeliveryBatch, type BatchDelivery } from '../services/deliveryBatch';

interface LogPharmacyDeliveryModalProps {
  prescriptions: Prescription[];
  isOpen: boolean;
  onClose: () => void;
  onSave: (prescriptionId: string, event: DeliveryEvent) => Promise<void>;
  onError: (message: string) => void;
  onSuccess: (message: string, saved: BatchDelivery[]) => void;
}

const inputClass =
  'p-3 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white';
const secondaryButtonClass =
  'bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold py-2 px-6 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed';
const primaryButtonClass =
  'bg-green-600 text-white font-bold py-2 px-6 rounded-lg hover:bg-green-700 shadow-md focus:outline-none focus:ring-2 focus:ring-green-500 focus:ring-offset-2 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed';

function countDeliveries(count: number): string {
  return count === 1 ? '1 delivery' : `${count} deliveries`;
}

function ItemList({ items, status }: {
  items: { prescriptionId: string; name: string; quantity: number }[];
  status: string;
}) {
  return (
    <ul
      aria-label={status}
      className="mb-6 divide-y divide-gray-200 dark:divide-gray-700 text-gray-900 dark:text-white"
    >
      {items.map((item) => (
        <li key={item.prescriptionId} className="flex justify-between gap-4 py-2">
          <span className="min-w-0 break-words">{item.name}</span>
          <span className="flex-shrink-0 font-semibold">{item.quantity} tablets</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Logs one pharmacy collection for several prescriptions. Keep it mounted while
 * closed: after a partial failure it holds the unsaved items and their event
 * IDs, so that reopening it retries them without duplicating anything.
 */
export function LogPharmacyDeliveryModal({
  prescriptions,
  isOpen,
  onClose,
  onSave,
  onError,
  onSuccess,
}: LogPharmacyDeliveryModalProps) {
  const [date, setDate] = useState(() => formatDateYYYYMMDD(new Date()));
  /** Quantity text of each selected prescription, by ID. */
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [isReviewing, setIsReviewing] = useState(false);
  /** Set from the first save until everything is saved or the rest is dropped. */
  const [batch, setBatch] = useState<BatchDelivery[] | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    if (isOpen && !batch) {
      setDate(formatDateYYYYMMDD(new Date()));
      setSelected({});
      setIsReviewing(false);
    }
  }

  const choices = [...prescriptions].sort((a, b) => a.name.localeCompare(b.name));
  const chosen = choices
    .filter((prescription) => prescription.id in selected)
    .map((prescription) => ({
      prescriptionId: prescription.id,
      name: prescription.name,
      quantity: Number(selected[prescription.id]),
    }));
  const deliveryDate = new Date(date);

  const toggle = (prescription: Prescription) => {
    setSelected((current) => {
      const next = { ...current };
      if (prescription.id in next) delete next[prescription.id];
      else next[prescription.id] = String(prescription.packSize);
      return next;
    });
  };

  const handleReview = (e: FormEvent) => {
    e.preventDefault();
    if (chosen.length === 0) {
      onError('Select at least one prescription.');
    } else if (
      isNaN(deliveryDate.getTime()) ||
      !chosen.every((item) => isValidDeliveryQuantity(item.quantity))
    ) {
      onError('Please enter a valid date and a whole number of tablets between 1 and 1,000,000.');
    } else {
      setIsReviewing(true);
    }
  };

  const save = async (items: BatchDelivery[]) => {
    setBatch(items);
    setIsSaving(true);
    const result = await saveDeliveryBatch(items, onSave, (error) =>
      logSafeError('Error logging delivery', error)
    );
    setIsSaving(false);

    const unsaved = result.filter((item) => !item.saved);
    if (unsaved.length > 0) {
      setBatch(result);
      onError(
        `Not saved: ${unsaved.map((item) => item.name).join(', ')}. Open Log pharmacy delivery to retry.`
      );
      return;
    }
    setBatch(null);
    onSuccess(`Logged ${countDeliveries(result.length)}.`, result);
    onClose();
  };

  const handleSave = () => {
    void save(
      chosen.map(({ prescriptionId, name, quantity }) => ({
        prescriptionId,
        name,
        event: { eventId: createDeliveryEventId(), date: deliveryDate, quantity },
        saved: false,
      }))
    );
  };

  const handleDiscard = () => {
    setBatch(null);
    onClose();
  };

  const toListItem = (item: BatchDelivery) => ({
    prescriptionId: item.prescriptionId,
    name: item.name,
    quantity: item.event.quantity,
  });

  const renderBatch = (items: BatchDelivery[]) => {
    const saved = items.filter((item) => item.saved);
    const remaining = items.filter((item) => !item.saved);
    return (
      <>
        <p className="mb-4 text-gray-700 dark:text-gray-300" role="status">
          {isSaving
            ? `Saving ${countDeliveries(remaining.length)}...`
            : `${saved.length} of ${countDeliveries(items.length)} saved.`}
          {' '}Delivery date: {formatDisplayDate(storedDateToLocal(items[0].event.date))}.
        </p>
        {isSaving && <DeliverySaveNotice />}
        <h3 className="font-semibold text-gray-900 dark:text-white">
          {isSaving ? 'Saving' : 'Not saved yet'}
        </h3>
        <ItemList status="Not saved yet" items={remaining.map(toListItem)} />
        {saved.length > 0 && (
          <>
            <h3 className="font-semibold text-gray-900 dark:text-white">Saved</h3>
            <ItemList status="Saved" items={saved.map(toListItem)} />
          </>
        )}
        {!isSaving && (
          <p className="mb-6 text-sm text-gray-600 dark:text-gray-400">
            Retrying is safe: nothing is logged twice. If you stop instead, check View Logs before
            entering these again, as a delivery can arrive even when saving reports an error.
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-4">
          {isSaving ? (
            <button type="button" onClick={onClose} className={secondaryButtonClass}>
              Close
            </button>
          ) : (
            <>
              <button type="button" onClick={handleDiscard} className={secondaryButtonClass}>
                Stop retrying
              </button>
              <button type="button" onClick={() => void save(items)} className={primaryButtonClass}>
                Retry {countDeliveries(remaining.length)}
              </button>
            </>
          )}
        </div>
      </>
    );
  };

  const renderReview = () => (
    <>
      <p className="mb-4 text-gray-700 dark:text-gray-300">
        Check these before saving. Delivery date: {formatDisplayDate(storedDateToLocal(deliveryDate))}.
      </p>
      <ItemList status="To be saved" items={chosen} />
      <div className="flex flex-wrap justify-end gap-4">
        <button type="button" onClick={() => setIsReviewing(false)} className={secondaryButtonClass}>
          Back
        </button>
        <button type="button" onClick={handleSave} disabled={chosen.length === 0} className={primaryButtonClass}>
          Save {countDeliveries(chosen.length)}
        </button>
      </div>
    </>
  );

  const renderSelection = () => (
    <form onSubmit={handleReview}>
      <label
        htmlFor="pharmacy-delivery-date"
        className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
      >
        Delivery Date
      </label>
      <input
        type="date"
        id="pharmacy-delivery-date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
        required
        className={`w-full mb-5 ${inputClass}`}
      />

      <fieldset className="mb-8">
        <legend className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
          Prescriptions collected
        </legend>
        <ul className="divide-y divide-gray-200 dark:divide-gray-700">
          {choices.map((prescription) => {
            const isSelected = prescription.id in selected;
            return (
              <li key={prescription.id} className="flex items-center gap-3 py-2">
                <label className="flex flex-1 min-w-0 items-center gap-3 py-3 text-gray-900 dark:text-white">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggle(prescription)}
                    className="h-5 w-5 flex-shrink-0"
                  />
                  <span className="min-w-0 break-words">{prescription.name}</span>
                </label>
                {isSelected && (
                  <input
                    type="number"
                    aria-label={`Quantity of ${prescription.name}`}
                    min="1"
                    max={MAX_DELIVERY_QUANTITY}
                    value={selected[prescription.id]}
                    onChange={(e) => {
                      const { value } = e.target;
                      setSelected((current) => ({ ...current, [prescription.id]: value }));
                    }}
                    required
                    className={`w-28 flex-shrink-0 ${inputClass}`}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </fieldset>

      <div className="flex justify-end gap-4">
        <button type="button" onClick={onClose} className={secondaryButtonClass}>
          Cancel
        </button>
        <button type="submit" disabled={chosen.length === 0} className={primaryButtonClass}>
          Review
        </button>
      </div>
    </form>
  );

  if (!isOpen && isSaving) return <DeliverySaveNotice floating />;

  return (
    <Modal isOpen={isOpen} onClose={onClose} maxWidth="lg" contentClassName="p-8">
      <h2 className="text-2xl font-semibold mb-4 text-gray-900 dark:text-white">
        Log pharmacy delivery
      </h2>
      {batch ? renderBatch(batch) : isReviewing ? renderReview() : renderSelection()}
    </Modal>
  );
}
