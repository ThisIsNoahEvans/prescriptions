import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  reminderRecipient,
  runReminderCheck,
  type ReminderAccount,
  type ReminderDeps,
  type ReminderMessage,
} from '../src/reminderJob.ts';
import type { PrescriptionData } from '../src/utils/supplyCalculator.ts';
import { captureConsole } from './captureConsole.ts';

// Synthetic fixtures only: no real people, addresses or records.
// calculateSupplyInfo reads the real clock, so fixtures are relative to now.
const NOW = new Date();
const UNVERIFIED_UID = 'uidSyntheticUnverified0001';
const VERIFIED_UID = 'uidSyntheticVerified00002';
const UNVERIFIED_EMAIL = 'unverified.synthetic@example.test';
const VERIFIED_EMAIL = 'verified.synthetic@example.test';
const DISPLAY_NAME = 'Synthetic Person';
const RX_NAMES = ['Synthexamol 10mg', 'Fakeprofen 200mg'];

function timestamp(date: Date) {
  return { toDate: () => date } as unknown as PrescriptionData['startDate'];
}

/**
 * A prescription that reaches its default 10-day reminder threshold today.
 * The job sends on the threshold day itself (dateDiffInDays is absolute).
 */
function dueSoon(id: string, name: string): PrescriptionData {
  const start = new Date(NOW);
  start.setDate(start.getDate() - 20);
  return {
    id,
    name,
    packSize: 28,
    dailyDose: 1,
    startDate: timestamp(start),
    startSupply: 31, // 31 - 21 doses taken = 10 days left
    supplyLog: [],
  };
}

function harness(accounts: Record<string, ReminderAccount>) {
  const sent: ReminderMessage[] = [];
  const prescriptionReads: string[] = [];
  const deps: ReminderDeps = {
    getAccount: async (uid) => {
      const account = accounts[uid];
      if (!account) throw Object.assign(new Error(`no user ${uid}`), { code: 'auth/user-not-found' });
      return account;
    },
    getDefaultThresholds: async () => null,
    getPrescriptions: async (uid) => {
      prescriptionReads.push(uid);
      return [dueSoon('rxSynthetic01', RX_NAMES[0]), dueSoon('rxSynthetic02', RX_NAMES[1])];
    },
    send: async (message) => {
      sent.push(message);
    },
  };
  return { deps, sent, prescriptionReads };
}

function assertNoIdentifiers(output: string) {
  for (const value of [UNVERIFIED_UID, VERIFIED_UID, UNVERIFIED_EMAIL, VERIFIED_EMAIL, DISPLAY_NAME, ...RX_NAMES, 'rxSynthetic']) {
    assert.ok(!output.includes(value), `log output leaked ${value}`);
  }
}

test('reminderRecipient requires a verified, enabled address', () => {
  assert.deepEqual(reminderRecipient({ email: UNVERIFIED_EMAIL, emailVerified: false }), {
    eligible: false,
    reason: 'unverified',
  });
  assert.deepEqual(reminderRecipient({ email: null, emailVerified: true }), { eligible: false, reason: 'no-email' });
  assert.deepEqual(reminderRecipient({ email: VERIFIED_EMAIL, emailVerified: true, disabled: true }), {
    eligible: false,
    reason: 'disabled',
  });
  assert.deepEqual(reminderRecipient({ email: VERIFIED_EMAIL, emailVerified: true, displayName: DISPLAY_NAME }), {
    eligible: true,
    recipient: { email: VERIFIED_EMAIL, name: DISPLAY_NAME },
  });
});

test('a synthetic unverified account queues no email and its prescriptions are never read', async () => {
  const { deps, sent, prescriptionReads } = harness({
    [UNVERIFIED_UID]: { email: UNVERIFIED_EMAIL, emailVerified: false, displayName: DISPLAY_NAME },
  });
  const summary = await runReminderCheck([UNVERIFIED_UID], deps, NOW);
  assert.equal(sent.length, 0);
  assert.deepEqual(prescriptionReads, []);
  assert.equal(summary.skippedUnverified, 1);
  assert.equal(summary.emailsSent, 0);
});

test('the same account becomes eligible once verified', async () => {
  const account: ReminderAccount = { email: UNVERIFIED_EMAIL, emailVerified: false };
  const { deps, sent } = harness({ [UNVERIFIED_UID]: account });
  await runReminderCheck([UNVERIFIED_UID], deps, NOW);
  assert.equal(sent.length, 0);

  account.emailVerified = true;
  const summary = await runReminderCheck([UNVERIFIED_UID], deps, NOW);
  assert.equal(summary.emailsSent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, UNVERIFIED_EMAIL);
});

test('a verified account gets one combined reminder for every due prescription', async () => {
  const { deps, sent } = harness({
    [VERIFIED_UID]: { email: VERIFIED_EMAIL, emailVerified: true, displayName: DISPLAY_NAME },
  });
  await runReminderCheck([VERIFIED_UID], deps, NOW);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].subject, 'Reorder Reminders: 2 Prescription(s)');
  for (const name of RX_NAMES) assert.ok(sent[0].html.includes(name));
});

test('scheduled runs log only aggregate counts and safe codes', async () => {
  const { deps } = harness({
    [UNVERIFIED_UID]: { email: UNVERIFIED_EMAIL, emailVerified: false, displayName: DISPLAY_NAME },
    [VERIFIED_UID]: { email: VERIFIED_EMAIL, emailVerified: true, displayName: DISPLAY_NAME },
  });
  const failingSend: ReminderDeps = {
    ...deps,
    send: async ({ to }) => {
      throw Object.assign(new Error(`rejected recipient ${to}`), {
        code: 403,
        response: { body: { errors: [{ message: `bad ${to}` }] } },
      });
    },
  };

  let summary;
  const output = await captureConsole(async () => {
    summary = await runReminderCheck([UNVERIFIED_UID, VERIFIED_UID, 'uidSyntheticMissing0003'], failingSend, NOW);
  });
  assert.deepEqual(summary, {
    users: 3,
    emailsSent: 0,
    skippedUnverified: 1,
    skippedNoEmail: 0,
    skippedDisabled: 0,
    errors: 2,
  });
  assert.equal(
    output,
    [
      '[Reorder check: send reorder reminder] failed (code: 403)',
      '[Reorder check: auth lookup] failed (code: auth/user-not-found)',
    ].join('\n')
  );
  assertNoIdentifiers(output);
  assert.ok(!output.includes('uidSyntheticMissing0003'));
});
