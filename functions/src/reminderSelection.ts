import { isPaused } from './utils/supplyMath';
import { reminderDay } from './utils/workingDays';
import { logSafeError } from './utils/safeLog';
import { calculateSupplyInfo } from './utils/supplyCalculator';
import type { PrescriptionData } from './utils/supplyCalculator';
import { accountDay, storedDay } from './utils/dateUtils';
import type { CivilDay } from './utils/civilDay';
import { currentDeliveries } from './utils/deliveryCorrections';
import { openOrder } from './utils/purchaseOrder';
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
  daysAgo: number; // 0 on the run-out day itself, more when that day's run was missed
  lastDay: CivilDay; // runOutDate as a calendar date, recorded once sent
}

export interface ReminderSelection {
  expiry: Array<{ prescriptionId: string; lastDay: CivilDay; name: string; date: Date }>;
  reorder: ReorderItem[];
  runOut: RunOutItem[];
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

/** The last run-out reminder sent, stored on the prescription as `runOutReminder`. */
export interface SentRunOutReminder {
  lastDay: CivilDay; // The run-out date the reminder was about (days since 1970-01-01)
}

/** The prescription field to update for a reminder just sent. */
export type SentReminder =
  | { reorderReminder: SentReorderReminder }
  | { expiryReminder: { lastDay: CivilDay } }
  | { runOutReminder: SentRunOutReminder };

/** Stores the reminder just sent, so later runs do not repeat it. */
export type ReminderRecorder = (prescriptionId: string, sent: SentReminder) => Promise<unknown>;

/**
 * How many days after the run-out date a missed run-out reminder is still
 * sent (#81). Older run-outs are most likely prescriptions no longer in use.
 */
export const RUN_OUT_CATCH_UP_DAYS = 7;

/**
 * True if a reminder at least as urgent as `thresholdDays` was already sent
 * for this run-out date. A delivery that moves the run-out date starts afresh.
 */
function alreadyReminded(stored: unknown, lastDay: CivilDay, thresholdDays: number, holidays?: ReadonlySet<CivilDay>): boolean {
  const sent = stored as Partial<SentReorderReminder> | null | undefined;
  return sent?.lastDay === lastDay
    && typeof sent.thresholdDays === 'number'
    && reminderDay(lastDay, sent.thresholdDays, holidays) >= reminderDay(lastDay, thresholdDays, holidays);
}

/** True if a reminder for this date was already sent. */
function alreadySentForDay(stored: unknown, lastDay: CivilDay): boolean {
  return (stored as Partial<SentRunOutReminder> | null | undefined)?.lastDay === lastDay;
}

/**
 * Reads a snapshot's data and makes the document ID its `id`, replacing any
 * embedded `id` field, so identity never depends on what the writer stored.
 */
export function prescriptionFromSnapshot(snapshot: PrescriptionSnapshot): PrescriptionData {
  return { ...(snapshot.data() as PrescriptionData), id: snapshot.id };
}

/**
 * Picks the prescriptions that need a reorder reminder or a run-out
 * reminder on the account day for `now` (see ACCOUNT_TIME_ZONE). Each
 * prescription appears at most once in each list, keyed by its Firestore
 * document ID.
 *
 * A reorder threshold is due from the day it falls on until the day before
 * the run-out date, so a failed or skipped run, or a prescription added
 * inside its window, is caught up on the next run (#64). Only the most
 * urgent due threshold is used, and only if it was not already sent.
 *
 * No reorder reminder is due while an order is expected (#37). It is not
 * recorded as sent, so it goes out if the order becomes late. The run-out
 * reminder is still sent: the stock is gone whether or not more is coming.
 *
 * A run-out reminder is due from the run-out date for RUN_OUT_CATCH_UP_DAYS
 * more days, once, unless a delivery has arrived since (#81).
 */
export function selectReminders(
  snapshots: Iterable<PrescriptionSnapshot>,
  defaultThresholds: number[],
  now: Date = new Date(),
  holidays?: ReadonlySet<CivilDay>
): ReminderSelection {
  const today = accountDay(now);
  const expiry = new Map<string, ReminderSelection['expiry'][number]>();
  const reorder = new Map<string, ReorderItem>();
  const runOut = new Map<string, RunOutItem>();

  for (const snapshot of snapshots) {
    const prescriptionId = snapshot.id;
    const prescription = prescriptionFromSnapshot(snapshot);
    if (isPaused(prescription)) continue;
    // Expiry is independent of stock, dosing and pending orders.
    if (prescription.expiryDate) {
      const lastDay = storedDay(prescription.expiryDate);
      if (lastDay >= today && lastDay <= today + 7 && !alreadySentForDay(prescription.expiryReminder, lastDay)) {
        expiry.set(prescriptionId, { prescriptionId, lastDay, name: prescription.name, date: prescription.expiryDate.toDate() });
      }
    }
    if (prescription.asNeeded) continue;
    const supplyInfo = calculateSupplyInfo(prescription, now);

    // No full dose in stock: nothing to warn about ahead of time.
    if (!supplyInfo.hasCoverage) continue;

    // Today is the last covered day, or it has passed. A delivery since then
    // has usually moved the last day already; the log check also covers one
    // too small to cover another full dose.
    const { lastDay } = supplyInfo;
    if (lastDay <= today) {
      const daysAgo = today - lastDay;
      const deliveredSince = currentDeliveries(prescription.supplyLog, prescription.supplyCorrections)
        .some((delivery) => {
          const day = storedDay(delivery.date);
          return day >= lastDay && day <= today;
        });
      if (
        daysAgo <= RUN_OUT_CATCH_UP_DAYS
        && !deliveredSince
        && !alreadySentForDay(prescription.runOutReminder, lastDay)
      ) {
        runOut.set(prescriptionId, {
          prescriptionId,
          prescription,
          runOutDate: supplyInfo.runOutDate,
          currentSupply: supplyInfo.currentSupply,
          daysAgo,
          lastDay,
        });
      }
      continue; // Thresholds only apply before the run-out date
    }

    const order = openOrder(prescription, today);
    if (order && !order.late) continue;

    const thresholds = prescription.emailThresholds && prescription.emailThresholds.length > 0
      ? prescription.emailThresholds
      : defaultThresholds;

    const due = thresholds.map(Number).filter((days) => reminderDay(lastDay, days, holidays) <= today);
    if (due.length === 0) continue;
    // A 12-calendar-day reminder can follow the 10-working-day reminder.
    const thresholdDays = due.reduce((latest, days) =>
      reminderDay(lastDay, days, holidays) > reminderDay(lastDay, latest, holidays) ? days : latest);
    if (alreadyReminded(prescription.reorderReminder, lastDay, thresholdDays, holidays)) continue;

    reorder.set(prescriptionId, {
      prescriptionId,
      prescription,
      runOutDate: supplyInfo.runOutDate,
      currentSupply: supplyInfo.currentSupply,
      thresholdDays,
      lastDay: supplyInfo.lastDay,
    });
  }

  return { expiry: [...expiry.values()], reorder: [...reorder.values()], runOut: [...runOut.values()] };
}

/** Builds the reorder and run-out emails for one account, in send order. */
export function buildReminderEmails(
  selection: ReminderSelection,
  userName: string
): Array<{ kind: keyof ReminderSelection; subject: string; html: string; count: number }> {
  const emails: Array<{ kind: keyof ReminderSelection; subject: string; html: string; count: number }> = [];
  const { reorder, runOut } = selection;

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

  if (runOut.length > 0) {
    // "Run Out Day" only fits when every item runs out today.
    const label = runOut.every((item) => item.daysAgo === 0) ? 'Run Out Day' : 'Run Out';
    emails.push({
      kind: 'runOut',
      subject: runOut.length === 1
        ? `${label} Reminder: ${runOut[0].prescription.name}`
        : `${label} Reminders: ${runOut.length} Prescription(s)`,
      html: generateRunOutDayReminderHTML(userName, runOut),
      count: runOut.length,
    });
  }

  if (selection.expiry.length) {
    const rows = selection.expiry.map(({ name, date }) => {
      const safeName = name.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const expiry = date.toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' });
      return `<li>${safeName} expires on ${expiry}</li>`;
    });
    emails.push({
      kind: 'expiry',
      subject: 'Prescription expiry reminder',
      html: `<p>These prescriptions expire within the next week or today.</p><ul>${rows.join('')}</ul>`,
      count: rows.length,
    });
  }

  return emails;
}

/**
 * Selects, builds and sends one account's reminders through `send`.
 * A failed send is counted and does not stop the other email.
 *
 * Reminders are passed to `record` only after their email is sent,
 * so a failed send is retried on the next run. If recording fails, the
 * reminder may repeat: a second email is better than a missed one.
 */
export async function sendUserReminders(
  snapshots: Iterable<PrescriptionSnapshot>,
  defaultThresholds: number[],
  recipient: { email: string; name: string },
  send: ReminderSender,
  record: ReminderRecorder,
  now: Date = new Date(),
  holidays?: ReadonlySet<CivilDay>
): Promise<{ emailsSent: number; errors: number }> {
  const selection = selectReminders(snapshots, defaultThresholds, now, holidays);
  let emailsSent = 0;
  let errors = 0;

  for (const email of buildReminderEmails(selection, recipient.name)) {
    try {
      await send({ to: recipient.email, subject: email.subject, html: email.html });
      emailsSent++;
    } catch (error) {
      errors++;
      logSafeError('Reminder send', error);
      continue;
    }

    const results = await Promise.allSettled(
      email.kind === 'reorder'
        ? selection.reorder.map(async ({ prescriptionId, lastDay, thresholdDays }) =>
            record(prescriptionId, { reorderReminder: { lastDay, thresholdDays } }))
        : email.kind === 'expiry'
        ? selection.expiry.map(async ({ prescriptionId, lastDay }) =>
            record(prescriptionId, { expiryReminder: { lastDay } }))
        : selection.runOut.map(async ({ prescriptionId, lastDay }) =>
            record(prescriptionId, { runOutReminder: { lastDay } }))
    );
    for (const result of results) {
      if (result.status === 'fulfilled') continue;
      errors++;
      logSafeError('Reminder record', result.reason);
    }
  }

  return { emailsSent, errors };
}
