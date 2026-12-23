import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeErrorCode, logSafeError } from '../src/utils/safeLog.ts';
import { captureConsole } from './support/captureConsole.ts';

// Synthetic values only. None of these belong to a real person or record.
const SYNTHETIC_EMAIL = 'synthetic.user@example.test';
const SYNTHETIC_UID = 'uidSynthetic000000000001';
const SYNTHETIC_URL = 'https://firebasestorage.example.test/v0/b/demo/o/x?alt=media&token=synthetic-token';

test('safeErrorCode keeps known-format codes', () => {
  assert.equal(safeErrorCode({ code: 'auth/invalid-credential' }), 'auth/invalid-credential');
  assert.equal(safeErrorCode({ code: 'permission-denied' }), 'permission-denied');
  assert.equal(safeErrorCode({ code: 'ECONNRESET' }), 'ECONNRESET');
  assert.equal(safeErrorCode({ code: 403 }), '403');
  assert.equal(safeErrorCode(new TypeError('anything')), 'TypeError');
});

test('safeErrorCode never returns free text, emails, paths or URLs', () => {
  for (const code of [
    SYNTHETIC_EMAIL,
    SYNTHETIC_URL,
    `users/${SYNTHETIC_UID}/prescriptions/rx1`,
    'Missing or insufficient permissions.',
    'auth/' + 'x'.repeat(80),
    'users/synthetic-id',
    'synthetic-token',
    'PRIVATEKEY123',
    999,
    1e12,
  ]) {
    assert.equal(safeErrorCode({ code }), 'unknown', String(code));
  }
  assert.equal(safeErrorCode(null), 'unknown');
  assert.equal(safeErrorCode('auth/invalid-email'), 'unknown');
  assert.equal(safeErrorCode({ name: "SyntheticPatientError" }), 'unknown');
});

test('logSafeError omits messages and attached data', async () => {
  const error = Object.assign(new Error(`Failed for ${SYNTHETIC_EMAIL} at ${SYNTHETIC_URL}`), {
    code: 'auth/user-disabled',
    customData: { email: SYNTHETIC_EMAIL, uid: SYNTHETIC_UID },
  });
  const output = await captureConsole(() => logSafeError('Sign in', error));
  assert.equal(output, '[Sign in] failed (code: auth/user-disabled)');
});
