import { useState, useEffect, useMemo } from 'react';
import { Modal } from './Modal';
import type { DoseLog, MedicationReminder, Prescription } from '../types';
import { civilDayToLocalDate, parseCivilDay } from '../utils/civilDay';
import { formatDisplayDate } from '../utils/dateUtils';
import {
  DEFAULT_REMINDER_TIME,
  MAX_REMINDER_TIMES,
  formatReminderTime,
  isValidReminderTime,
  normalizeReminderTimes,
  sortDoseLogsDesc,
  summarizeDoseHistory,
} from '../utils/medicationReminders';
import { logSafeError } from '../utils/safeLog';

interface MedicationReminderModalProps {
  prescription: Prescription | null;
  doseLogs: DoseLog[];
  isOpen: boolean;
  initialTab?: 'schedule' | 'history';
  onClose: () => void;
  onSaveReminder: (prescriptionId: string, reminder: MedicationReminder | null) => Promise<void>;
  onUndoDose: (logId: string) => Promise<void>;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
}

function formatDoseDate(dateStr: string): string {
  const day = parseCivilDay(dateStr);
  if (day === null) return dateStr;
  return formatDisplayDate(civilDayToLocalDate(day));
}

function formatLoggedTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function MedicationReminderModal({
  prescription,
  doseLogs,
  isOpen,
  initialTab = 'schedule',
  onClose,
  onSaveReminder,
  onUndoDose,
  onError,
  onSuccess,
}: MedicationReminderModalProps) {
  const [activeTab, setActiveTab] = useState<'schedule' | 'history'>(initialTab);
  const [enabled, setEnabled] = useState(false);
  const [times, setTimes] = useState<string[]>([]);
  const [timeInput, setTimeInput] = useState(DEFAULT_REMINDER_TIME);
  const [isSaving, setIsSaving] = useState(false);
  const [deletingLogId, setDeletingLogId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !prescription) return;
    setActiveTab(initialTab);
    setEnabled(Boolean(prescription.medicationReminder?.enabled));
    setTimes(normalizeReminderTimes(prescription.medicationReminder?.times ?? []));
    setTimeInput(DEFAULT_REMINDER_TIME);
    setIsSaving(false);
    setDeletingLogId(null);
  }, [isOpen, prescription, initialTab]);

  const prescriptionLogs = useMemo(() => {
    if (!prescription) return [];
    return sortDoseLogsDesc(doseLogs.filter((log) => log.prescriptionId === prescription.id));
  }, [doseLogs, prescription]);

  const summary = useMemo(() => summarizeDoseHistory(prescriptionLogs), [prescriptionLogs]);

  if (!prescription) {
    return null;
  }

  const handleToggleEnabled = (nextEnabled: boolean) => {
    setEnabled(nextEnabled);
    if (nextEnabled && times.length === 0) {
      const seed = isValidReminderTime(timeInput) ? timeInput : DEFAULT_REMINDER_TIME;
      setTimes([seed]);
    }
  };

  const handleAddTime = () => {
    const trimmed = timeInput.trim();
    if (!isValidReminderTime(trimmed)) {
      onError('Please enter a valid 24-hour time (HH:MM).');
      return;
    }
    if (times.includes(trimmed)) {
      onError(`${formatReminderTime(trimmed)} is already in the reminder list.`);
      return;
    }
    if (times.length >= MAX_REMINDER_TIMES) {
      onError(`You can set at most ${MAX_REMINDER_TIMES} daily reminder times per prescription.`);
      return;
    }
    setTimes(normalizeReminderTimes([...times, trimmed]));
  };

  const handleRemoveTime = (timeToRemove: string) => {
    const next = times.filter((time) => time !== timeToRemove);
    setTimes(next);
    if (next.length === 0) {
      setEnabled(false);
    }
  };

  const handleSave = async () => {
    if (enabled && times.length === 0) {
      onError('Add at least one daily reminder time before enabling reminders.');
      return;
    }

    setIsSaving(true);
    try {
      const payload: MedicationReminder | null =
        times.length > 0 ? { enabled, times: normalizeReminderTimes(times) } : null;
      await onSaveReminder(prescription.id, payload);
      onSuccess(
        payload?.enabled
          ? `Daily reminders saved for ${prescription.name}.`
          : `Daily reminders updated for ${prescription.name}.`
      );
      onClose();
    } catch (error) {
      logSafeError('Error saving medication reminder', error);
      onError('Error saving medication reminders. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleUndoLog = async (logId: string) => {
    setDeletingLogId(logId);
    try {
      await onUndoDose(logId);
    } finally {
      setDeletingLogId(null);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      closeOnBackdropClick={!isSaving}
      maxWidth="2xl"
      contentClassName="p-6 sm:p-8"
    >
      <div className="flex justify-between items-start mb-5">
        <div>
          <h2 className="text-2xl font-semibold text-gray-900 dark:text-white">
            Medication Reminders
          </h2>
          <p className="text-base text-gray-600 dark:text-gray-300 mt-1">{prescription.name}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={isSaving}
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

      {/* Tabs */}
      <div className="flex border-b border-gray-200 dark:border-gray-700 mb-6" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'schedule'}
          onClick={() => setActiveTab('schedule')}
          className={`px-4 py-2 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === 'schedule'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400 dark:border-blue-400'
              : 'border-transparent text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
          }`}
        >
          Daily Schedule
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'history'}
          onClick={() => setActiveTab('history')}
          className={`px-4 py-2 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === 'history'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400 dark:border-blue-400'
              : 'border-transparent text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
          }`}
        >
          Dose History ({prescriptionLogs.length})
        </button>
      </div>

      {activeTab === 'schedule' ? (
        <div className="space-y-5">
          <label className="flex items-start gap-3 p-4 bg-gray-50 dark:bg-gray-700/60 rounded-lg border border-gray-200 dark:border-gray-600 cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => handleToggleEnabled(e.target.checked)}
              disabled={isSaving}
              className="mt-1 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <div>
              <span className="block text-sm font-semibold text-gray-900 dark:text-white">
                Enable daily medication reminders
              </span>
              <span className="block text-xs text-gray-600 dark:text-gray-300 mt-0.5">
                Show daily reminders in the app (and optional browser notifications) at the times below.
              </span>
            </div>
          </label>

          <div>
            <label
              htmlFor="reminder-time-input"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
            >
              Daily Reminder Times (up to {MAX_REMINDER_TIMES})
            </label>
            <div className="flex gap-2">
              <input
                id="reminder-time-input"
                type="time"
                value={timeInput}
                onChange={(e) => setTimeInput(e.target.value)}
                disabled={isSaving || times.length >= MAX_REMINDER_TIMES}
                className="flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg dark:bg-gray-700 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
              <button
                type="button"
                onClick={handleAddTime}
                disabled={isSaving || !isValidReminderTime(timeInput) || times.length >= MAX_REMINDER_TIMES}
                className="px-4 py-2 bg-blue-600 text-white font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Add Time
              </button>
            </div>

            {times.length > 0 ? (
              <div className="flex flex-wrap gap-2 mt-3">
                {times.map((time) => (
                  <div
                    key={time}
                    className="flex items-center gap-2 px-3 py-1.5 bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-200 rounded-lg"
                  >
                    <span className="text-sm font-medium">{formatReminderTime(time)}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveTime(time)}
                      disabled={isSaving}
                      className="text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-200 disabled:opacity-50"
                      aria-label={`Remove ${formatReminderTime(time)} reminder`}
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M6 18L18 6M6 6l12 12"
                        />
                      </svg>
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-3">
                No reminder times set yet. Add a time (for example, 7:00 PM) and enable reminders.
              </p>
            )}
          </div>

          <p className="text-xs text-gray-500 dark:text-gray-400">
            Marking doses as taken or skipped is optional and recorded only in your dose history. Automatic stock estimates and reorder dates are unchanged.
          </p>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold py-2 px-5 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="bg-blue-600 text-white font-bold py-2 px-6 rounded-lg hover:bg-blue-700 shadow-md transition-colors disabled:opacity-50"
            >
              {isSaving ? 'Saving...' : 'Save Reminders'}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Summary */}
          <div className="grid grid-cols-2 gap-3">
            <div className="p-3.5 bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-200 dark:border-gray-600">
              <p className="text-xs font-medium text-gray-500 dark:text-gray-400">Last 7 days</p>
              <p className="text-base font-bold text-gray-900 dark:text-white mt-0.5">
                {summary.recentTaken} taken
                {summary.recentSkipped > 0 ? `, ${summary.recentSkipped} skipped` : ''}
              </p>
            </div>
            <div className="p-3.5 bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-200 dark:border-gray-600">
              <p className="text-xs font-medium text-gray-500 dark:text-gray-400">All time</p>
              <p className="text-base font-bold text-gray-900 dark:text-white mt-0.5">
                {summary.taken} taken
                {summary.skipped > 0 ? `, ${summary.skipped} skipped` : ''}
              </p>
            </div>
          </div>

          {prescriptionLogs.length === 0 ? (
            <div className="text-center py-8 text-gray-500 dark:text-gray-400">
              <p>No doses logged for {prescription.name} yet.</p>
              <p className="text-sm mt-1">
                Enable a daily reminder to log doses from Today&apos;s Medication Reminders.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
              {prescriptionLogs.map((log) => (
                <div
                  key={log.id}
                  className="flex items-center justify-between gap-3 p-3.5 bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-200 dark:border-gray-600"
                >
                  <div>
                    <p className="text-sm font-semibold text-gray-900 dark:text-white">
                      {formatDoseDate(log.date)} &middot; {formatReminderTime(log.scheduledTime)}
                    </p>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                      Logged at {formatLoggedTime(log.loggedAt.toDate())}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs font-semibold px-2.5 py-1 rounded-md ${
                        log.status === 'taken'
                          ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
                          : 'bg-gray-200 text-gray-700 dark:bg-gray-600 dark:text-gray-200'
                      }`}
                    >
                      {log.status === 'taken' ? 'Taken' : 'Skipped'}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleUndoLog(log.id)}
                      disabled={deletingLogId === log.id}
                      className="text-xs font-medium px-2.5 py-1 rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors disabled:opacity-50"
                    >
                      {deletingLogId === log.id ? 'Removing...' : 'Remove'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={onClose}
              className="bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold py-2 px-6 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
