import type { Timestamp } from 'firebase/firestore';
import { useState } from 'react';
import { currentDeliveries } from '../utils/deliveryCorrections';
import { Prescription, SupplyInfo, Category, DoseStatus } from '../types';
import { formatDisplayDate, normalizeDate, dateDiffInDays, storedDateToLocal } from '../utils/dateUtils';
import { civilDayFromLocalDate, civilDayToLocalDate, type CivilDay } from '../utils/civilDay';
import { isPaused } from '../utils/supplyMath';
import { formatDailyDose, formatDoseLabel, getNextDoseChange } from '../utils/dosage';
import { formatReminderTime, type ScheduledDose } from '../utils/medicationReminders';
import { PhotoGalleryModal } from './PhotoGalleryModal';
import { RenewalControls } from './RenewalControls';
import { NotesModal } from './NotesModal';
import { ExpiryDate } from './ExpiryDate';
import { OrderControls } from './OrderControls';
import { TabletIconSvg } from './TabletIconSvg';
import { formatTabletIconLabel } from '../utils/tabletIcon';
import { openOrder, type OpenOrder } from '../utils/purchaseOrder';

interface PrescriptionCardProps {
  prescription: Prescription;
  supplyInfo: SupplyInfo | null;
  categories: Category[];
  todayDoses?: ScheduledDose[];
  doseLogCount?: number;
  onLogDelivery: (prescription: Prescription) => void;
  onViewLogs: (prescription: Prescription) => void;
  onManageDosage: (prescription: Prescription) => void;
  onSaveExpiry?: import('./ExpiryDate').SaveExpiry;
  onManageTabletIcon?: (prescription: Prescription) => void;
  onManageReminders?: (prescription: Prescription, initialTab?: 'schedule' | 'history') => void;
  onMarkDose?: (dose: ScheduledDose, status: DoseStatus) => Promise<void>;
  onEdit?: (prescription: Prescription) => void;
  onDelete: (prescription: Prescription) => void;
  onPause?: (prescription: Prescription) => Promise<void>;
  onRenewal?: (date: Timestamp | null) => Promise<void>;
  onOrder?: (prescription: Prescription, day: CivilDay | null) => Promise<void>;
  onRedateOrder?: (prescription: Prescription, day: CivilDay) => Promise<void>;
}

function orderedOn(order: OpenOrder): string {
  return `Ordered ${formatDisplayDate(civilDayToLocalDate(order.orderedDay))}`;
}

export function PrescriptionCard({
  prescription,
  supplyInfo,
  categories,
  todayDoses = [],
  doseLogCount = 0,
  onLogDelivery,
  onViewLogs,
  onManageDosage,
  onSaveExpiry,
  onManageTabletIcon,
  onManageReminders,
  onMarkDose,
  onEdit,
  onDelete,
  onPause,
  onRenewal,
  onOrder,
  onRedateOrder,
}: PrescriptionCardProps) {
  const [isPhotoGalleryOpen, setIsPhotoGalleryOpen] = useState(false);
  const [isNotesModalOpen, setIsNotesModalOpen] = useState(false);
  const [isMarkingDose, setIsMarkingDose] = useState(false);
  const [savingPause, setSavingPause] = useState(false);
  const paused = isPaused(prescription);
  const pauseDate = paused ? prescription.pauseLog?.[prescription.pauseLog.length - 1] : null;
  const today = normalizeDate(new Date());
  
  // Calculate signed difference (negative if reorder date is in the past)
  // Ensure reorderDate exists and is valid before normalizing
  let reorderDate: Date | null = null;
  if (supplyInfo?.reorderDate) {
    try {
      const date = supplyInfo.reorderDate instanceof Date 
        ? supplyInfo.reorderDate 
        : new Date(supplyInfo.reorderDate);
      if (!isNaN(date.getTime())) {
        reorderDate = date;
      }
    } catch {
      // Keep the date hidden if the stored value cannot be parsed.
    }
  }

  const normalizedReorderDate = reorderDate ? normalizeDate(reorderDate) : today;
  // Calendar days, not elapsed milliseconds, so daylight-saving days count as one.
  const reorderDiff = reorderDate
    ? dateDiffInDays(normalizedReorderDate, today)
    : 0;
  
  const hasPhotos = prescription.photoUrls && prescription.photoUrls.length > 0;
  const hasNotes = prescription.notes && prescription.notes.trim().length > 0;
  const todayDay = civilDayFromLocalDate(today);
  const nextDoseChange = getNextDoseChange(prescription, todayDay);
  const doseChangeCount = prescription.doseChanges?.length ?? 0;
  const order = openOrder(prescription, todayDay);
  // While an order is on its way, it replaces the prompt to reorder.
  const awaitingOrder = order && !order.late ? order : null;
  const orderControls = onOrder && onRedateOrder && (
    <OrderControls
      name={prescription.name}
      order={order}
      today={todayDay}
      onChange={(day) => onOrder(prescription, day)}
      onRedate={(day) => onRedateOrder(prescription, day)}
    />
  );
  const startDisplayDate = formatDisplayDate(storedDateToLocal(prescription.startDate.toDate()));
  const category = prescription.categoryId
    ? categories.find((cat) => cat.id === prescription.categoryId)
    : null;
  
  // Truncate notes for display (show first 100 characters)
  const MAX_NOTES_PREVIEW = 100;
  const notesPreview = hasNotes && prescription.notes!.length > MAX_NOTES_PREVIEW
    ? prescription.notes!.substring(0, MAX_NOTES_PREVIEW) + '...'
    : prescription.notes;

  // Determine re-order date color and label
  let reorderColor = 'text-gray-700 dark:text-gray-300';
  let reorderLabel = '';

  if (reorderDiff < 0) {
    // Overdue
    reorderColor = 'text-red-600 dark:text-red-400 font-bold';
    reorderLabel = `(Overdue by ${Math.abs(reorderDiff)} days)`;
  } else if (reorderDiff === 0) {
    // Today
    reorderColor = 'text-red-600 dark:text-red-400 font-bold text-lg';
    reorderLabel = '(Order Today!)';
  } else if (reorderDiff <= 7) {
    // Within 7 days
    reorderColor = 'text-yellow-600 dark:text-yellow-400 font-bold';
    reorderLabel = `(In ${reorderDiff} days)`;
  }

  const handleDelete = () => {
    onDelete(prescription);
  };

  const reminderConfig = prescription.medicationReminder;
  const hasEnabledReminder =
    Boolean(reminderConfig?.enabled) && (reminderConfig?.times?.length ?? 0) > 0;
  const nextDueDose = todayDoses.find((dose) => dose.state === 'due');
  const allTodayTaken =
    todayDoses.length > 0 && todayDoses.every((dose) => dose.state === 'taken');

  const handleQuickMarkTaken = async () => {
    if (!nextDueDose || !onMarkDose) return;
    setIsMarkingDose(true);
    try {
      await onMarkDose(nextDueDose, 'taken');
    } finally {
      setIsMarkingDose(false);
    }
  };

  return (
    <>
      <div className="bg-white dark:bg-gray-800 shadow-lg rounded-xl p-6 border border-gray-200 dark:border-gray-700 transition-shadow hover:shadow-xl flex flex-col h-full">
        <div className="flex flex-col md:flex-row md:flex-wrap justify-between md:items-center gap-x-3 gap-y-2 mb-4">
          <div className="flex items-center gap-3 flex-wrap min-w-0 max-w-full">
            {prescription.tabletIcon &&
              (onManageTabletIcon ? (
                <button
                  type="button"
                  onClick={() => onManageTabletIcon(prescription)}
                  className="p-1 rounded-lg bg-gray-50 dark:bg-gray-700/80 border border-gray-200 dark:border-gray-600 hover:border-blue-400 dark:hover:border-blue-400 transition-colors flex-shrink-0"
                  aria-label={`Edit tablet icon for ${prescription.name}`}
                  title={`${formatTabletIconLabel(prescription.tabletIcon)} — click to edit`}
                >
                  <TabletIconSvg icon={prescription.tabletIcon} className="w-8 h-8" decorative />
                </button>
              ) : (
                <TabletIconSvg icon={prescription.tabletIcon} className="w-9 h-9" />
              ))}
            <h3 className="text-3xl font-bold text-gray-900 dark:text-white min-w-0 break-words">{prescription.name}</h3>
            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(prescription)}
                aria-label={`Edit prescription for ${prescription.name}`}
                className="px-3 py-2 rounded-lg font-medium text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-gray-700"
              >
                Edit
              </button>
            )}
            {!prescription.tabletIcon && onManageTabletIcon && (
              <button
                type="button"
                onClick={() => onManageTabletIcon(prescription)}
                className="text-xs font-medium px-2 py-1 rounded-md border border-dashed border-gray-300 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 hover:border-blue-400 dark:hover:border-blue-400 transition-colors flex-shrink-0"
                aria-label={`Set tablet icon for ${prescription.name}`}
              >
                Add icon
              </button>
            )}
            {category && (
              <div className="flex items-center gap-2 px-3 py-1 rounded-full text-sm font-medium bg-gray-100 dark:bg-gray-700 flex-shrink-0">
                <div
                  className="w-3 h-3 rounded-full flex-shrink-0"
                  style={{ backgroundColor: category.color }}
                />
                <span className="text-gray-700 dark:text-gray-300 whitespace-nowrap">{category.name}</span>
              </div>
            )}
            {hasPhotos && (
              <button
                onClick={() => setIsPhotoGalleryOpen(true)}
                className="flex items-center gap-1 px-2 py-1 text-sm text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 transition-colors flex-shrink-0"
                aria-label="View photos"
                title={`View ${prescription.photoUrls?.length || 0} photo(s)`}
              >
                <svg
                  className="w-5 h-5 flex-shrink-0"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
                  />
                </svg>
                <span className="text-xs font-medium">
                  {prescription.photoUrls?.length || 0}
                </span>
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="text-lg font-semibold text-blue-700 dark:text-blue-400 break-words">
              {paused && supplyInfo
                ? `Paused · ~${formatDailyDose(supplyInfo.currentSupply)} tablets left`
                : supplyInfo ? `~${Math.round(supplyInfo.currentSupply)} tablets left after today` : 'As needed'}
            </span>
            {onPause && supplyInfo && (
              <button
                type="button"
                className="min-h-11 text-sm font-medium text-blue-700 dark:text-blue-300 hover:underline focus-visible:outline-offset-4 disabled:opacity-50 active:opacity-75"
                aria-label={`${paused ? 'Resume' : 'Pause'} tracking for ${prescription.name}`}
                disabled={savingPause}
                onClick={async () => {
                  setSavingPause(true);
                  try {
                    await onPause(prescription);
                  } finally {
                    setSavingPause(false);
                  }
                }}
              >
                {savingPause ? 'Saving…' : paused ? 'Resume tracking' : 'Pause tracking'}
              </button>
            )}
          </div>
        </div>

        <ExpiryDate prescription={prescription} onSave={onSaveExpiry} />

        {/* Notes section - show above dates */}
        {hasNotes && (
          <div className="mb-4 p-3 bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-200 dark:border-gray-600 flex-shrink-0">
            <div className="flex items-start gap-2">
              <svg
                className="w-5 h-5 text-gray-500 dark:text-gray-400 flex-shrink-0 mt-0.5"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
                />
              </svg>
              <div className="flex-1 min-w-0">
                <p className="text-sm text-gray-700 dark:text-gray-300 break-words">
                  {notesPreview}
                </p>
                {prescription.notes!.length > MAX_NOTES_PREVIEW && (
                  <button
                    onClick={() => setIsNotesModalOpen(true)}
                    className="mt-2 text-sm text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 transition-colors font-medium"
                  >
                    More...
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {supplyInfo && !paused && (
          <div className="mb-4 px-3.5 py-2.5 bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-200 dark:border-gray-600 flex items-center justify-between gap-3 flex-shrink-0">
            <div className="min-w-0">
              <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                {supplyInfo.startsLater
                  ? `Starts at ${formatDoseLabel(supplyInfo.currentDailyDose)} on ${startDisplayDate}`
                  : `Dose: ${formatDoseLabel(supplyInfo.currentDailyDose)}`}
              </p>
              {nextDoseChange ? (
                <p className="text-xs text-blue-700 dark:text-blue-300 mt-0.5">
                  Next: {formatDoseLabel(nextDoseChange.dailyDose)} from{' '}
                  {formatDisplayDate(civilDayToLocalDate(nextDoseChange.effectiveDay))}
                </p>
              ) : doseChangeCount > 0 ? (
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  {doseChangeCount} scheduled {doseChangeCount === 1 ? 'change' : 'changes'}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => onManageDosage(prescription)}
              aria-label={`Edit dosage for ${prescription.name}`}
              className="text-xs sm:text-sm font-medium text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 whitespace-nowrap flex-shrink-0 transition-colors"
            >
              {doseChangeCount > 0 ? 'Edit Schedule' : 'Change Dose'}
            </button>
          </div>
        )}

        {onRenewal && (
          <RenewalControls name={prescription.name} date={prescription.renewalDate} today={todayDay} onSave={onRenewal} />
        )}

        {pauseDate ? (
          <div className="mb-5 text-gray-700 dark:text-gray-300">
            <p>Paused since {formatDisplayDate(storedDateToLocal(pauseDate.toDate()))}. Reminders are off.</p>
            <p>Daily deductions restart the day after you resume.</p>
            {order && <p>{orderedOn(order)}</p>}
            {doseLogCount > 0 && onManageReminders && (
              <button type="button" className="min-h-11 text-blue-700 dark:text-blue-300 hover:underline"
                onClick={() => onManageReminders(prescription, 'history')}>
                Dose history ({doseLogCount})
              </button>
            )}
          </div>
        ) : supplyInfo ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6 flex-shrink-0">
            <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded-lg border border-gray-200 dark:border-gray-600">
              {awaitingOrder ? (
                <>
                  <p className="text-sm font-medium text-gray-500 dark:text-gray-400">Order placed</p>
                  <p className="text-xl text-blue-700 dark:text-blue-400 font-bold break-words">
                    {orderedOn(awaitingOrder)}
                  </p>
                  {awaitingOrder.expectedDay !== null && (
                    <p className="text-sm text-gray-700 dark:text-gray-300 mb-2">
                      Expected by {formatDisplayDate(civilDayToLocalDate(awaitingOrder.expectedDay))}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-gray-500 dark:text-gray-400">Re-order Date</p>
                  <p className={`text-xl ${reorderColor} break-words`}>
                    {reorderDate
                      ? formatDisplayDate(reorderDate)
                      : 'Calculating...'}{' '}
                    <span className={`text-sm ${reorderColor}`}>{reorderLabel}</span>
                  </p>
                  {order && (
                    <p className="text-sm text-gray-700 dark:text-gray-300 mb-2">{orderedOn(order)}, not logged yet</p>
                  )}
                </>
              )}
              {orderControls}
            </div>
            <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded-lg border border-gray-200 dark:border-gray-600">
              <p className="text-sm font-medium text-gray-500 dark:text-gray-400">Est. Run Out Date</p>
              <p className="text-xl text-gray-700 dark:text-gray-300 break-words">
                {formatDisplayDate(supplyInfo.runOutDate)} ({supplyInfo.daysRemaining} days left after today)
              </p>
            </div>
          </div>
        ) : (
          <div className="mb-6 text-gray-700 dark:text-gray-300">
            <p className="mb-2">Check the pack for remaining stock. No stock estimates or reorder reminders.</p>
            {order && <p className="font-semibold">{orderedOn(order)}</p>}
            {orderControls}
          </div>
        )}

        {/* Daily medication reminder strip */}
        {!paused && !prescription.asNeeded && onManageReminders && (
          <div className="mb-5 px-3.5 py-2.5 bg-gray-50 dark:bg-gray-700/70 rounded-lg border border-gray-200 dark:border-gray-600 flex flex-wrap items-center justify-between gap-2 flex-shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <svg
                className={`w-4 h-4 flex-shrink-0 ${
                  hasEnabledReminder
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-gray-400 dark:text-gray-500'
                }`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"
                />
              </svg>
              <span className="text-xs sm:text-sm text-gray-700 dark:text-gray-300 truncate">
                {hasEnabledReminder
                  ? `Daily at ${reminderConfig!.times.map(formatReminderTime).join(', ')}`
                  : 'No daily reminder'}
              </span>
              {allTodayTaken && (
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300 flex-shrink-0">
                  Taken today
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 flex-shrink-0">
              {nextDueDose && onMarkDose && (
                <button
                  type="button"
                  onClick={handleQuickMarkTaken}
                  disabled={isMarkingDose}
                  className="text-xs font-semibold px-2.5 py-1 rounded-md bg-green-600 text-white hover:bg-green-700 transition-colors disabled:opacity-50"
                >
                  {isMarkingDose ? 'Saving...' : 'Mark Taken'}
                </button>
              )}
              {doseLogCount > 0 && (
                <button
                  type="button"
                  onClick={() => onManageReminders(prescription, 'history')}
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                >
                  History ({doseLogCount})
                </button>
              )}
              <button
                type="button"
                onClick={() => onManageReminders(prescription, 'schedule')}
                className="text-xs font-medium px-2.5 py-1 rounded-md border border-gray-300 dark:border-gray-500 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors"
              >
                {hasEnabledReminder ? 'Reminders' : 'Set Reminder'}
              </button>
            </div>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2 sm:gap-3 mt-auto">
          <button
            onClick={() => onLogDelivery(prescription)}
            className="log-delivery-btn flex-1 bg-green-600 text-white font-bold py-3 px-4 sm:px-6 rounded-lg hover:bg-green-700 shadow-md transition-all duration-200 text-sm sm:text-base sm:flex-auto break-words"
          >
            Log Delivery
          </button>
          <button
            onClick={() => onViewLogs(prescription)}
            className="view-logs-btn flex-1 bg-blue-600 text-white font-bold py-3 px-4 sm:px-6 rounded-lg hover:bg-blue-700 shadow-md transition-all duration-200 text-sm sm:text-base sm:flex-auto break-words"
          >
            View Logs ({currentDeliveries(prescription.supplyLog, prescription.supplyCorrections).length + 1})
          </button>
          <button
            onClick={handleDelete}
            className="delete-btn flex-1 bg-red-600 text-white font-bold py-3 px-4 sm:px-6 rounded-lg hover:bg-red-700 shadow-md transition-all duration-200 text-sm sm:text-base sm:flex-auto break-words"
          >
            Delete
          </button>
        </div>
      </div>

      {hasPhotos && (
        <PhotoGalleryModal
          isOpen={isPhotoGalleryOpen}
          onClose={() => setIsPhotoGalleryOpen(false)}
          photoUrls={prescription.photoUrls || []}
          prescriptionName={prescription.name}
        />
      )}

      {hasNotes && (
        <NotesModal
          prescriptionName={prescription.name}
          notes={prescription.notes!}
          isOpen={isNotesModalOpen}
          onClose={() => setIsNotesModalOpen(false)}
        />
      )}
    </>
  );
}

