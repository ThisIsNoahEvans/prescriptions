import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeErrorCode, logSafeError } from '../src/utils/safeLog.ts';
import { captureConsole } from './captureConsole.ts';

// Synthetic values only.
const SYNTHETIC_EMAIL = 'synthetic.user@example.test';
const SYNTHETIC_UID = 'uidSynthetic000000000001';

test('SendGrid HTTP statuses and Admin SDK codes are kept', () => {
  assert.equal(safeErrorCode({ code: 401 }), '401');
  assert.equal(safeErrorCode({ code: 'auth/user-not-found' }), 'auth/user-not-found');
  assert.equal(safeErrorCode({ code: 7 }), '7');
});

test('identifiers are never returned as codes', () => {
  assert.equal(safeErrorCode({ code: SYNTHETIC_EMAIL }), 'unknown');
  assert.equal(safeErrorCode({ code: `users/${SYNTHETIC_UID}` }), 'unknown');
});

test('logSafeError drops SendGrid response bodies', async () => {
  const sendgridLike = Object.assign(new Error('Bad Request'), {
    code: 400,
    response: { body: { errors: [{ message: `invalid to: ${SYNTHETIC_EMAIL}` }] } },
  });
  const output = await captureConsole(() => logSafeError('Reorder check: send reorder reminder', sendgridLike));
  assert.equal(output, '[Reorder check: send reorder reminder] failed (code: 400)');
});
