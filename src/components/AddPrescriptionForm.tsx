import { ExpiryInput } from './ExpiryDate';
import { useState, useEffect, useId, FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Timestamp } from 'firebase/firestore';
import { createPhotoSaveAttempt, savePrescriptionWithPhotos, type PhotoSaveAttempt } from '../services/prescriptionPhotoSave';
import { formatDateYYYYMMDD } from '../utils/dateUtils';
import { Prescription, TabletIcon } from '../types';
import { RenewalFields } from './RenewalFields';
import { PhotoUpload } from './PhotoUpload';
import { CategorySelector } from './CategorySelector';
import { DoseScheduleEditor } from './DoseScheduleEditor';
import { TabletIconPicker } from './TabletIconPicker';
import { DEFAULT_TABLET_ICON, normalizeTabletIcon } from '../utils/tabletIcon';
import { lockBodyScroll, unlockBodyScroll } from '../utils/scrollLock';
import { getUserSettings, MAX_EMAIL_THRESHOLDS } from '../services/userSettingsService';
import {
  DEFAULT_REMINDER_TIME,
  MAX_REMINDER_TIMES,
  formatReminderTime,
  isValidReminderTime,
  normalizeReminderTimes,
} from '../utils/medicationReminders';
import { logSafeError } from '../utils/safeLog';
import { getPrescriptionPhotoSizeError } from '../utils/prescriptionPhoto';
import {
  type DoseChangeDraft,
  isValidDailyDose,
  validateAndBuildDoseChanges,
} from '../utils/dosage';

interface AddPrescriptionFormProps {
  userId: string;
  onPrescriptionAdded: () => void;
  onClose: () => void;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
}

const thresholdLimitMessage = `You can set up to ${MAX_EMAIL_THRESHOLDS} reminder thresholds. Remove one first.`;

export function AddPrescriptionForm({
  userId,
  onPrescriptionAdded,
  onClose,
  onError,
  onSuccess,
}: AddPrescriptionFormProps) {
  const thresholdInputId = useId();
  const [name, setName] = useState('');
  const [packSize, setPackSize] = useState('');
  const [asNeeded, setAsNeeded] = useState(false);
  const [dailyDose, setDailyDose] = useState('1');
  const [doseChangeDrafts, setDoseChangeDrafts] = useState<DoseChangeDraft[]>([]);
  const [startDate, setStartDate] = useState(formatDateYYYYMMDD(new Date()));
  const [startSupply, setStartSupply] = useState('0');
  const [categoryId, setCategoryId] = useState<string | undefined>(undefined);
  const [expiryDate, setExpiryDate] = useState('');
  const [renewal, setRenewal] = useState('');
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectedPhotos, setSelectedPhotos] = useState<File[]>([]);
  const [photoAttempt, setPhotoAttempt] = useState<PhotoSaveAttempt | null>(null);
  const [photoSizeError, setPhotoSizeError] = useState<string | null>(null);
  const [photoUploadResetKey, setPhotoUploadResetKey] = useState(0);
  const [isVisible, setIsVisible] = useState(false);
  const [emailThresholds, setEmailThresholds] = useState<number[]>([]);
  const [thresholdInput, setThresholdInput] = useState('');
  const [reorderBufferDays, setReorderBufferDays] = useState('10');
  const [enableDailyReminders, setEnableDailyReminders] = useState(false);
  const [reminderTimes, setReminderTimes] = useState<string[]>([]);
  const [reminderTimeInput, setReminderTimeInput] = useState(DEFAULT_REMINDER_TIME);
  const [showTabletIcon, setShowTabletIcon] = useState(false);
  const [tabletIcon, setTabletIcon] = useState<TabletIcon>(DEFAULT_TABLET_ICON);

  // Load default thresholds when form opens
  useEffect(() => {
    const loadDefaultThresholds = async () => {
      try {
        const settings = await getUserSettings(userId);
        setEmailThresholds(settings.defaultEmailThresholds || [10]);
      } catch (error) {
        logSafeError('Error loading default thresholds', error);
        setEmailThresholds([10]); // Fallback to default
      }
    };
    loadDefaultThresholds();
  }, [userId]);

  // Lock body scroll when form is open
  useEffect(() => {
    // Lock body scroll with scrollbar compensation
    lockBodyScroll();
    
    // Trigger animation after mount
    requestAnimationFrame(() => {
      setIsVisible(true);
    });

    return () => {
      // Restore body scroll on unmount
      unlockBodyScroll();
    };
  }, []);

  const handleClose = () => {
    setIsVisible(false);
    // Restore body scroll immediately when closing starts
    unlockBodyScroll();
    // Wait for animation to complete before closing
    setTimeout(() => {
      onClose();
    }, 300); // Match duration-300
  };

  const addEmailThreshold = () => {
    const value = parseInt(thresholdInput.trim());
    if (isNaN(value) || value <= 0 || emailThresholds.includes(value)) return;

    if (emailThresholds.length >= MAX_EMAIL_THRESHOLDS) {
      onError(thresholdLimitMessage);
      return;
    }

    setEmailThresholds([...emailThresholds, value].sort((a, b) => b - a));
    setThresholdInput('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const sizeError = photoSizeError ?? selectedPhotos.map(getPrescriptionPhotoSizeError).find(Boolean);
    if (sizeError) {
      onError(sizeError);
      return;
    }

    if (!asNeeded && emailThresholds.length > MAX_EMAIL_THRESHOLDS) {
      onError(thresholdLimitMessage);
      return;
    }

    if (!name || !packSize || (!asNeeded && !dailyDose) || !startDate) {
      onError('Please fill out all required fields.');
      return;
    }

    const packSizeNum = Number(packSize);
    const dailyDoseNum = asNeeded ? 0 : Number(dailyDose);
    const startSupplyNum = Number(startSupply);
    const startDateObj = new Date(startDate);

    if (
      isNaN(packSizeNum) ||
      packSizeNum <= 0 ||
      (!asNeeded && !isValidDailyDose(dailyDoseNum)) ||
      isNaN(startSupplyNum) ||
      startSupplyNum < 0 ||
      isNaN(startDateObj.getTime())
    ) {
      onError('Please enter valid values for all fields.');
      return;
    }

    const doseChangesResult = validateAndBuildDoseChanges(asNeeded ? [] : doseChangeDrafts, startDate);
    if (!doseChangesResult.ok) {
      onError(doseChangesResult.error);
      return;
    }

    setIsSubmitting(true);

    try {
      const normalizedReminderTimes = normalizeReminderTimes(reminderTimes);
      const medicationReminder =
        !asNeeded && enableDailyReminders && normalizedReminderTimes.length > 0
          ? { enabled: true, times: normalizedReminderTimes }
          : undefined;

      const normalizedTabletIcon = showTabletIcon ? normalizeTabletIcon(tabletIcon) : null;

      const prescriptionData: Omit<Prescription, 'id' | 'createdAt' | 'supplyLog'> = {
        name,
        packSize: packSizeNum,
        dailyDose: dailyDoseNum,
        ...(doseChangesResult.doseChanges.length > 0 && {
          doseChanges: doseChangesResult.doseChanges,
        }),
        startDate: Timestamp.fromDate(startDateObj),
        startSupply: startSupplyNum,
        ...(categoryId && { categoryId }),
        ...(expiryDate && { expiryDate: Timestamp.fromDate(new Date(expiryDate)) }),
        ...(renewal && { renewalDate: Timestamp.fromDate(new Date(renewal)) }),
        ...(notes.trim() && { notes: notes.trim() }),
        ...(medicationReminder && { medicationReminder }),
        ...(normalizedTabletIcon && { tabletIcon: normalizedTabletIcon }),
        ...(asNeeded && { asNeeded: true }),
        ...(!asNeeded && emailThresholds.length > 0 && { emailThresholds }),
        ...(!asNeeded && Number(reorderBufferDays) > 0 && { reorderBufferDays: Number(reorderBufferDays) }),
      };
      const attempt = photoAttempt ?? (selectedPhotos.length ? createPhotoSaveAttempt(selectedPhotos.length) : null);
      setPhotoAttempt(attempt);
      const outcome = await savePrescriptionWithPhotos(userId, prescriptionData, attempt, selectedPhotos);
      if (outcome === 'retry') {
        onError('Prescription saved. Some photos could not be attached. Try again to finish attaching them.');
        return;
      }
      setPhotoAttempt(null);
      if (outcome === 'recovered') {
        onSuccess('The earlier photo upload has been resolved. Review your form before adding a new prescription.');
        return;
      }

      // Reset form
      setName('');
      setPackSize('');
      setAsNeeded(false);
      setDailyDose('1');
      setDoseChangeDrafts([]);
      setStartDate(formatDateYYYYMMDD(new Date()));
      setStartSupply('0');
      setCategoryId(undefined);
      setExpiryDate('');
      setRenewal('');
      setNotes('');
      setSelectedPhotos([]);
      setPhotoUploadResetKey((prev) => prev + 1); // Force PhotoUpload to reset
      // Reset thresholds to default (will be reloaded on next open)
      setEmailThresholds([]);
      setReorderBufferDays('10');
      setEnableDailyReminders(false);
      setReminderTimes([]);
      setReminderTimeInput(DEFAULT_REMINDER_TIME);
      setShowTabletIcon(false);
      setTabletIcon(DEFAULT_TABLET_ICON);
      
      onSuccess(`${name} added successfully!`);
      // Close with animation
      handleClose();
      onPrescriptionAdded();
    } catch (error) {
      logSafeError('Error adding prescription', error);
      onError(selectedPhotos.length
        ? 'Could not finish saving the prescription and its photos. Try again to resume the same save.'
        : 'Error adding prescription. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Ensure document.body exists before using createPortal
  if (typeof document === 'undefined' || !document.body) {
    return null;
  }

  return createPortal(
    <div 
      className={`fixed inset-0 z-50 bg-gray-100 dark:bg-gray-900 overflow-y-auto transition-opacity duration-300 ${
        isVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}
    >
      <div 
        className={`min-h-full bg-white dark:bg-gray-800 shadow-xl transition-transform duration-300 ease-out w-full overflow-x-hidden ${
          isVisible ? 'translate-y-0' : 'translate-y-4'
        }`}
      >
        <div 
          className="sticky top-0 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-4 pb-3 sm:px-6 sm:pb-4 flex items-center justify-between z-10 shadow-sm"
          style={{ paddingTop: `calc(env(safe-area-inset-top, 0px) + 0.75rem)` }}
        >
          <h2 className="text-xl sm:text-2xl font-semibold text-gray-900 dark:text-white">
            Add New Prescription
          </h2>
          <button
            type="button"
            onClick={handleClose}
            disabled={isSubmitting}
            className="p-2 -mr-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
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
        
        <div className="max-w-2xl mx-auto p-4 sm:p-6 md:p-8 pb-8 sm:pb-12 w-full overflow-x-hidden">
      <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6 w-full min-w-0">
        <div className="min-w-0">
          <label htmlFor="name" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Medication Name
          </label>
          <input
            type="text"
            id="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white"
            placeholder="e.g., Atorvastatin"
          />
        </div>

        <div className="min-w-0">
          <label htmlFor="pack-size" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Standard Pack Size
          </label>
          <input
            type="number"
            id="pack-size"
            min="1"
            value={packSize}
            onChange={(e) => setPackSize(e.target.value)}
            required
            className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white"
            placeholder="e.g., 30"
          />
        </div>

        <div className="md:col-span-2">
          <label className="flex items-center gap-2 font-medium text-gray-700 dark:text-gray-300">
            <input type="checkbox" checked={asNeeded} onChange={(e) => setAsNeeded(e.target.checked)} />
            Taken as needed
          </label>
          {asNeeded && (
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
              You can log deliveries. Check the pack for remaining stock. There are no stock estimates or reorder reminders.
            </p>
          )}
        </div>

        {!asNeeded && (
          <>
            <div className="min-w-0">
              <label htmlFor="daily-dose" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Daily Dose (Tablets)
              </label>
              <input
                type="number"
                id="daily-dose"
                min="0.000001"
                step="any"
                value={dailyDose}
                onChange={(e) => setDailyDose(e.target.value)}
                required
                className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white"
                placeholder="e.g., 1 or 0.5"
              />
            </div>
          </>
        )}

        <div className="min-w-0">
          <label htmlFor="start-date" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Tracking Start Date
          </label>
          <input
            type="date"
            id="start-date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            required
            className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white"
            style={{ width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}
          />
        </div>

        <ExpiryInput value={expiryDate} onChange={setExpiryDate} />

        <div className="min-w-0">
          <label htmlFor="start-supply" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Supply on Start Date
          </label>
          <input
            type="number"
            id="start-supply"
            min="0"
            value={startSupply}
            onChange={(e) => setStartSupply(e.target.value)}
            required
            className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white"
            placeholder="How many tablets you have now"
          />
        </div>

        {!asNeeded && (
          <div className="md:col-span-2">
            <DoseScheduleEditor
              startDate={startDate}
              initialDailyDose={dailyDose}
              drafts={doseChangeDrafts}
              onChange={setDoseChangeDrafts}
              disabled={isSubmitting}
              idPrefix="add-dose-change"
            />
          </div>
        )}

        <div className="md:col-span-2">
          <CategorySelector
            userId={userId}
            selectedCategoryId={categoryId}
            onCategoryChange={setCategoryId}
            onError={onError}
            onSuccess={onSuccess}
          />
        </div>

        <div className="md:col-span-2">
          <RenewalFields value={renewal} onChange={setRenewal} initialStart={startDate} />
        </div>

        <div className="md:col-span-2">
          <label htmlFor="notes" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Notes (Optional)
          </label>
          <textarea
            id="notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={4}
            className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white resize-y"
            placeholder="Add any notes about this prescription..."
          />
        </div>

        {!asNeeded && (
          <>
            <div className="md:col-span-2">
              <label htmlFor="reorder-buffer-days" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Reorder Buffer Days
              </label>
              <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
                Number of days before run out date to reorder (based on delivery time). For example: 10 for 10-day delivery, 1 for next-day delivery.
              </p>
              <input
                type="number"
                id="reorder-buffer-days"
                min="1"
                value={reorderBufferDays}
                onChange={(e) => setReorderBufferDays(e.target.value)}
                className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white"
                placeholder="10"
              />
            </div>

            <div className="md:col-span-2">
              <label htmlFor={thresholdInputId} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Email Reminder Thresholds (Optional)
              </label>
              <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
                Days before run out date to receive email reminders. Leave empty to use default settings. Separate from reorder date. A value of 10 skips weekends and bank holidays in England and Wales. Other values count calendar days.
              </p>
              <div className="flex gap-2 mb-2">
                <input
                  id={thresholdInputId}
                  type="number"
                  min="1"
                  value={thresholdInput}
                  onChange={(e) => setThresholdInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addEmailThreshold();
                    }
                  }}
                  placeholder="Days (e.g., 10)"
                  className="flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={addEmailThreshold}
                  disabled={!thresholdInput.trim() || isNaN(parseInt(thresholdInput.trim()))}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  Add
                </button>
              </div>
              {emailThresholds.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {emailThresholds.map((threshold) => (
                    <div
                      key={threshold}
                      className="flex items-center gap-2 px-3 py-1 bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-200 rounded-lg"
                    >
                      <span className="text-sm font-medium">{threshold} {threshold === 10 ? 'working days' : 'days'}</span>
                      <button
                        type="button"
                        onClick={() => setEmailThresholds(emailThresholds.filter(t => t !== threshold))}
                        className="text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-200"
                        aria-label={`Remove ${threshold} days threshold`}
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {!asNeeded && (
          <div className="md:col-span-2">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Daily Medication Reminders (Optional)
            </label>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
              Opt in to daily dose reminders (for example, every day at 7:00 PM) and track taken doses in your history.
            </p>
            <label className="flex items-center gap-2.5 mb-3 cursor-pointer">
              <input
                type="checkbox"
                checked={enableDailyReminders}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setEnableDailyReminders(checked);
                  if (checked && reminderTimes.length === 0) {
                    setReminderTimes([
                      isValidReminderTime(reminderTimeInput)
                        ? reminderTimeInput
                        : DEFAULT_REMINDER_TIME,
                    ]);
                  }
                }}
                className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              />
              <span className="text-sm text-gray-700 dark:text-gray-300">
                Enable daily reminders for this prescription
              </span>
            </label>
            {enableDailyReminders && (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <input
                    type="time"
                    value={reminderTimeInput}
                    onChange={(e) => setReminderTimeInput(e.target.value)}
                    disabled={reminderTimes.length >= MAX_REMINDER_TIMES}
                    className="flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const trimmed = reminderTimeInput.trim();
                      if (
                        isValidReminderTime(trimmed) &&
                        !reminderTimes.includes(trimmed) &&
                        reminderTimes.length < MAX_REMINDER_TIMES
                      ) {
                        setReminderTimes(normalizeReminderTimes([...reminderTimes, trimmed]));
                      }
                    }}
                    disabled={
                      !isValidReminderTime(reminderTimeInput) ||
                      reminderTimes.includes(reminderTimeInput.trim()) ||
                      reminderTimes.length >= MAX_REMINDER_TIMES
                    }
                    className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    Add
                  </button>
                </div>
                {reminderTimes.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {reminderTimes.map((time) => (
                      <div
                        key={time}
                        className="flex items-center gap-2 px-3 py-1 bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-200 rounded-lg"
                      >
                        <span className="text-sm font-medium">{formatReminderTime(time)}</span>
                        <button
                          type="button"
                          onClick={() => {
                            const next = reminderTimes.filter((t) => t !== time);
                            setReminderTimes(next);
                            if (next.length === 0) {
                              setEnableDailyReminders(false);
                            }
                          }}
                          className="text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-200"
                          aria-label={`Remove ${formatReminderTime(time)} reminder`}
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <div className="md:col-span-2">
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Tablet Icon (Optional)
          </label>
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
            Pick a shape, size, and color so you can recognize this tablet at a glance.
          </p>
          <label className="flex items-center gap-2.5 mb-3 cursor-pointer">
            <input
              type="checkbox"
              checked={showTabletIcon}
              onChange={(e) => setShowTabletIcon(e.target.checked)}
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <span className="text-sm text-gray-700 dark:text-gray-300">
              Show a tablet icon for this prescription
            </span>
          </label>
          {showTabletIcon && (
            <TabletIconPicker
              value={tabletIcon}
              onChange={setTabletIcon}
              disabled={isSubmitting}
              idPrefix="add-tablet-icon"
            />
          )}
        </div>

        <div className="md:col-span-2">
          <PhotoUpload
            onPhotosChange={setSelectedPhotos}
            onSizeErrorChange={setPhotoSizeError}
            disabled={isSubmitting || photoAttempt !== null}
            maxPhotos={5}
            existingPhotos={0}
            resetKey={photoUploadResetKey}
          />
          {photoSizeError && (
            <div className="mt-2 text-sm">
              <p role="alert" className="text-red-700 dark:text-red-300">{photoSizeError}</p>
              <button type="button" className="underline" onClick={() => setPhotoSizeError(null)}>
                Discard rejected selection
              </button>
            </div>
          )}
        </div>

        <div className="md:col-span-2 flex flex-col sm:flex-row gap-3 sm:gap-4 pt-2">
          <button
            type="button"
            onClick={handleClose}
            disabled={isSubmitting}
            className="w-full sm:w-auto bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold py-3 px-6 rounded-lg shadow-sm hover:bg-gray-300 dark:hover:bg-gray-600 focus:outline-none focus:ring-2 focus:ring-gray-500 focus:ring-offset-2 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full sm:w-auto bg-blue-600 dark:bg-blue-500 text-white font-bold py-3 px-8 rounded-lg shadow-md hover:bg-blue-700 dark:hover:bg-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? 'Adding...' : photoAttempt ? 'Retry Save' : 'Add Prescription'}
          </button>
        </div>
      </form>
        </div>
      </div>
    </div>,
    document.body
  );
}

