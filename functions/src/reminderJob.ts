import { calculateSupplyInfo, type PrescriptionData } from './utils/supplyCalculator';
import {
  generateReorderEmailHTML,
  generateCombinedReorderEmailHTML,
  generateRunOutDayReminderHTML,
} from './utils/emailService';
import { normalizeDate, dateDiffInDays, addDays } from './utils/dateUtils';
import { logSafeError } from './utils/safeLog';

/**
 * The parts of an Auth user record the reminder job may use.
 * Matches firebase-admin's UserRecord so a record can be passed straight in.
 */
export interface ReminderAccount {
  email?: string | null;
  emailVerified: boolean;
  disabled?: boolean;
  displayName?: string | null;
}

export interface ReminderRecipient {
  email: string;
  name: string;
}

export type RecipientDecision =
  | { eligible: true; recipient: ReminderRecipient }
  | { eligible: false; reason: 'no-email' | 'unverified' | 'disabled' };

/**
 * Decides whether an account may receive reminder email.
 *
 * Reminders contain medication names and dates, so they go only to an
 * address the account holder has proved they control. Password accounts
 * start unverified; Google sign-ins arrive verified. This mirrors the iOS
 * `AccountAccess` gate. Check this before reading any prescription data.
 */
export function reminderRecipient(account: ReminderAccount): RecipientDecision {
  if (account.disabled) return { eligible: false, reason: 'disabled' };
  const email = account.email?.trim();
  if (!email) return { eligible: false, reason: 'no-email' };
  if (account.emailVerified !== true) return { eligible: false, reason: 'unverified' };
  const name = account.displayName?.trim() || email.split('@')[0] || 'there';
  return { eligible: true, recipient: { email, name } };
}

export interface ReminderMessage {
  to: string;
  subject: string;
  html: string;
}

/** Data access for one run, injected so tests can use synthetic accounts. */
export interface ReminderDeps {
  getAccount(userId: string): Promise<ReminderAccount>;
  getDefaultThresholds(userId: string): Promise<number[] | null>;
  getPrescriptions(userId: string): Promise<PrescriptionData[]>;
  send(message: ReminderMessage): Promise<void>;
}

/** Aggregate counts: the only figures the job logs. */
export interface ReminderSummary {
  users: number;
  emailsSent: number;
  skippedUnverified: number;
  skippedNoEmail: number;
  skippedDisabled: number;
  errors: number;
}

const DEFAULT_THRESHOLDS = [10];

/**
 * Checks each user's prescriptions and sends reorder and run-out reminders.
 * Never logs user IDs, emails, names, paths or prescription details.
 */
export async function runReminderCheck(
  userIds: Iterable<string>,
  deps: ReminderDeps,
  now: Date = new Date()
): Promise<ReminderSummary> {
  const today = normalizeDate(now);
  const todayStr = today.toISOString().split('T')[0];
  const summary: ReminderSummary = {
    users: 0,
    emailsSent: 0,
    skippedUnverified: 0,
    skippedNoEmail: 0,
    skippedDisabled: 0,
    errors: 0,
  };

  for (const userId of userIds) {
    summary.users++;

    let decision: RecipientDecision;
    try {
      decision = reminderRecipient(await deps.getAccount(userId));
    } catch (error) {
      summary.errors++;
      logSafeError('Reorder check: auth lookup', error);
      continue;
    }

    // Stop before any prescription data is read for an ineligible address.
    if (!decision.eligible) {
      if (decision.reason === 'unverified') summary.skippedUnverified++;
      else if (decision.reason === 'disabled') summary.skippedDisabled++;
      else summary.skippedNoEmail++;
      continue;
    }
    const { recipient } = decision;

    let defaultThresholds = DEFAULT_THRESHOLDS;
    try {
      const thresholds = await deps.getDefaultThresholds(userId);
      if (Array.isArray(thresholds)) defaultThresholds = thresholds;
    } catch (error) {
      logSafeError('Reorder check: settings lookup', error);
    }

    let prescriptions: PrescriptionData[];
    try {
      prescriptions = await deps.getPrescriptions(userId);
    } catch (error) {
      summary.errors++;
      logSafeError('Reorder check: prescriptions lookup', error);
      continue;
    }
    if (prescriptions.length === 0) continue;

    const needingReorder: Array<{
      prescription: PrescriptionData;
      runOutDate: Date;
      currentSupply: number;
      thresholdDays: number; // Which threshold triggered this email
    }> = [];
    const runOutToday: Array<{
      prescription: PrescriptionData;
      runOutDate: Date;
      currentSupply: number;
    }> = [];

    for (const prescription of prescriptions) {
      const supplyInfo = calculateSupplyInfo(prescription);
      const normalizedRunOutDate = normalizeDate(supplyInfo.runOutDate);
      const runOutDateStr = normalizedRunOutDate.toISOString().split('T')[0];

      // Run out today with no delivery logged today. Checked before supply,
      // because a delivery may have arrived but not been logged yet.
      if (runOutDateStr === todayStr) {
        const hasDeliveryToday = prescription.supplyLog.some((log) => {
          const logDateStr = normalizeDate(log.date.toDate()).toISOString().split('T')[0];
          return logDateStr === todayStr;
        });
        if (!hasDeliveryToday) {
          runOutToday.push({
            prescription,
            runOutDate: supplyInfo.runOutDate,
            currentSupply: supplyInfo.currentSupply,
          });
        }
        continue; // Don't check thresholds if running out today
      }

      // Skip if already run out or no supply
      if (normalizedRunOutDate < today || supplyInfo.currentSupply <= 0) continue;

      const thresholds = prescription.emailThresholds && prescription.emailThresholds.length > 0
        ? prescription.emailThresholds
        : defaultThresholds;

      for (const thresholdDays of thresholds) {
        const thresholdDate = addDays(supplyInfo.runOutDate, -thresholdDays);
        if (dateDiffInDays(thresholdDate, today) <= 0) {
          const existing = needingReorder.find((p) => p.prescription.id === prescription.id);
          if (!existing) {
            needingReorder.push({
              prescription,
              runOutDate: supplyInfo.runOutDate,
              currentSupply: supplyInfo.currentSupply,
              thresholdDays,
            });
          } else if (thresholdDays < existing.thresholdDays) {
            existing.thresholdDays = thresholdDays;
          }
          break; // One email per prescription per day, most urgent threshold
        }
      }
    }

    if (needingReorder.length > 0) {
      try {
        let subject: string;
        let html: string;
        if (needingReorder.length === 1) {
          const item = needingReorder[0];
          subject = `Reorder Reminder: ${item.prescription.name}`;
          html = generateReorderEmailHTML(
            recipient.name,
            item.prescription.name,
            item.runOutDate,
            item.currentSupply,
            item.thresholdDays
          );
        } else {
          subject = `Reorder Reminders: ${needingReorder.length} Prescription(s)`;
          html = generateCombinedReorderEmailHTML(recipient.name, needingReorder);
        }
        await deps.send({ to: recipient.email, subject, html });
        summary.emailsSent++;
      } catch (error) {
        summary.errors++;
        logSafeError('Reorder check: send reorder reminder', error);
      }
    }

    if (runOutToday.length > 0) {
      try {
        const subject = runOutToday.length === 1
          ? `Run Out Day Reminder: ${runOutToday[0].prescription.name}`
          : `Run Out Day Reminders: ${runOutToday.length} Prescription(s)`;
        const html = generateRunOutDayReminderHTML(recipient.name, runOutToday);
        await deps.send({ to: recipient.email, subject, html });
        summary.emailsSent++;
      } catch (error) {
        summary.errors++;
        logSafeError('Reorder check: send run-out reminder', error);
      }
    }
  }

  return summary;
}
