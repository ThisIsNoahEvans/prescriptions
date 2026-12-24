import { useState, useMemo } from 'react';
import { Modal } from './Modal';
import type { DoseLog } from '../types';
import { civilDayToLocalDate, parseCivilDay } from '../utils/civilDay';
import { formatDisplayDate } from '../utils/dateUtils';
import {
  formatReminderTime,
  sortDoseLogsDesc,
  summarizeDoseHistory,
} from '../utils/medicationReminders';

interface DoseHistoryModalProps {
  doseLogs: DoseLog[];
  isOpen: boolean;
  onClose: () => void;
  onUndoDose: (logId: string) => Promise<void>;
}

function formatDoseDate(dateStr: string): string {
  const day = parseCivilDay(dateStr);
  if (day === null) return dateStr;
  return formatDisplayDate(civilDayToLocalDate(day));
}

function formatLoggedTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function DoseHistoryModal({
  doseLogs,
  isOpen,
  onClose,
  onUndoDose,
}: DoseHistoryModalProps) {
  const [selectedPrescriptionId, setSelectedPrescriptionId] = useState<string>('all');
  const [deletingLogId, setDeletingLogId] = useState<string | null>(null);

  const medicationOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const log of doseLogs) {
      if (!byId.has(log.prescriptionId)) {
        byId.set(log.prescriptionId, log.prescriptionName);
      }
    }
    return [...byId.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [doseLogs]);

  const filteredLogs = useMemo(() => {
    const matching =
      selectedPrescriptionId === 'all'
        ? doseLogs
        : doseLogs.filter((log) => log.prescriptionId === selectedPrescriptionId);
    return sortDoseLogsDesc(matching);
  }, [doseLogs, selectedPrescriptionId]);

  const summary = useMemo(() => summarizeDoseHistory(filteredLogs), [filteredLogs]);

  const handleRemove = async (logId: string) => {
    setDeletingLogId(logId);
    try {
      await onUndoDose(logId);
    } finally {
      setDeletingLogId(null);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} maxWidth="2xl" contentClassName="p-6 sm:p-8">
      <div className="flex justify-between items-start mb-6">
        <div>
          <h2 className="text-2xl font-semibold text-gray-900 dark:text-white">Dose History</h2>
          <p className="text-sm text-gray-600 dark:text-gray-300 mt-1">
            Logged daily medication doses across your prescriptions
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors"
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

      <div className="space-y-4">
        {medicationOptions.length > 1 && (
          <div>
            <label
              htmlFor="dose-history-filter"
              className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1"
            >
              Filter by medication
            </label>
            <select
              id="dose-history-filter"
              value={selectedPrescriptionId}
              onChange={(e) => setSelectedPrescriptionId(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            >
              <option value="all">All medications ({doseLogs.length})</option>
              {medicationOptions.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        )}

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

        {filteredLogs.length === 0 ? (
          <div className="text-center py-8 text-gray-500 dark:text-gray-400">
            <p>No doses logged yet.</p>
            <p className="text-sm mt-1">
              Set a daily reminder on any prescription to mark doses taken or skipped.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
            {filteredLogs.map((log) => (
              <div
                key={log.id}
                className="flex items-center justify-between gap-3 p-3.5 bg-gray-50 dark:bg-gray-700 rounded-lg border border-gray-200 dark:border-gray-600"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                    {log.prescriptionName}
                  </p>
                  <p className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
                    {formatDoseDate(log.date)} &middot; {formatReminderTime(log.scheduledTime)} (logged{' '}
                    {formatLoggedTime(log.loggedAt.toDate())})
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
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
                    onClick={() => handleRemove(log.id)}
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
      </div>

      <div className="mt-6 flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-bold py-2 px-6 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
        >
          Close
        </button>
      </div>
    </Modal>
  );
}
