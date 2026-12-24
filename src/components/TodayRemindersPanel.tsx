import { useState } from 'react';
import type { DoseStatus } from '../types';
import type { BrowserNotificationPermission } from '../hooks/useMedicationReminders';
import { formatReminderTime, type ScheduledDose } from '../utils/medicationReminders';
import { TabletIconSvg } from './TabletIconSvg';

interface TodayRemindersPanelProps {
  todayDoses: ScheduledDose[];
  dueCount: number;
  permission: BrowserNotificationPermission;
  browserAlertsEnabled: boolean;
  onEnableBrowserAlerts: () => Promise<BrowserNotificationPermission>;
  onDisableBrowserAlerts: () => void;
  onMarkDose: (dose: ScheduledDose, status: DoseStatus) => Promise<void>;
  onUndoDose: (logId: string) => Promise<void>;
  onOpenHistory: () => void;
}

function formatLoggedTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function TodayRemindersPanel({
  todayDoses,
  dueCount,
  permission,
  browserAlertsEnabled,
  onEnableBrowserAlerts,
  onDisableBrowserAlerts,
  onMarkDose,
  onUndoDose,
  onOpenHistory,
}: TodayRemindersPanelProps) {
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [isTogglingAlerts, setIsTogglingAlerts] = useState(false);

  if (todayDoses.length === 0) {
    return null;
  }

  const takenCount = todayDoses.filter((dose) => dose.state === 'taken').length;
  const completedCount = todayDoses.filter(
    (dose) => dose.state === 'taken' || dose.state === 'skipped'
  ).length;
  const allCompleted = completedCount === todayDoses.length;

  const handleMark = async (dose: ScheduledDose, status: DoseStatus) => {
    setPendingKey(dose.key);
    try {
      await onMarkDose(dose, status);
    } finally {
      setPendingKey(null);
    }
  };

  const handleUndo = async (dose: ScheduledDose) => {
    if (!dose.log) return;
    setPendingKey(dose.key);
    try {
      await onUndoDose(dose.log.id);
    } finally {
      setPendingKey(null);
    }
  };

  const handleToggleBrowserAlerts = async () => {
    if (browserAlertsEnabled) {
      onDisableBrowserAlerts();
      return;
    }
    setIsTogglingAlerts(true);
    try {
      await onEnableBrowserAlerts();
    } finally {
      setIsTogglingAlerts(false);
    }
  };

  return (
    <section
      aria-label="Today's medication reminders"
      className="mb-6 bg-white dark:bg-gray-800 rounded-xl shadow-md border border-gray-200 dark:border-gray-700 p-4 sm:p-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
        <div className="flex items-center gap-2.5 flex-wrap">
          <svg
            className="w-5 h-5 text-blue-600 dark:text-blue-400 flex-shrink-0"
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
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Today&apos;s Medication Reminders
          </h2>
          {dueCount > 0 ? (
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
              {dueCount} due now
            </span>
          ) : allCompleted ? (
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300">
              {takenCount} of {todayDoses.length} taken
            </span>
          ) : (
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300">
              {takenCount} of {todayDoses.length} taken
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {permission !== 'unsupported' &&
            (permission === 'denied' ? (
              <span
                className="text-xs text-gray-500 dark:text-gray-400 px-2.5 py-1.5 rounded-lg bg-gray-100 dark:bg-gray-700"
                title="Browser notifications are blocked in your browser settings. In-app reminders will still appear here."
              >
                Browser alerts blocked
              </span>
            ) : (
              <button
                type="button"
                onClick={handleToggleBrowserAlerts}
                disabled={isTogglingAlerts}
                className={`text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors disabled:opacity-50 ${
                  browserAlertsEnabled
                    ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800 hover:bg-blue-100 dark:hover:bg-blue-900/50'
                    : 'bg-gray-50 dark:bg-gray-700 text-gray-700 dark:text-gray-300 border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-600'
                }`}
              >
                {browserAlertsEnabled ? 'Browser alerts on' : 'Enable browser alerts'}
              </button>
            ))}

          <button
            type="button"
            onClick={onOpenHistory}
            className="text-xs font-medium px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
          >
            Dose History
          </button>
        </div>
      </div>

      <div className="space-y-2.5">
        {todayDoses.map((dose) => {
          const isPending = pendingKey === dose.key;
          const isDue = dose.state === 'due';
          const isTaken = dose.state === 'taken';
          const isSkipped = dose.state === 'skipped';

          const rowClasses = isDue
            ? 'bg-amber-50 dark:bg-amber-900/20 border-amber-300 dark:border-amber-700'
            : isTaken
              ? 'bg-green-50/70 dark:bg-green-900/15 border-green-200 dark:border-green-800'
              : 'bg-gray-50 dark:bg-gray-700/60 border-gray-200 dark:border-gray-600';

          return (
            <div
              key={dose.key}
              className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-lg border ${rowClasses}`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span
                  className={`text-xs font-semibold px-2.5 py-1 rounded-md flex-shrink-0 ${
                    isDue
                      ? 'bg-amber-200 text-amber-900 dark:bg-amber-800 dark:text-amber-100'
                      : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 border border-gray-200 dark:border-gray-600'
                  }`}
                >
                  {formatReminderTime(dose.scheduledTime)}
                </span>
                <div className="flex items-center gap-2.5 min-w-0">
                  {dose.prescription.tabletIcon && (
                    <TabletIconSvg
                      icon={dose.prescription.tabletIcon}
                      className="w-6 h-6"
                      decorative
                    />
                  )}
                  <div className="min-w-0">
                    <p className="font-semibold text-gray-900 dark:text-white truncate">
                      {dose.prescription.name}
                    </p>
                    <p className="text-xs text-gray-600 dark:text-gray-300">
                      {isDue && 'Due now'}
                      {dose.state === 'upcoming' && 'Scheduled later today'}
                      {isTaken &&
                        (dose.log
                          ? `Taken at ${formatLoggedTime(dose.log.loggedAt.toDate())}`
                          : 'Taken')}
                      {isSkipped && 'Skipped'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-shrink-0">
                {isTaken || isSkipped ? (
                  <>
                    <span
                      className={`text-xs font-semibold px-2.5 py-1 rounded-md ${
                        isTaken
                          ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
                          : 'bg-gray-200 text-gray-700 dark:bg-gray-600 dark:text-gray-200'
                      }`}
                    >
                      {isTaken ? 'Taken' : 'Skipped'}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleUndo(dose)}
                      disabled={isPending}
                      className="text-xs font-medium px-2.5 py-1.5 rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors disabled:opacity-50"
                    >
                      {isPending ? 'Updating...' : 'Undo'}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => handleMark(dose, 'taken')}
                      disabled={isPending}
                      className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-green-600 text-white hover:bg-green-700 transition-colors disabled:opacity-50"
                    >
                      {isPending ? 'Saving...' : 'Mark Taken'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMark(dose, 'skipped')}
                      disabled={isPending}
                      className="text-xs font-medium px-3 py-1.5 rounded-lg bg-gray-200 dark:bg-gray-600 text-gray-800 dark:text-gray-100 hover:bg-gray-300 dark:hover:bg-gray-500 transition-colors disabled:opacity-50"
                    >
                      Skip
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
        Marking doses is optional and tracked in your dose history without changing automatic supply estimates.
      </p>
    </section>
  );
}
