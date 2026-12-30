import './support/dom';
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { User } from 'firebase/auth';
import { captureConsole } from './support/captureConsole';

const user = {
  uid: 'owner', email: 'owner@example.test', emailVerified: false, providerData: [{ providerId: 'password' }],
} as User;
const auth = { currentUser: user, app: {} };
const events: string[] = [];
let cleared = false;
mock.module('../src/firebase/config.ts', {
  namedExports: {
    getFirebaseAuth: () => auth,
    getFirebaseDb: () => assert.fail('Unverified clients cannot enumerate records'),
    getFirebaseStorage: () => assert.fail('Unverified clients cannot enumerate photos'),
  },
});
mock.module('firebase/auth', {
  namedExports: {
    ...await import('firebase/auth'),
    reauthenticateWithCredential: async (account: User) => {
      assert.equal(account, user);
      events.push('confirm');
      throw Object.assign(new Error('MFA'), { code: 'auth/multi-factor-auth-required' });
    },
    getMultiFactorResolver: () => ({
      hints: [{ uid: 'factor' }],
      resolveSignIn: async () => {
        events.push('second factor');
        return { user };
      },
    }),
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
const { EmailVerificationScreen } = await import('../src/components/EmailVerificationScreen');
const { photoSaveKey } = await import('../src/services/prescriptionPhotoSave');

test('unverified deletion waits for MFA and successful cleanup before removing the journal and Auth', async t => {
  const key = photoSaveKey(user.uid);
  window.localStorage.setItem(key, 'pending');
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  t.after(async () => { await act(async () => root.unmount()); });
  const errors: string[] = [];
  await act(async () => root.render(createElement(EmailVerificationScreen, {
    user, onVerified: assert.fail, onError: message => errors.push(message), onSuccess() {},
  })));
  const click = (name: string) => act(async () => {
    const button = [...document.querySelectorAll('button')].reverse().find(b => b.textContent === name);
    assert.ok(button);
    button.click();
  });
  const type = (id: string, value: string) => act(async () => {
    const field = document.getElementById(id)!;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  const confirm = async () => {
    await click('Delete Account');
    await type('reauth-password', 'test-password');
    await click('Continue');
    assert.deepEqual(events.splice(0), ['confirm']);
    assert.ok(document.getElementById('reauth-code'));
  };
  await click('Delete this account');
  await type('confirm-delete', 'DELETE');
  await confirm();
  await click('Cancel');
  assert.deepEqual(events, []);
  await confirm();
  await type('reauth-code', '123456');
  await captureConsole(() => click('Continue'));
  assert.deepEqual(events.splice(0), ['second factor', 'cleanup']);
  assert.match(errors[0], /sign-in was kept/);
  assert.equal(window.localStorage.getItem(key), 'pending');
  cleared = true;
  await confirm();
  await type('reauth-code', '123456');
  await click('Continue');
  assert.deepEqual(events, ['second factor', 'cleanup', 'delete']);
  assert.equal(window.localStorage.getItem(key), null);
});
