import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectReminders, sendUserReminders } from '../src/reminderSelection.ts';
import type { PrescriptionSnapshot, ReminderMessage } from '../src/reminderSelection.ts';

// Synthetic records only. Dates are relative to the real "today" until the
// calculator accepts an explicit day; the job's day is UTC.
process.env.TZ = 'UTC';

const DAY_MS = 86_400_000;
const todayUtc = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
};
const daysFromToday = (n: number) => new Date(todayUtc().getTime() + n * DAY_MS);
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
  const selection = selectReminders(docs, [10]);
  assert.deepEqual(selection.reorder.map((item) => item.prescriptionId), ['doc-a', 'doc-b']);
  assert.deepEqual(selection.reorder.map((item) => item.prescription.id), ['doc-a', 'doc-b']);

  const mailer = stubMailer();
  const result = await sendUserReminders(docs, [10], recipient, mailer.send);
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
  const selection = selectReminders(docs, [10]);
  assert.deepEqual(selection.reorder.map((item) => item.prescription.id), ['doc-a', 'doc-b']);
});

test('multiple qualifying thresholds for one record do not duplicate the item', async () => {
  const docs = [snapshot('doc-a', { name: 'Alpha', startSupply: 11, dailyDose: 1, emailThresholds: [10, 10, 30] })];
  const selection = selectReminders(docs, [5]);
  assert.equal(selection.reorder.length, 1);
  assert.equal(selection.reorder[0].thresholdDays, 10);

  const mailer = stubMailer();
  await sendUserReminders(docs, [5], recipient, mailer.send);
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].subject, 'Reorder Reminder: Alpha');
});

test('same-day run-out reminders respect delivery logs', async () => {
  // 2/day. Today is the last covered day unless a delivery was logged today.
  const noDelivery = snapshot('doc-a', { name: 'Alpha', startSupply: 2, dailyDose: 2 });
  const loggedYesterday = snapshot('doc-b', { name: 'Bravo', startSupply: 1, dailyDose: 2, deliveries: [[-1, 1]] });
  const loggedToday = snapshot('doc-c', { name: 'Charlie', startSupply: 2, dailyDose: 2, deliveries: [[0, 1]] });

  const selection = selectReminders([noDelivery, loggedYesterday, loggedToday], [10]);
  assert.deepEqual(selection.runOutToday.map((item) => item.prescriptionId), ['doc-a', 'doc-b']);
  assert.equal(selection.reorder.length, 0);

  const mailer = stubMailer();
  await sendUserReminders([noDelivery, loggedYesterday, loggedToday], [10], recipient, mailer.send);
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
  const originalError = console.error;
  console.error = () => {};
  try {
    const result = await sendUserReminders(docs, [10], recipient, async (message) => {
      if (message.subject.startsWith('Reorder')) throw new Error('mailer down');
      sent.push(message.subject);
    });
    assert.deepEqual(result, { emailsSent: 1, errors: 1 });
    assert.deepEqual(sent, ['Run Out Day Reminder: Bravo']);
  } finally {
    console.error = originalError;
  }
});
