import { calculateSupplyInfo } from './utils/supplyCalculator';
import type { PrescriptionData } from './utils/supplyCalculator';
import { normalizeDate, dateDiffInDays, addDays } from './utils/dateUtils';
import {
  generateReorderEmailHTML,
  generateCombinedReorderEmailHTML,
  generateRunOutDayReminderHTML,
} from './utils/emailService';

/**
 * The part of a Firestore query document snapshot this module reads.
 * `id` is the document ID: the only reliable identity for a prescription.
 * Records created on the web or iOS do not store an `id` field in their data.
 */
export interface PrescriptionSnapshot {
  id: string;
  data(): unknown;
}

export interface ReorderItem {
  prescriptionId: string;
  prescription: PrescriptionData;
  runOutDate: Date;
  currentSupply: number;
  thresholdDays: number; // Which threshold triggered this email
}

export interface RunOutItem {
  prescriptionId: string;
  prescription: PrescriptionData;
  runOutDate: Date;
  currentSupply: number;
}

export interface ReminderSelection {
  reorder: ReorderItem[];
  runOutToday: RunOutItem[];
}

export interface ReminderMessage {
  to: string;
  subject: string;
  html: string;
}

export type ReminderSender = (message: ReminderMessage) => Promise<unknown>;

/**
 * Reads a snapshot's data and makes the document ID its `id`, replacing any
 * embedded `id` field, so identity never depends on what the writer stored.
 */
export function prescriptionFromSnapshot(snapshot: PrescriptionSnapshot): PrescriptionData {
  return { ...(snapshot.data() as PrescriptionData), id: snapshot.id };
}

/**
 * Picks the prescriptions that need a reorder reminder or a run-out-day
 * reminder today. Each prescription appears at most once in each list, keyed
 * by its Firestore document ID.
 */
export function selectReminders(
  snapshots: Iterable<PrescriptionSnapshot>,
  defaultThresholds: number[],
  now: Date = new Date()
): ReminderSelection {
  const today = normalizeDate(now);
  const todayStr = today.toISOString().split('T')[0];
  const reorder = new Map<string, ReorderItem>();
  const runOutToday = new Map<string, RunOutItem>();

  for (const snapshot of snapshots) {
    const prescriptionId = snapshot.id;
    const prescription = prescriptionFromSnapshot(snapshot);
    const supplyInfo = calculateSupplyInfo(prescription);

    const normalizedRunOutDate = normalizeDate(supplyInfo.runOutDate);
    const runOutDateStr = normalizedRunOutDate.toISOString().split('T')[0];

    // Run out today with no delivery logged today. Checked before supply,
    // because the user may have received a delivery but not logged it yet.
    if (runOutDateStr === todayStr) {
      const hasDeliveryToday = (prescription.supplyLog ?? []).some((log) => {
        const logDateStr = normalizeDate(log.date.toDate()).toISOString().split('T')[0];
        return logDateStr === todayStr;
      });
      if (!hasDeliveryToday && !runOutToday.has(prescriptionId)) {
        runOutToday.set(prescriptionId, {
          prescriptionId,
          prescription,
          runOutDate: supplyInfo.runOutDate,
          currentSupply: supplyInfo.currentSupply,
        });
      }
      continue; // Don't check thresholds if running out today
    }

    // Skip if already run out (in the past) or no supply
    if (normalizedRunOutDate < today || supplyInfo.currentSupply <= 0) {
      continue;
    }

    const thresholds = prescription.emailThresholds && prescription.emailThresholds.length > 0
      ? prescription.emailThresholds
      : defaultThresholds;

    for (const thresholdDays of thresholds) {
      const thresholdDate = addDays(supplyInfo.runOutDate, -thresholdDays);
      if (dateDiffInDays(thresholdDate, today) <= 0) {
        const existing = reorder.get(prescriptionId);
        if (!existing) {
          reorder.set(prescriptionId, {
            prescriptionId,
            prescription,
            runOutDate: supplyInfo.runOutDate,
            currentSupply: supplyInfo.currentSupply,
            thresholdDays,
          });
        } else if (thresholdDays < existing.thresholdDays) {
          // Keep the most urgent qualifying threshold.
          existing.thresholdDays = thresholdDays;
        }
      }
    }
  }

  return { reorder: [...reorder.values()], runOutToday: [...runOutToday.values()] };
}

/** Builds the reorder and run-out emails for one account, in send order. */
export function buildReminderEmails(
  selection: ReminderSelection,
  userName: string
): Array<{ kind: 'reorder' | 'runOut'; subject: string; html: string; count: number }> {
  const emails: Array<{ kind: 'reorder' | 'runOut'; subject: string; html: string; count: number }> = [];
  const { reorder, runOutToday } = selection;

  if (reorder.length === 1) {
    const item = reorder[0];
    emails.push({
      kind: 'reorder',
      subject: `Reorder Reminder: ${item.prescription.name}`,
      html: generateReorderEmailHTML(
        userName,
        item.prescription.name,
        item.runOutDate,
        item.currentSupply,
        item.thresholdDays
      ),
      count: 1,
    });
  } else if (reorder.length > 1) {
    emails.push({
      kind: 'reorder',
      subject: `Reorder Reminders: ${reorder.length} Prescription(s)`,
      html: generateCombinedReorderEmailHTML(userName, reorder),
      count: reorder.length,
    });
  }

  if (runOutToday.length > 0) {
    emails.push({
      kind: 'runOut',
      subject: runOutToday.length === 1
        ? `Run Out Day Reminder: ${runOutToday[0].prescription.name}`
        : `Run Out Day Reminders: ${runOutToday.length} Prescription(s)`,
      html: generateRunOutDayReminderHTML(userName, runOutToday),
      count: runOutToday.length,
    });
  }

  return emails;
}

/**
 * Selects, builds and sends one account's reminders through `send`.
 * A failed send is counted and does not stop the other email.
 */
export async function sendUserReminders(
  snapshots: Iterable<PrescriptionSnapshot>,
  defaultThresholds: number[],
  recipient: { email: string; name: string },
  send: ReminderSender,
  now: Date = new Date()
): Promise<{ emailsSent: number; errors: number }> {
  const selection = selectReminders(snapshots, defaultThresholds, now);
  let emailsSent = 0;
  let errors = 0;

  for (const email of buildReminderEmails(selection, recipient.name)) {
    try {
      await send({ to: recipient.email, subject: email.subject, html: email.html });
      emailsSent++;
      console.log(`Sent ${email.kind} reminder for ${email.count} prescription(s)`);
    } catch (error) {
      errors++;
      console.error(`Error sending ${email.kind} reminder:`, error instanceof Error ? error.message : error);
    }
  }

  return { emailsSent, errors };
}
