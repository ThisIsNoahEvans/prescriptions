import { calculateSupplyInfo } from './utils/supplyCalculator';
import type { PrescriptionData } from './utils/supplyCalculator';
import { accountDay, storedDay } from './utils/dateUtils';
import type { CivilDay } from './utils/civilDay';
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
  lastDay: CivilDay; // runOutDate as a calendar date, recorded once sent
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
 * The last reorder reminder sent for a prescription. The job stores it on the
 * prescription document as `reorderReminder`, so it is deleted with it.
 */
export interface SentReorderReminder {
  lastDay: CivilDay; // The run-out date the reminder was about (days since 1970-01-01)
  thresholdDays: number; // The threshold it was sent for
}

/** Stores the reminder just sent, so later runs do not repeat it. */
export type ReminderRecorder = (prescriptionId: string, sent: SentReorderReminder) => Promise<unknown>;

/**
 * True if a reminder at least as urgent as `thresholdDays` was already sent
 * for this run-out date. A delivery that moves the run-out date starts afresh.
 */
function alreadyReminded(stored: unknown, lastDay: CivilDay, thresholdDays: number): boolean {
  const sent = stored as Partial<SentReorderReminder> | null | undefined;
  return sent?.lastDay === lastDay
    && typeof sent.thresholdDays === 'number'
    && sent.thresholdDays <= thresholdDays;
}

/**
 * Reads a snapshot's data and makes the document ID its `id`, replacing any
 * embedded `id` field, so identity never depends on what the writer stored.
 */
export function prescriptionFromSnapshot(snapshot: PrescriptionSnapshot): PrescriptionData {
  return { ...(snapshot.data() as PrescriptionData), id: snapshot.id };
}

/**
 * Picks the prescriptions that need a reorder reminder or a run-out-day
 * reminder on the account day for `now` (see ACCOUNT_TIME_ZONE). Each
 * prescription appears at most once in each list, keyed by its Firestore
 * document ID.
 *
 * A reorder threshold is due from the day it falls on until the day before
 * the run-out date, so a failed or skipped run, or a prescription added
 * inside its window, is caught up on the next run (#64). Only the most
 * urgent due threshold is used, and only if it was not already sent.
 */
export function selectReminders(
  snapshots: Iterable<PrescriptionSnapshot>,
  defaultThresholds: number[],
  now: Date = new Date()
): ReminderSelection {
  const today = accountDay(now);
  const reorder = new Map<string, ReorderItem>();
  const runOutToday = new Map<string, RunOutItem>();

  for (const snapshot of snapshots) {
    const prescriptionId = snapshot.id;
    const prescription = prescriptionFromSnapshot(snapshot);
    const supplyInfo = calculateSupplyInfo(prescription, now);

    // No full dose in stock: nothing to warn about ahead of time.
    if (!supplyInfo.hasCoverage) continue;

    // Today is the last covered day and no delivery is logged today. A
    // delivery logged today has usually moved the last day already; the log
    // check also covers one too small to cover another full dose.
    if (supplyInfo.lastDay === today) {
      const hasDeliveryToday = (prescription.supplyLog ?? []).some((log) => storedDay(log.date) === today);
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

    // Already run out
    if (supplyInfo.lastDay < today) continue;

    const thresholds = prescription.emailThresholds && prescription.emailThresholds.length > 0
      ? prescription.emailThresholds
      : defaultThresholds;

    const due = thresholds.map(Number).filter((days) => supplyInfo.lastDay - days <= today);
    if (due.length === 0) continue;
    const thresholdDays = Math.min(...due);
    if (alreadyReminded(prescription.reorderReminder, supplyInfo.lastDay, thresholdDays)) continue;

    reorder.set(prescriptionId, {
      prescriptionId,
      prescription,
      runOutDate: supplyInfo.runOutDate,
      currentSupply: supplyInfo.currentSupply,
      thresholdDays,
      lastDay: supplyInfo.lastDay,
    });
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
 *
 * Reorder reminders are passed to `record` only after their email is sent,
 * so a failed send is retried on the next run. If recording fails, the
 * reminder may repeat: a second email is better than a missed one.
 */
export async function sendUserReminders(
  snapshots: Iterable<PrescriptionSnapshot>,
  defaultThresholds: number[],
  recipient: { email: string; name: string },
  send: ReminderSender,
  record: ReminderRecorder,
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
      continue;
    }

    if (email.kind !== 'reorder') continue;
    const results = await Promise.allSettled(
      selection.reorder.map(async ({ prescriptionId, lastDay, thresholdDays }) =>
        record(prescriptionId, { lastDay, thresholdDays })
      )
    );
    for (const result of results) {
      if (result.status === 'fulfilled') continue;
      errors++;
      // Firestore messages can contain the document path, so log the code only.
      console.error('Error recording a sent reorder reminder:', result.reason?.code ?? 'unknown');
    }
  }

  return { emailsSent, errors };
}
