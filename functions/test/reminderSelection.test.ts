import { captureConsole } from './captureConsole.ts';
import { runReminderCheck } from '../src/reminderDiagnostics.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectReminders, sendUserReminders } from '../src/reminderSelection.ts';
import type { PrescriptionSnapshot, ReminderMessage, ReminderRecorder } from '../src/reminderSelection.ts';

// Synthetic records only. The job runs at 09:00 UTC; its day is the UTC date.
const RUN = new Date('2025-06-15T09:00:00.000Z');
const DAY_MS = 86_400_000;
const daysFromToday = (n: number) => new Date(Date.UTC(2025, 5, 15) + n * DAY_MS);
const ts = (date: Date) => ({ toDate: () => date }) as unknown as FirebaseFirestore.Timestamp;

interface Fixture {
  name: string;
  startSupply: number;
  dailyDose: number;
  asNeeded?: boolean;
  pauseLog?: number[];
  start?: number;
  deliveries?: Array<[number, number]>;
  corrections?: Array<[number, number, number]>; // index in deliveries, day, quantity
  doseChanges?: Array<[number, number]>;
  emailThresholds?: number[];
  embeddedId?: string;
  order?: [number, number]; // day placed, deliveries logged by then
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
  if (f.corrections) {
    data.supplyCorrections = f.corrections.map(([index, day, quantity], n) => ({
      correctionId: `correction-${n}`, deliveryId: `legacy-${index}`,
      date: ts(daysFromToday(day)), quantity, correctedAt: ts(RUN),
    }));
  }
  // Web and iOS records have no embedded id; only legacy or copied data might.
  if (f.embeddedId !== undefined) data.id = f.embeddedId;
  if (f.pauseLog) data.pauseLog = f.pauseLog.map(day => ts(daysFromToday(day)));
  if (f.asNeeded) data.asNeeded = true;
  if (f.emailThresholds) data.emailThresholds = f.emailThresholds;
  if (f.doseChanges) {
    data.doseChanges = f.doseChanges.map(([day, dailyDose]) => ({
      effectiveDate: ts(daysFromToday(day)),
      dailyDose,
    }));
  }
  if (f.order) data.order = { date: ts(daysFromToday(f.order[0])), logCount: f.order[1] };
  return { id: docId, data: () => data };
}

function stubMailer() {
  const sent: ReminderMessage[] = [];
  return { sent, send: async (message: ReminderMessage) => { sent.push(message); } };
}

const noRecord = async () => {};
const recipient = { email: 'person@example.test', name: 'Test Person' };

test('reorder, run-out and expiry emails wait for Auth to confirm the address', async () => {
  const { processReminderAccount } = await import('../src/reminderAccount.ts');
  const mailer = stubMailer();
  let loads = 0;
  const account = { email: recipient.email, disabled: false, emailVerified: false };
  const deliver = async (to: typeof recipient) => {
    loads++;
    // A synthetic Monday holiday brings the 10-working-day warning forward.
    const holidays = new Set([daysFromToday(1).getTime() / DAY_MS]);
    const due = snapshot('due', { name: 'Example', startSupply: 15, dailyDose: 1 });
    assert.equal(selectReminders([due], [10], RUN).reorder.length, 0);
    const empty = snapshot('empty', { name: 'Last dose', startSupply: 1, dailyDose: 1 });
    const expiring = { id: 'expiry', data: () => ({ asNeeded: true, name: 'Expiring', expiryDate: ts(daysFromToday(2)) }) };
    return sendUserReminders([due, empty, expiring], [10], to, mailer.send, noRecord, RUN, holidays);
  };

  for (const record of [
    account,
    { ...account, emailVerified: true, disabled: true },
    { ...account, emailVerified: true, email: ' ' },
    { ...account, emailVerified: true, email: undefined },
  ]) {
    assert.deepEqual(await processReminderAccount(async () => record, deliver),
      { emailsSent: 0, errors: 0, skipped: 1 });
  }
  await captureConsole(async () => {
    assert.deepEqual(await processReminderAccount(async () => { throw new Error('lookup failed'); }, deliver),
      { emailsSent: 0, errors: 1, skipped: 1 });
  });
  assert.equal(loads, 0);
  assert.equal(mailer.sent.length, 0);

  account.emailVerified = true;
  assert.deepEqual(await processReminderAccount(async () => account, deliver),
    { emailsSent: 3, errors: 0, skipped: 0 });
  assert.equal(loads, 1);
  assert.equal(mailer.sent.length, 3);
  for (const message of mailer.sent) assert.equal(message.to, account.email);
  assert.ok(mailer.sent.some(message => message.subject === 'Prescription expiry reminder'));
});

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
  const result = await sendUserReminders(docs, [10], recipient, mailer.send, noRecord, RUN);
  assert.deepEqual(result, { emailsSent: 1, errors: 0 });
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].subject, 'Reorder Reminders: 2 Prescription(s)');
  assert.match(mailer.sent[0].html, /Alpha/);
  assert.match(mailer.sent[0].html, /Bravo/);
  assert.match(mailer.sent[0].html, /10 working days/);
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
  await sendUserReminders(docs, [5], recipient, mailer.send, noRecord, RUN);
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
  assert.deepEqual(selection.runOut.map((item) => item.prescriptionId), ['doc-a', 'doc-b']);
  assert.equal(selection.reorder.length, 0);

  const mailer = stubMailer();
  await sendUserReminders([noDelivery, loggedYesterday, loggedToday], [10], recipient, mailer.send, noRecord, RUN);
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].subject, 'Run Out Day Reminders: 2 Prescription(s)');
  assert.doesNotMatch(mailer.sent[0].html, /Charlie/);
});

test('reminders follow corrected and removed deliveries', () => {
  // Each record has 11 in stock from today, so its reorder reminder is due
  // today unless a delivery moves the run-out date.
  const base = { startSupply: 11, dailyDose: 1 };
  const selection = selectReminders([
    snapshot('counted', { ...base, name: 'Alpha', deliveries: [[0, 28]] }),
    snapshot('removed', { ...base, name: 'Bravo', deliveries: [[0, 28]], corrections: [[0, 0, 0]] }),
    snapshot('postponed', { ...base, name: 'Bravo', deliveries: [[0, 28]], corrections: [[0, 3, 28]] }),
  ], [10], RUN);
  assert.deepEqual(selection.reorder.map((item) => item.prescriptionId), ['removed', 'postponed']);

  // A removed delivery today does not hold back the run-out reminder.
  const runOut = selectReminders([
    snapshot('small', { name: 'Alpha', startSupply: 2, dailyDose: 2, deliveries: [[0, 1]] }),
    snapshot('undone', { name: 'Bravo', startSupply: 2, dailyDose: 2, deliveries: [[0, 1]], corrections: [[0, 0, 0]] }),
  ], [10], RUN);
  assert.deepEqual(runOut.runOut.map((item) => item.prescriptionId), ['undone']);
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
    }, noRecord, RUN);
    assert.deepEqual(result, { emailsSent: 1, errors: 1 });
    assert.deepEqual(sent, ['Run Out Day Reminder: Bravo']);
  }));
  assert.equal(output, '[Reminder send] failed (code: 403)');
});

test('a successful reminder sends without logging the recipient or record', async () => {
  const mailer = stubMailer();
  const docs = [snapshot('private-doc', { name: 'Private medicine', startSupply: 11, dailyDose: 1 })];
  const output = await captureConsole(() => runReminderCheck(async () => {
    await sendUserReminders(docs, [10], recipient, mailer.send, noRecord, RUN);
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
  assert.deepEqual(selection.runOut.map((item) => item.prescriptionId), ['doc-a']);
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

// Catch-up (#64). An account whose records keep what the job writes to them.
function account(fixtures: Record<string, Fixture>) {
  const docs = Object.entries(fixtures).map(([id, f]) => snapshot(id, f));
  const stored = (id: string) => docs.find((doc) => doc.id === id)!.data() as Record<string, unknown>;
  const record: ReminderRecorder = async (id, sent) => { Object.assign(stored(id), sent); };
  const run = async (day: number, overrides: { send?: () => Promise<void>; record?: ReminderRecorder } = {}) => {
    const mailer = stubMailer();
    const result = await sendUserReminders(
      docs, [10], recipient, overrides.send ?? mailer.send, overrides.record ?? record,
      new Date(RUN.getTime() + day * DAY_MS)
    );
    return { ...result, subjects: mailer.sent.map((message) => message.subject) };
  };
  return { docs, stored, run };
}

/** Runs `work` and returns its result with everything it logged. */
async function logged<T>(work: () => Promise<T>): Promise<{ value: T; output: string }> {
  let value!: T;
  const output = await captureConsole(async () => { value = await work(); });
  return { value, output };
}

test('a missed threshold is caught up once', async () => {
  // Last day is in 9 days, so the working-day threshold has passed.
  const { run, stored } = account({ 'doc-a': { name: 'Alpha', startSupply: 10, dailyDose: 1 } });
  assert.deepEqual((await run(0)).subjects, ['Reorder Reminder: Alpha']);
  assert.deepEqual(stored('doc-a').reorderReminder, { lastDay: daysFromToday(9).getTime() / DAY_MS, thresholdDays: 10 });
  assert.deepEqual((await run(0)).subjects, []); // the same day run again
  for (let day = 1; day < 9; day++) assert.deepEqual((await run(day)).subjects, [], `day ${day}`);
  assert.deepEqual((await run(9)).subjects, ['Run Out Day Reminder: Alpha']);
  assert.deepEqual((await run(10)).subjects, []);
});

test('daily runs send each threshold once, on its day', async () => {
  const { run } = account({ 'doc-a': { name: 'Alpha', startSupply: 15, dailyDose: 1, emailThresholds: [10, 5] } });
  const days: number[] = [];
  for (let day = 0; day < 14; day++) if ((await run(day)).subjects.length > 0) days.push(day);
  assert.deepEqual(days, [1, 9]);
});

test('several missed thresholds give one reminder, for the most urgent', async () => {
  const { run, stored } = account({
    'doc-a': { name: 'Alpha', startSupply: 5, dailyDose: 1, emailThresholds: [30, 10, 5, 2] },
  });
  assert.deepEqual((await run(0)).subjects, ['Reorder Reminder: Alpha']);
  assert.equal((stored('doc-a').reorderReminder as { thresholdDays: number }).thresholdDays, 5);
  assert.deepEqual((await run(1)).subjects, []);
  assert.deepEqual((await run(2)).subjects, ['Reorder Reminder: Alpha']); // the 2-day threshold
  assert.deepEqual((await run(3)).subjects, []);
});

test('changing thresholds repeats nothing unless a more urgent one is due', async () => {
  const { run, stored } = account({ 'doc-a': { name: 'Alpha', startSupply: 9, dailyDose: 1 } });
  assert.equal((await run(0)).emailsSent, 1);
  stored('doc-a').emailThresholds = [20];
  assert.equal((await run(1)).emailsSent, 0);
  stored('doc-a').emailThresholds = [20, 7];
  assert.equal((await run(2)).emailsSent, 1);
});

test('a delivery that moves the run-out date starts the reminders again', async () => {
  const { run, stored } = account({ 'doc-a': { name: 'Alpha', startSupply: 9, dailyDose: 1 } });
  assert.equal((await run(0)).emailsSent, 1);
  stored('doc-a').supplyLog = [{ date: ts(daysFromToday(1)), quantity: 28 }];
  // Last day is now day 36, so the 10-day threshold is day 22.
  assert.equal((await run(1)).emailsSent, 0);
  assert.equal((await run(21)).emailsSent, 0);
  assert.equal((await run(27)).emailsSent, 1); // day 22 was missed
  assert.equal((await run(28)).emailsSent, 0);
});

test('a failed send is not recorded and is retried on the next run', async () => {
  const { run, stored } = account({ 'doc-a': { name: 'Alpha', startSupply: 11, dailyDose: 1 } });
  const { value } = await logged(() => run(0, { send: async () => { throw new Error('mailer down'); } }));
  assert.deepEqual([value.emailsSent, value.errors], [0, 1]);
  assert.equal(stored('doc-a').reorderReminder, undefined);
  assert.equal((await run(1)).emailsSent, 1);
  assert.equal((await run(2)).emailsSent, 0);
});

test('one failed record is counted, logged without its path, and leaves the others recorded', async () => {
  const { run, stored } = account({
    'doc-a': { name: 'Alpha', startSupply: 11, dailyDose: 1 },
    'doc-b': { name: 'Bravo', startSupply: 11, dailyDose: 1 },
  });
  const { value, output } = await logged(() => run(0, {
    record: async (id, sent) => {
      if (id === 'doc-a') throw Object.assign(new Error('No document: users/u1/prescriptions/doc-a'), { code: 5 });
      Object.assign(stored(id), sent);
    },
  }));
  assert.deepEqual([value.emailsSent, value.errors], [1, 1]);
  // The whole output: no names, document IDs or paths.
  assert.equal(output, '[Reminder record] failed (code: 5)');
  assert.deepEqual((await run(1)).subjects, ['Reorder Reminder: Alpha']);
});

test('a malformed stored reminder does not silence the real one', () => {
  for (const reorderReminder of [null, 'sent', {}, { lastDay: daysFromToday(9).getTime() / DAY_MS }]) {
    const doc = snapshot('doc-a', { name: 'Alpha', startSupply: 10, dailyDose: 1 });
    (doc.data() as Record<string, unknown>).reorderReminder = reorderReminder;
    assert.equal(selectReminders([doc], [10], RUN).reorder.length, 1);
  }
});

// Missed run-out day (#81). `startSupply: 3` runs out on day 2.
test('a run-out day with no run is caught up once, worded for a past date', async () => {
  const doc = snapshot('doc-a', { name: 'Alpha', startSupply: 3, dailyDose: 1, start: -3 }); // ran out yesterday
  const mailer = stubMailer();
  await sendUserReminders([doc], [10], recipient, mailer.send, noRecord, RUN);
  assert.deepEqual(mailer.sent.map((message) => message.subject), ['Run Out Reminder: Alpha']);
  assert.match(mailer.sent[0].html, /<strong>Alpha<\/strong> has run out\./);
  assert.match(mailer.sent[0].html, /June 14, 2025 \(Yesterday\)/);
  assert.doesNotMatch(mailer.sent[0].html, /today/i);

  const { run, stored } = account({ 'doc-a': { name: 'Alpha', startSupply: 3, dailyDose: 1 } });
  assert.deepEqual((await run(3)).subjects, ['Run Out Reminder: Alpha']);
  assert.deepEqual(stored('doc-a').runOutReminder, { lastDay: daysFromToday(2).getTime() / DAY_MS });
  for (let day = 3; day < 12; day++) assert.deepEqual((await run(day)).subjects, [], `day ${day}`);
});

test('a run-out reminder sent on the day is not repeated that day or later', async () => {
  const { run } = account({ 'doc-a': { name: 'Alpha', startSupply: 3, dailyDose: 1 } });
  assert.deepEqual((await run(2)).subjects, ['Run Out Day Reminder: Alpha']);
  for (let day = 2; day < 12; day++) assert.deepEqual((await run(day)).subjects, [], `day ${day}`);
});

test('a failed run-out send is not recorded and is retried on the next run', async () => {
  const { run, stored } = account({ 'doc-a': { name: 'Alpha', startSupply: 3, dailyDose: 1 } });
  const { value } = await logged(() => run(2, { send: async () => { throw new Error('mailer down'); } }));
  assert.deepEqual([value.emailsSent, value.errors], [0, 1]);
  assert.equal(stored('doc-a').runOutReminder, undefined);
  assert.deepEqual((await run(3)).subjects, ['Run Out Reminder: Alpha']);
  assert.deepEqual((await run(4)).subjects, []);
});

test('a failed run-out record is counted and logged without its path', async () => {
  const { run } = account({ 'doc-a': { name: 'Alpha', startSupply: 3, dailyDose: 1 } });
  const { value, output } = await logged(() => run(3, {
    record: async () => { throw Object.assign(new Error('No document: users/u1/prescriptions/doc-a'), { code: 5 }); },
  }));
  assert.deepEqual([value.emailsSent, value.errors], [1, 1]);
  assert.equal(output, '[Reminder record] failed (code: 5)');
});

test('a delivery since the run-out day suppresses the catch-up', () => {
  // Ran out on day -2. A full pack moves the date; one tablet at 2/day does not cover a dose.
  const since = (deliveries: Array<[number, number]>) =>
    selectReminders([snapshot('doc-a', { name: 'Alpha', startSupply: 4, dailyDose: 2, start: -3, deliveries })], [10], RUN);
  assert.equal(since([]).runOut.length, 1);
  assert.equal(since([[-1, 56]]).runOut.length, 0);
  assert.equal(since([[-1, 1]]).runOut.length, 0);
  assert.equal(since([[-2, 1]]).runOut.length, 0); // on the run-out day itself
  assert.equal(since([[1, 56]]).runOut.length, 1); // dated tomorrow: not here yet
});

test('a delivery that moves the run-out date allows one new run-out reminder', async () => {
  const { run, stored } = account({ 'doc-a': { name: 'Alpha', startSupply: 3, dailyDose: 1, emailThresholds: [1] } });
  assert.equal((await run(3)).emailsSent, 1);
  stored('doc-a').supplyLog = [{ date: ts(daysFromToday(4)), quantity: 5 }]; // now runs out on day 8
  assert.equal((await run(4)).emailsSent, 0);
  assert.deepEqual((await run(9)).subjects, ['Run Out Reminder: Alpha']);
  assert.equal((await run(10)).emailsSent, 0);
});

test('prescriptions that ran out more than seven days ago get nothing', () => {
  const ranOut = (daysAgo: number) =>
    selectReminders([snapshot('doc-a', { name: 'Alpha', startSupply: 1, dailyDose: 1, start: -daysAgo })], [10], RUN);
  assert.deepEqual(ranOut(7).runOut.map((item) => item.daysAgo), [7]);
  for (const daysAgo of [8, 30, 400]) {
    assert.deepEqual(ranOut(daysAgo), { expiry: [], reorder: [], runOut: [] });
  }
});

test('run-outs today and earlier share one email that dates each', async () => {
  const mailer = stubMailer();
  await sendUserReminders([
    snapshot('doc-a', { name: 'Alpha', startSupply: 1, dailyDose: 1 }),
    snapshot('doc-b', { name: 'Bravo', startSupply: 1, dailyDose: 1, start: -3 }),
  ], [10], recipient, mailer.send, noRecord, RUN);
  assert.deepEqual(mailer.sent.map((message) => message.subject), ['Run Out Reminders: 2 Prescription(s)']);
  assert.match(mailer.sent[0].html, /2 prescriptions that have run out or are running out today\./);
  assert.match(mailer.sent[0].html, /June 15, 2025 \(Today!\)/);
  assert.match(mailer.sent[0].html, /June 12, 2025 \(3 days ago\)/);
});

test('a malformed stored run-out reminder does not silence the real one', () => {
  for (const runOutReminder of [null, 'sent', {}, { lastDay: '1' }]) {
    const doc = snapshot('doc-a', { name: 'Alpha', startSupply: 1, dailyDose: 1, start: -1 });
    (doc.data() as Record<string, unknown>).runOutReminder = runOutReminder;
    assert.equal(selectReminders([doc], [10], RUN).runOut.length, 1);
  }
});

test('as-needed records never trigger reorder or run-out mail, even with stale daily settings', () => {
  const docs = [
    snapshot('prn', { name: 'A', asNeeded: true, dailyDose: 0, startSupply: 8 }),
    snapshot('due', { name: 'B', asNeeded: true, dailyDose: 1, startSupply: 6, emailThresholds: [5] }),
    snapshot('last', { name: 'C', asNeeded: true, dailyDose: 1, startSupply: 1 }),
  ];
  assert.deepEqual(selectReminders(docs, [10], RUN), { expiry: [], reorder: [], runOut: [] });
});

test('scheduled dose changes drive reorder reminder dates', async () => {
  // 2/day for 7 days (days 0..6 = 14 tablets), then 1/day (16 more days = days 7..22).
  // Without taper, 30 tablets at 2/day would last 15 days (last day 14, working-day threshold due on day 1).
  // With taper, last day is day 22, so 10-day threshold is NOT due on day 4, and IS due on day 8.
  const { run, stored } = account({
    'doc-a': {
      name: 'Tapered',
      startSupply: 30,
      dailyDose: 2,
      doseChanges: [[7, 1]],
      emailThresholds: [10],
    },
  });
  assert.equal((await run(4)).emailsSent, 0);
  assert.equal((await run(7)).emailsSent, 0);
  assert.deepEqual((await run(8)).subjects, ['Reorder Reminder: Tapered']);
  assert.equal((await run(13)).emailsSent, 0);

  // Increasing dose from day 14 to 2/day moves lastDay earlier, triggering a fresh reminder.
  stored('doc-a').doseChanges = [
    { effectiveDate: ts(daysFromToday(7)), dailyDose: 1 },
    { effectiveDate: ts(daysFromToday(14)), dailyDose: 2 },
  ];
  assert.deepEqual((await run(14)).subjects, ['Reorder Reminder: Tapered']);
});

test('an order on its way holds reorder reminders until it is late', async () => {
  // Nine days of stock: inside the ten-day threshold. Ordered today, two days' lead time.
  const { docs, run } = account({ rx: { name: 'Ordered', startSupply: 10, dailyDose: 1, order: [0, 0] } });
  Object.assign(docs[0].data() as object, { reorderBufferDays: 2 });
  assert.deepEqual((await run(0)).subjects, []);
  assert.deepEqual((await run(2)).subjects, []);
  assert.deepEqual((await run(3)).subjects, ['Reorder Reminder: Ordered']);
});

test('the run-out reminder is still sent while an order is on its way', async () => {
  const { run } = account({ rx: { name: 'Ordered', startSupply: 1, dailyDose: 1, order: [0, 0] } });
  assert.deepEqual((await run(0)).subjects, ['Run Out Day Reminder: Ordered']);
});

test('a delivery logged after the order ends the hold', () => {
  const { reorder } = selectReminders(
    [snapshot('rx', { name: 'Arrived', startSupply: 1, dailyDose: 1, deliveries: [[0, 5]], order: [0, 0] })],
    [10], RUN
  );
  assert.equal(reorder.length, 1);
});

test('expiry catches up through today, even without a forecast, once per date', async () => {
  const data = { asNeeded: true, name: '<Alpha>', expiryDate: ts(daysFromToday(7)) };
  const doc = { id: 'a', data: () => data };
  const mailer = stubMailer();
  const run = () => sendUserReminders([doc], [10], recipient, mailer.send,
    async (_, sent) => { Object.assign(data, sent); }, RUN);
  await run();
  await run();
  assert.equal(mailer.sent.length, 1);
  assert.match(mailer.sent[0].html, /&lt;Alpha&gt; expires on 22 June 2025/);
  for (const offset of [8, -1, 0]) {
    data.expiryDate = ts(daysFromToday(offset));
    await run();
  }
  assert.equal(mailer.sent.length, 2);
  assert.match(mailer.sent[1].html, /15 June 2025/);
});

test('pause suppresses both emails and resume uses the shifted last day', async () => {
  const mailer = stubMailer();
  const due = { name: 'Alpha', startSupply: 11, dailyDose: 1, start: -4, pauseLog: [-4] };
  const paused = [snapshot('reorder', due), snapshot('empty', { ...due, startSupply: 5 })];
  await sendUserReminders(paused, [10], recipient, mailer.send, noRecord, RUN);
  assert.deepEqual(mailer.sent, []);
  const resumed = snapshot('reorder', { ...due, pauseLog: [-4, 0] });
  const selection = selectReminders([resumed], [10], RUN);
  assert.equal(selection.reorder.length, 1);
  assert.equal(selection.reorder[0].currentSupply, 10);
  assert.deepEqual(selection.reorder[0].runOutDate, daysFromToday(10));
});

test('pause silences expiry email until tracking resumes within the warning window', () => {
  const selection = (pauseLog: number[]) => {
    const doc = snapshot('paused', { name: 'Alpha', startSupply: 20, dailyDose: 1, start: -4, pauseLog });
    const data = { ...doc.data() as object, expiryDate: ts(daysFromToday(2)) };
    return selectReminders([{ id: doc.id, data: () => data }], [10], RUN);
  };
  assert.equal(selection([-4]).expiry.length, 0);
  assert.equal(selection([-4, 0]).expiry.length, 1);
});

test('a custom calendar reminder can follow the earlier working-day reminder', async () => {
  const { run } = account({ rx: { name: 'Test', startSupply: 15, dailyDose: 1, emailThresholds: [10, 12] } });
  assert.equal((await run(0)).emailsSent, 0);
  assert.equal((await run(1)).emailsSent, 1);
  assert.equal((await run(2)).emailsSent, 1);
  assert.equal((await run(3)).emailsSent, 0);
});
