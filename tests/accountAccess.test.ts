import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountAccess } from '../src/utils/accountAccess.ts';

// Synthetic accounts only.
test('only verified accounts reach the tracker, new or restored', () => {
  assert.equal(accountAccess(null), 'signedOut');
  // A freshly registered or restored password account.
  assert.equal(accountAccess({ uid: 'uidSyntheticNew', emailVerified: false }), 'verifyEmail');
  // The same account after the link is opened and the session refreshed.
  assert.equal(accountAccess({ uid: 'uidSyntheticNew', emailVerified: true }), 'verified');
  // A Google sign-in, which Firebase reports as verified.
  assert.equal(accountAccess({ uid: 'uidSyntheticGoogle', emailVerified: true }), 'verified');
});
