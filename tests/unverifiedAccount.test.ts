import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { User } from 'firebase/auth';

const user = { uid: 'owner', email: 'owner@example.test', emailVerified: false } as User;
const auth = { currentUser: user, app: {} };
const events: string[] = [];
let reauthenticated = false;
let cleared = false;
mock.module('../src/firebase/config.ts', { namedExports: { getFirebaseAuth: () => auth } });
mock.module('firebase/auth', {
  namedExports: {
    ...await import('firebase/auth'),
    reauthenticateWithCredential: async (account: User) => {
      assert.equal(account, user);
      events.push('confirm');
      if (!reauthenticated) throw new Error('invalid credential');
    },
    deleteUser: async (account: User) => {
      assert.equal(account, user);
      events.push('delete');
    },
  },
});
mock.module('firebase/functions', {
  namedExports: {
    getFunctions: () => ({}),
    httpsCallable: (_functions: unknown, name: string) => async (request: unknown) => {
      assert.equal(name, 'clearUnverifiedPrescriptions');
      assert.deepEqual(request, { confirmUid: user.uid });
      events.push('cleanup');
      return { data: { cleared } };
    },
  },
});
const { deleteUnverifiedAccount } = await import('../src/services/authService.ts');

test('unverified deletion requires a fresh password and successful cleanup before deleting Auth', async () => {
  const remove = () => deleteUnverifiedAccount(user, 'example password');
  await assert.rejects(remove, /invalid credential/);
  assert.deepEqual(events.splice(0), ['confirm']);
  reauthenticated = true;
  await assert.rejects(remove, /Cleanup incomplete/);
  assert.deepEqual(events.splice(0), ['confirm', 'cleanup']);
  cleared = true;
  await remove();
  assert.deepEqual(events, ['confirm', 'cleanup', 'delete']);
});
