import { useState, useEffect, useMemo, useCallback } from 'react';
import type { DoseLog, Prescription } from '../types';
import { civilDayFromLocalDate, formatCivilDay } from '../utils/civilDay';
import {
  formatReminderTime,
  getNotificationsToTrigger,
  getScheduledDosesForDate,
  pruneNotifiedKeys,
  type ScheduledDose,
} from '../utils/medicationReminders';
import { logSafeError } from '../utils/safeLog';

const BROWSER_ALERTS_STORAGE_KEY = 'medication_reminders_browser_alerts_v1';
const NOTIFIED_DOSES_STORAGE_KEY = 'medication_reminders_notified_v1';
const CHECK_INTERVAL_MS = 30_000;

export type BrowserNotificationPermission = NotificationPermission | 'unsupported';

function getBrowserNotificationPermission(): BrowserNotificationPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

function readBrowserAlertsOptIn(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(BROWSER_ALERTS_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeBrowserAlertsOptIn(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(BROWSER_ALERTS_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

function readNotifiedKeys(todayStr: string): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(NOTIFIED_DOSES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const pruned = pruneNotifiedKeys(parsed as Record<string, string>, todayStr);
    if (Object.keys(pruned).length !== Object.keys(parsed as Record<string, string>).length) {
      window.localStorage.setItem(NOTIFIED_DOSES_STORAGE_KEY, JSON.stringify(pruned));
    }
    return pruned;
  } catch {
    return {};
  }
}

function writeNotifiedKeys(entries: Record<string, string>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(NOTIFIED_DOSES_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Ignore storage failures.
  }
}

async function dispatchBrowserNotification(dose: ScheduledDose): Promise<void> {
  const title = 'Medication Reminder';
  const options: NotificationOptions = {
    body: `Time to take ${dose.prescription.name} (${formatReminderTime(dose.scheduledTime)})`,
    icon: '/logo.png',
    tag: dose.key,
  };

  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.getRegistration();
      if (registration && typeof registration.showNotification === 'function') {
        await registration.showNotification(title, options);
        return;
      }
    }
  } catch (error) {
    logSafeError('Service worker notification failed', error);
  }

  try {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      new Notification(title, options);
    }
  } catch (error) {
    logSafeError('Browser notification failed', error);
  }
}

export interface UseMedicationRemindersResult {
  todayDoses: ScheduledDose[];
  dueCount: number;
  hasConfiguredReminders: boolean;
  permission: BrowserNotificationPermission;
  browserAlertsEnabled: boolean;
  enableBrowserAlerts: () => Promise<BrowserNotificationPermission>;
  disableBrowserAlerts: () => void;
}

/**
 * Evaluates today's daily medication reminders on a 30-second heartbeat and
 * dispatches opt-in browser notifications for due, unlogged doses.
 */
export function useMedicationReminders(
  prescriptions: readonly Prescription[],
  doseLogs: readonly DoseLog[]
): UseMedicationRemindersResult {
  const [now, setNow] = useState<Date>(() => new Date());
  const [permission, setPermission] = useState<BrowserNotificationPermission>(
    getBrowserNotificationPermission
  );
  const [browserAlertsOptIn, setBrowserAlertsOptIn] = useState<boolean>(readBrowserAlertsOptIn);

  // Keep the clock current during a pause so resuming never replays an old day.
  // getScheduledDosesForDate excludes paused records before notification selection.
  const hasConfiguredReminders = useMemo(
    () =>
      prescriptions.some(
        (prescription) =>
          !prescription.asNeeded &&
          Boolean(prescription.medicationReminder?.enabled) &&
          (prescription.medicationReminder?.times?.length ?? 0) > 0
      ),
    [prescriptions]
  );

  // Tick every 30 seconds while at least one reminder is enabled, plus when tab becomes visible.
  useEffect(() => {
    if (!hasConfiguredReminders) return;

    const refresh = () => {
      setNow(new Date());
      setPermission(getBrowserNotificationPermission());
    };

    const intervalId = window.setInterval(refresh, CHECK_INTERVAL_MS);
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [hasConfiguredReminders]);

  const todayDoses = useMemo(
    () => getScheduledDosesForDate(prescriptions, doseLogs, now),
    [prescriptions, doseLogs, now]
  );

  const dueCount = useMemo(
    () => todayDoses.filter((dose) => dose.state === 'due').length,
    [todayDoses]
  );

  const browserAlertsEnabled = browserAlertsOptIn && permission === 'granted';

  // Fire opt-in browser notifications at most once per dose occurrence per device.
  useEffect(() => {
    if (!browserAlertsEnabled || todayDoses.length === 0) return;

    const todayStr = formatCivilDay(civilDayFromLocalDate(now));
    const notifiedMap = readNotifiedKeys(todayStr);
    const notifiedSet = new Set(Object.keys(notifiedMap));
    const toTrigger = getNotificationsToTrigger(todayDoses, notifiedSet);

    if (toTrigger.length === 0) return;

    const updatedMap = { ...notifiedMap };
    for (const dose of toTrigger) {
      updatedMap[dose.key] = todayStr;
    }
    writeNotifiedKeys(updatedMap);

    for (const dose of toTrigger) {
      void dispatchBrowserNotification(dose);
    }
  }, [browserAlertsEnabled, todayDoses, now]);

  const enableBrowserAlerts = useCallback(async (): Promise<BrowserNotificationPermission> => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setPermission('unsupported');
      return 'unsupported';
    }

    let result: NotificationPermission = Notification.permission;
    if (result === 'default') {
      try {
        result = await Notification.requestPermission();
      } catch (error) {
        logSafeError('Error requesting notification permission', error);
        result = Notification.permission;
      }
    }

    setPermission(result);
    if (result === 'granted') {
      setBrowserAlertsOptIn(true);
      writeBrowserAlertsOptIn(true);
    } else {
      setBrowserAlertsOptIn(false);
      writeBrowserAlertsOptIn(false);
    }
    return result;
  }, []);

  const disableBrowserAlerts = useCallback(() => {
    setBrowserAlertsOptIn(false);
    writeBrowserAlertsOptIn(false);
  }, []);

  return {
    todayDoses,
    dueCount,
    hasConfiguredReminders,
    permission,
    browserAlertsEnabled,
    enableBrowserAlerts,
    disableBrowserAlerts,
  };
}
