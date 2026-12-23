import { captureConsole } from './captureConsole.ts';
import { runReminderCheck } from '../src/reminderDiagnostics.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectReminders, sendUserReminders } from '../src/reminderSelection.ts';
import type { PrescriptionSnapshot, ReminderMessage } from '../src/reminderSelection.ts';

// Synthetic records only. The job runs at 09:00 UTC; its day is the UTC date.
const RUN = new Date('2025-06-15T09:00:00.000Z');
const DAY_MS = 86_400_000;
const daysFromToday = (n: number) => new Date(Date.UTC(2025, 5, 15) + n * DAY_MS);
const ts = (date: Date) => ({ toDate: () => date }) as unknown as FirebaseFirestore.Timestamp;

interface Fixture {
  name: string;
  startSupply: number;
  dailyDose: number;
  start?: number;
  deliveries?: Array<[number, number]>;
  emailThresholds?: number[];
  embeddedId?: string;
}

function snapshot(docId: string, f: Fixture): PrescriptionSnapshot {
  const data: Record<string, unknown> = {
    name: f.name,
    packSize: 28,
    dailyDose: f.dailyDose,
    startDate: ts(daysFromToday(f.start ?? 0)),
    startSupply: f.startSupply,
    supplyLog: (f.deliveries ?? []).map(([day, quantity]) => ({ date: ts(daysFromToday(day)), quantity })),
  };
  // Web and iOS records have no embedded id; only legacy or copied data might.
  if (f.embeddedId !== undefined) data.id = f.embeddedId;
  if (f.emailThresholds) data.emailThresholds = f.emailThresholds;
  return { id: docId, data: () => data };
}

function stubMailer() {
  const sent: ReminderMessage[] = [];
  return { sent, send: async (message: ReminderMessage) => { sent.push(message); } };
}

const recipient = { email: 'person@example.test', name: 'Test Person' };

test('two prescriptions without embedded IDs meeting a threshold appear together', async () => {
  // 11 in stock from today at 1/day: after today 10 left, last day in 10 days.
  const docs = [
    snapshot('doc-a', { name: 'Alpha', startSupply: 11, dailyDose: 1 }),
    snapshot('doc-b', { name: 'Bravo', startSupply: 11, dailyDose: 1 }),
  ];
  const selection = selectReminders(docs, [10], RUN);
  assert.deepEqual(selection.reorder.map((item) => item.prescriptionId), ['doc-a', 'doc-b']);
  assert.deepEqual(selection.reorder.map((item) => item.prescription.id), ['doc-a', 'doc-b']);

  const mailer = stubMailer();
  const result = await sendUserReminders(docs, [10], recipient, mailer.send, RUN);
  assert.deepEqual(result, { emailsSent: 1, errors: 0 });
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].subject, 'Reorder Reminders: 2 Prescription(s)');
  assert.match(mailer.sent[0].html, /Alpha/);
  assert.match(mailer.sent[0].html, /Bravo/);
});

test('a stale embedded id never merges two documents', () => {
  const docs = [
    snapshot('doc-a', { name: 'Alpha', startSupply: 11, dailyDose: 1, embeddedId: 'same' }),
    snapshot('doc-b', { name: 'Bravo', startSupply: 11, dailyDose: 1, embeddedId: 'same' }),
  ];
  const selection = selectReminders(docs, [10], RUN);
  assert.deepEqual(selection.reorder.map((item) => item.prescription.id), ['doc-a', 'doc-b']);
});

test('multiple qualifying thresholds for one record do not duplicate the item', async () => {
  const docs = [snapshot('doc-a', { name: 'Alpha', startSupply: 11, dailyDose: 1, emailThresholds: [10, 10, 30] })];
  const selection = selectReminders(docs, [5], RUN);
  assert.equal(selection.reorder.length, 1);
  assert.equal(selection.reorder[0].thresholdDays, 10);

  const mailer = stubMailer();
  await sendUserReminders(docs, [5], recipient, mailer.send, RUN);
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].subject, 'Reorder Reminder: Alpha');
});

test('same-day run-out reminders respect delivery logs', async () => {
  // 2/day, so today is the last covered day for each record. Charlie's
  // delivery today is too small to cover tomorrow, but it is logged today.
  const noDelivery = snapshot('doc-a', { name: 'Alpha', startSupply: 2, dailyDose: 2 });
  const loggedYesterday = snapshot('doc-b', { name: 'Bravo', startSupply: 1, dailyDose: 2, deliveries: [[-1, 1]] });
  const loggedToday = snapshot('doc-c', { name: 'Charlie', startSupply: 2, dailyDose: 2, deliveries: [[0, 1]] });

  const selection = selectReminders([noDelivery, loggedYesterday, loggedToday], [10], RUN);
  assert.deepEqual(selection.runOutToday.map((item) => item.prescriptionId), ['doc-a', 'doc-b']);
  assert.equal(selection.reorder.length, 0);

  const mailer = stubMailer();
  await sendUserReminders([noDelivery, loggedYesterday, loggedToday], [10], recipient, mailer.send, RUN);
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].subject, 'Run Out Day Reminders: 2 Prescription(s)');
  assert.doesNotMatch(mailer.sent[0].html, /Charlie/);
});

test('a failed send is counted and the other email still goes', async () => {
  const docs = [
    snapshot('doc-a', { name: 'Alpha', startSupply: 11, dailyDose: 1 }),
    snapshot('doc-b', { name: 'Bravo', startSupply: 2, dailyDose: 2 }),
  ];
  const sent: string[] = [];
  const output = await captureConsole(() => runReminderCheck(async () => {
    const result = await sendUserReminders(docs, [10], recipient, async (message) => {
      if (message.subject.startsWith('Reorder')) {
        throw Object.assign(new Error(JSON.stringify(message)), { code: 403 });
      }
      sent.push(message.subject);
    }, RUN);
    assert.deepEqual(result, { emailsSent: 1, errors: 1 });
    assert.deepEqual(sent, ['Run Out Day Reminder: Bravo']);
  }));
  assert.equal(output, '[Reminder send] failed (code: 403)');
});

test('a successful reminder sends without logging the recipient or record', async () => {
  const mailer = stubMailer();
  const docs = [snapshot('private-doc', { name: 'Private medicine', startSupply: 11, dailyDose: 1 })];
  const output = await captureConsole(() => runReminderCheck(async () => {
    await sendUserReminders(docs, [10], recipient, mailer.send, RUN);
  }));
  assert.equal(mailer.sent.length, 1);
  assert.equal(output, '');
});

test('the scheduler receives a fresh error with no private message, cause or stack', async () => {
  const original = Object.assign(new Error('users/private-id/prescriptions/private-doc'), {
    code: 7, url: 'https://example.test/image?token=secret',
  });
  await assert.rejects(runReminderCheck(async () => { throw original; }), (error: Error) => {
    assert.equal(error.message, 'Reorder check failed (code: 7)');
    assert.doesNotMatch(error.stack ?? '', /private-id|private-doc|secret/);
    assert.equal('cause' in error, false);
    assert.deepEqual(Object.keys(error), []);
    return true;
  });
});

test('a delivery logged for a later date does not silence today\'s reminder', () => {
  const docs = [snapshot('doc-a', { name: 'Alpha', startSupply: 2, dailyDose: 2, deliveries: [[1, 28]] })];
  const selection = selectReminders(docs, [10], RUN);
  assert.deepEqual(selection.runOutToday.map((item) => item.prescriptionId), ['doc-a']);
});

test('a record that starts later is not treated as already consuming', () => {
  // Starts in 5 days with 15 in stock: covered through day 19, so the
  // 19-day threshold is today. The old maths counted the 5 days as elapsed.
  const docs = [snapshot('doc-a', { name: 'Alpha', startSupply: 15, dailyDose: 1, start: 5, emailThresholds: [19] })];
  const selection = selectReminders(docs, [10], RUN);
  assert.deepEqual(selection.reorder.map((item) => item.thresholdDays), [19]);
});

test('an empty gap does not bring the reminder forward', () => {
  // 5 tablets from 20 days ago ran out 15 days ago; 28 arrived 2 days ago.
  // Covered through day 25, so the 25-day threshold is today.
  const docs = [snapshot('doc-a', {
    name: 'Alpha', startSupply: 5, dailyDose: 1, start: -20, deliveries: [[-2, 28]], emailThresholds: [25],
  })];
  const selection = selectReminders(docs, [10], RUN);
  assert.deepEqual(selection.reorder.map((item) => item.thresholdDays), [25]);
  assert.equal(selection.reorder[0].runOutDate.toISOString().slice(0, 10), '2025-07-10');
});
