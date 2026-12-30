import './support/dom';
import assert from 'node:assert/strict';
import { beforeEach, test, type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { User } from 'firebase/auth';
import { captureConsole } from './support/captureConsole';
import {
  ALICE, BOB, BUCKET, addDoc, addPhoto, addPrescription, deleteAccount,
  docsFor, downloadUrl, fake, firestore, objectsFor, reauthenticateWithPassword, resolveMfaSignIn, resetFake, storage,
} from './support/deletionFixtures';
import { PrescriptionChangedError } from '../src/services/deletionErrors';

const { createPhotoSaveAttempt, photoSaveKey } = await import('../src/services/prescriptionPhotoSave');
const { deletePrescription } = await import('../src/services/prescriptionService');
const { deleteAccountAndData, accountDeleteErrorMessage } = await import('../src/services/userDataService');
const { DeleteAccountModal } = await import('../src/components/DeleteAccountModal');
const { DeleteConfirmationModal } = await import('../src/components/DeleteConfirmationModal');

const user = { uid: ALICE, emailVerified: true, providerData: [{ providerId: 'password' }] } as User;
const recordPath = `users/${ALICE}/prescriptions/rx-1`;
const photoPath = `prescriptions/${ALICE}/rx-1/pack photo (1).jpg`;
const seed = () => {
  const link = addPhoto(ALICE, 'rx-1', 'pack photo (1).jpg');
  addPrescription(ALICE, 'rx-1', [link, link, downloadUrl(photoPath), addPhoto(ALICE, 'rx-1', 'b.jpg')]);
  addPrescription(ALICE, 'rx-2', [addPhoto(ALICE, 'rx-2', 'c.jpg')]);
  addDoc(`users/${ALICE}/categories/cat-1`);
  addDoc(`users/${ALICE}/doseLogs/dose-1`);
  addDoc(`users/${ALICE}/settings/email`);
  addDoc(`users/${ALICE}/settings/reminders`);
  addPrescription(BOB, 'rx-1', [addPhoto(BOB, 'rx-1', 'a.jpg')]);
  addDoc(`users/${BOB}/settings/email`);
};

beforeEach(() => {
  resetFake();
  window.localStorage.clear();
  for (const fn of [deleteAccount, reauthenticateWithPassword, storage.deleteObject]) fn.mock.resetCalls();
});

test('only SDK paths in the configured bucket and exact owner and prescription folder are deleted', async () => {
  seed();
  const rejected = [
    ['another user', downloadUrl(`prescriptions/${BOB}/rx-1/a.jpg`)],
    ['another prescription', downloadUrl(`prescriptions/${ALICE}/rx-2/a.jpg`)],
    ['another bucket', downloadUrl(`prescriptions/${ALICE}/rx-1/a.jpg`, 'someone-else.appspot.com')],
    ['a folder outside prescriptions', downloadUrl(`users/${ALICE}/rx-1/a.jpg`)],
    ['a nested object', downloadUrl(`prescriptions/${ALICE}/rx-1/nested/a.jpg`)],
    ['the prescription folder itself', downloadUrl(`prescriptions/${ALICE}/rx-1/`)],
    ['a dot-dot file name', downloadUrl(`prescriptions/${ALICE}/rx-1/..`)],
    ['a traversal into another user', downloadUrl(`prescriptions/${ALICE}/../${BOB}/rx-1/a.jpg`)],
    ['a control character', downloadUrl(`prescriptions/${ALICE}/rx-1/a\u0000.jpg`)],
    ['plain http', downloadUrl(`prescriptions/${ALICE}/rx-1/a.jpg`).replace('https:', 'http:')],
    ['another host', downloadUrl(`prescriptions/${ALICE}/rx-1/a.jpg`).replace('firebasestorage.googleapis.com', 'evil.example')],
    ['a port', downloadUrl(`prescriptions/${ALICE}/rx-1/a.jpg`).replace('.com/', '.com:8443/')],
    ['credentials', downloadUrl(`prescriptions/${ALICE}/rx-1/a.jpg`).replace('https://', 'https://user:pass@')],
    [
      'an owned path hidden in the query',
      `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(`prescriptions/${BOB}/rx-1/a.jpg`)}?next=/o/${encodeURIComponent(`prescriptions/${ALICE}/rx-1/a.jpg`)}`,
    ],
    ['a gs:// URL', `gs://${BUCKET}/prescriptions/${ALICE}/rx-1/a.jpg`],
    ['a bare storage path', `prescriptions/${ALICE}/rx-1/a.jpg`],
    ['malformed percent encoding', `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/prescriptions%2F%E0%A4%A`],
    ['a non-string', { url: 'x' }],
  ];
  const entries = rejected.map(([, value]) => value);
  const record = fake.docs.get(recordPath)!;
  addPrescription(ALICE, 'rx-1', [...record.photoUrls as string[], ...entries]);
  assert.deepEqual(await deletePrescription(ALICE, 'rx-1'), { deleted: 2, skipped: entries.length });
  assert.deepEqual(storage.deleteObject.mock.calls.map(call => call.arguments[0].fullPath),
    [photoPath, `prescriptions/${ALICE}/rx-1/b.jpg`]);
  assert.equal(fake.docs.has(recordPath), false);
  assert.equal(docsFor(ALICE).length, 5);
  assert.equal(objectsFor(BOB).length, 1);
  assert.equal(objectsFor(ALICE).length, 1);
  await deletePrescription(ALICE, 'rx-1');
  assert.equal(storage.deleteObject.mock.callCount(), 2);
});

test('a newly attached photo keeps its record until a fresh delete', async () => {
  seed();
  fake.beforeTransaction = () => {
    fake.beforeTransaction = undefined;
    addPrescription(ALICE, 'rx-1', [addPhoto(ALICE, 'rx-1', 'late.jpg')]);
  };
  await assert.rejects(deletePrescription(ALICE, 'rx-1'), PrescriptionChangedError);
  assert.ok(fake.docs.has(recordPath));
  assert.equal(objectsFor(ALICE).length, 2);
  await deletePrescription(ALICE, 'rx-1');
  assert.equal(objectsFor(ALICE).length, 1);
  assert.ok(!fake.docs.has(recordPath));
});

test('a failed photo delete preserves all records and Auth, then missing photos are safe to retry', async () => {
  seed();
  const before = docsFor(ALICE);
  fake.failingObjects.set(photoPath, 'storage/unauthorized');
  await assert.rejects(deleteAccountAndData(user), error => {
    assert.match(accountDeleteErrorMessage(error), /photos.*account were kept.*try again/);
    return true;
  });
  assert.deepEqual(docsFor(ALICE), before);
  assert.deepEqual(objectsFor(ALICE), [photoPath]);
  assert.equal(deleteAccount.mock.callCount(), 0);
  fake.failingObjects.clear();
  await deleteAccountAndData(user);
  assert.deepEqual(objectsFor(ALICE), []);
  assert.deepEqual(docsFor(ALICE), []);
  assert.equal(deleteAccount.mock.callCount(), 1);
});

test('interrupted cleanup of settings or late writes keeps Auth available for retry', async () => {
  seed();
  fake.failingDocs.add(`users/${ALICE}/settings/email`);
  await assert.rejects(deleteAccountAndData(user), /account was kept/);
  assert.equal(deleteAccount.mock.callCount(), 0);
  assert.equal(docsFor(ALICE).length, 2);
  fake.failingDocs.clear();
  addPrescription(ALICE, 'rx-3');
  fake.beforeTransaction = () => addDoc(`users/${ALICE}/doseLogs/late`);
  await assert.rejects(deleteAccountAndData(user), /account was kept/);
  assert.equal(deleteAccount.mock.callCount(), 0);
  assert.deepEqual(docsFor(ALICE), [`users/${ALICE}/doseLogs/late`]);
  await deleteAccountAndData(user);
  assert.deepEqual(docsFor(ALICE), []);
  assert.equal(deleteAccount.mock.callCount(), 1);
});

test('a failed final server read cannot be treated as proof of an empty account', async () => {
  seed();
  fake.beforeTransaction = () => {
    fake.beforeTransaction = undefined;
    firestore.getDocsFromServer.mock.mockImplementationOnce(async () => { throw new Error('Offline'); });
  };
  await assert.rejects(deleteAccountAndData(user), /account was kept/);
  assert.equal(deleteAccount.mock.callCount(), 0);
  await deleteAccountAndData(user);
  assert.equal(deleteAccount.mock.callCount(), 1);
});

const button = (text: string) => Array.from(document.querySelectorAll('button'))
  .reverse().find(item => item.textContent === text)!;
const click = (name: string) => act(async () => button(name).click());
const type = (id: string, value: string) => act(async () => {
  const input = document.getElementById(id)!;
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
});

function mount(t: TestContext) {
  seed();
  const root = createRoot(document.createElement('div'));
  t.after(async () => { await act(async () => root.unmount()); });
  const errors: string[] = [];
  const props = {
    isOpen: true, onClose: t.mock.fn(), onError: (message: string) => errors.push(message),
    onConfirm: t.mock.fn(async () => {}),
  };
  return { root, props, errors };
}

test('the prescription dialog explains failed photo cleanup without leaking download tokens', async t => {
  const { root, props, errors } = mount(t);
  const prescription = { id: 'rx-1', name: 'Test' } as import('../src/types').Prescription;
  fake.failingObjects.set(photoPath, 'storage/unauthorized');
  await act(async () => root.render(createElement(DeleteConfirmationModal, {
    ...props, prescription, onConfirm: async () => { await deletePrescription(ALICE, 'rx-1'); },
  })));
  const record = fake.docs.get(recordPath);
  const output = await captureConsole(() => click('Delete'));
  assert.ok(output.includes('storage/unauthorized'));
  assert.doesNotMatch(output + errors.join(), /synthetic-token|token=|firebasestorage|pack photo/);
  assert.match(errors[0], /prescription was kept.*try again/);
  assert.equal(fake.docs.get(recordPath), record);
  assert.equal(props.onClose.mock.callCount(), 0);
  fake.failingObjects.clear();
  await click('Delete');
  assert.equal(props.onClose.mock.callCount(), 1);
  assert.ok(!fake.docs.has(recordPath));
});

async function startDeletion(t: TestContext) {
  const view = mount(t);
  await act(async () => view.root.render(createElement(DeleteAccountModal, { ...view.props, user })));
  assert.ok(button('Delete Account').disabled);
  await type('confirm-delete', 'DELETE');
  await click('Delete Account');
  assert.ok(document.getElementById('reauth-password'));
  assert.deepEqual(fake.log, []);
  return view;
}

async function verify() {
  await type('reauth-password', 'test-password');
  await click('Continue');
}

test('cancelling or failing reauthentication deletes nothing', async t => {
  const { props, errors } = await startDeletion(t);
  await click('Cancel');
  assert.equal(document.getElementById('reauth-password'), null);
  assert.equal(reauthenticateWithPassword.mock.callCount(), 0);
  await click('Delete Account');
  reauthenticateWithPassword.mock.mockImplementationOnce(async () => { throw new Error('Failed'); });
  await captureConsole(verify);
  assert.match(errors[0], /try again/);
  assert.deepEqual(fake.log, []);
  assert.equal(props.onConfirm.mock.callCount(), 0);
  assert.equal(button('Delete Account').disabled, false);
});

test('verified deletion removes linked photos before records, all settings and dose logs, then Auth', async t => {
  const { props } = await startDeletion(t);
  await verify();
  assert.equal(reauthenticateWithPassword.mock.callCount(), 1);
  assert.deepEqual(docsFor(ALICE), []);
  assert.deepEqual(objectsFor(ALICE), []);
  assert.equal(docsFor(BOB).length, 2);
  assert.equal(objectsFor(BOB).length, 1);
  assert.ok(fake.log.slice(0, 3).every(entry => entry.startsWith('storage:delete:')));
  assert.equal(fake.log[fake.log.length - 1], 'auth:delete');
  assert.equal(props.onConfirm.mock.callCount(), 1);
});

test('an interrupted Auth delete explains what remains and requires fresh verification to retry', async t => {
  const { props, errors } = await startDeletion(t);
  deleteAccount.mock.mockImplementationOnce(async () => { throw new Error('Interrupted'); });
  await captureConsole(verify);
  assert.match(errors[0], /data was deleted.*try again to finish/);
  assert.equal(props.onConfirm.mock.callCount(), 0);
  assert.deepEqual(docsFor(ALICE), []);
  await click('Delete Account');
  await verify();
  assert.equal(reauthenticateWithPassword.mock.callCount(), 2);
  assert.equal(deleteAccount.mock.callCount(), 2);
  assert.equal(props.onConfirm.mock.callCount(), 1);
});

test('cancelling while verification is pending ignores a late success', async t => {
  const { props } = await startDeletion(t);
  let finish!: () => void;
  reauthenticateWithPassword.mock.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(null);
  }));
  await verify();
  await click('Cancel');
  await act(async () => finish());
  assert.deepEqual(fake.log, []);
  assert.equal(props.onConfirm.mock.callCount(), 0);
  assert.equal(button('Delete Account').disabled, false);
});

test('an MFA challenge must be completed before deleting anything', async t => {
  const { props } = await startDeletion(t);
  const challenge = { hints: [{ uid: 'test-factor' }] };
  reauthenticateWithPassword.mock.mockImplementationOnce(async () => challenge);
  await verify();
  assert.deepEqual(fake.log, []);
  await click('Cancel');
  assert.deepEqual(fake.log, []);
  await click('Delete Account');
  reauthenticateWithPassword.mock.mockImplementationOnce(async () => challenge);
  await verify();
  assert.deepEqual(fake.log, []);
  await type('reauth-code', '123456');
  await click('Continue');
  assert.deepEqual(resolveMfaSignIn.mock.calls[0].arguments, [challenge, '123456']);
  assert.equal(props.onConfirm.mock.callCount(), 1);
  assert.equal(deleteAccount.mock.callCount(), 1);
});

function interruptedUpload() {
  const attempt = createPhotoSaveAttempt(2);
  const key = photoSaveKey(user.uid);
  const entry = JSON.stringify({ ...attempt, recordConfirmed: true });
  window.localStorage.setItem(key, entry);
  addPrescription(user.uid, attempt.id);
  const [first, second] = attempt.objectNames;
  const linked = addPhoto(user.uid, attempt.id, first);
  const pendingPath = `prescriptions/${user.uid}/${attempt.id}/${second}`;
  addPhoto(user.uid, attempt.id, second);
  return { key, entry, attempt, pendingPath, linked };
}

test('cancel preserves unlinked uploads and verified deletion clears only the current account journal', async t => {
  const { key, entry, pendingPath } = interruptedUpload();
  window.localStorage.setItem(photoSaveKey(BOB), entry);
  const { props } = await startDeletion(t);
  await click('Cancel');
  assert.equal(window.localStorage.getItem(key), entry);
  assert.ok(fake.objects.has(pendingPath));
  assert.deepEqual(fake.log, []);
  await click('Delete Account');
  await verify();
  assert.equal(props.onConfirm.mock.callCount(), 1);
  assert.deepEqual(objectsFor(user.uid), []);
  assert.equal(window.localStorage.getItem(key), null);
  assert.equal(window.localStorage.getItem(photoSaveKey(BOB)), entry);
});

test('a failed pending delete keeps recovery data, records and Auth for a safe retry', async () => {
  const { key, entry, attempt, pendingPath, linked } = interruptedUpload();
  addPrescription(user.uid, attempt.id, [linked]);
  fake.failingObjects.set(pendingPath, 'storage/unauthorized');
  await assert.rejects(deleteAccountAndData(user), /photos.*account were kept.*try again/);
  assert.equal(window.localStorage.getItem(key), entry);
  assert.deepEqual(objectsFor(user.uid), [pendingPath]);
  assert.equal(docsFor(user.uid).length, 1);
  assert.equal(deleteAccount.mock.callCount(), 0);

  fake.failingObjects.clear();
  await deleteAccountAndData(user);
  assert.deepEqual(objectsFor(user.uid), []);
  assert.deepEqual(docsFor(user.uid), []);
  assert.equal(window.localStorage.getItem(key), null);
  assert.equal(deleteAccount.mock.callCount(), 1);
});

test('invalid journal data never selects a Storage path or starts deletion', async () => {
  seed();
  const { key, attempt } = interruptedUpload();
  for (const entry of [
    '{', '', 'null', '{}',
    JSON.stringify({ ...attempt, id: `../${BOB}/rx-1` }),
    JSON.stringify({ ...attempt, objectNames: [attempt.objectNames[0], '../sibling'] }),
    JSON.stringify({ ...attempt, objectNames: [`prescriptions/${BOB}/rx-1/a.jpg`] }),
    JSON.stringify({ ...attempt, objectNames: ['%2e%2e%2f'] }),
    JSON.stringify({ ...attempt, objectNames: [null] }),
    JSON.stringify({ ...attempt, objectNames: [] }),
    JSON.stringify(createPhotoSaveAttempt(6)),
  ]) {
    window.localStorage.setItem(key, entry);
    await assert.rejects(deleteAccountAndData(user), /unfinished photo uploads/);
    assert.equal(window.localStorage.getItem(key), entry);
    assert.equal(storage.deleteObject.mock.callCount(), 0);
    assert.deepEqual(fake.log, []);
  }
});

test('account deletion reads the journal after the upload lock is released', async () => {
  const key = photoSaveKey(user.uid);
  let deletion!: Promise<void>;
  await navigator.locks.request(key, async () => {
    deletion = deleteAccountAndData(user);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fake.log, []);
    interruptedUpload();
  });
  await deletion;
  assert.deepEqual(objectsFor(user.uid), []);
  assert.equal(window.localStorage.getItem(key), null);
  assert.equal(deleteAccount.mock.callCount(), 1);
});

test('a changed journal stops Auth deletion and is preserved for retry', async () => {
  seed();
  const key = photoSaveKey(user.uid);
  fake.beforeTransaction = () => {
    fake.beforeTransaction = undefined;
    interruptedUpload();
  };
  await assert.rejects(deleteAccountAndData(user), /account was kept/);
  assert.ok(window.localStorage.getItem(key));
  assert.equal(deleteAccount.mock.callCount(), 0);
  await deleteAccountAndData(user);
  assert.equal(window.localStorage.getItem(key), null);
  assert.deepEqual(objectsFor(user.uid), []);
});

test('unavailable browser storage stops account deletion before removing any data', async t => {
  seed();
  const { entry, key } = interruptedUpload();
  const read = t.mock.method(window.Storage.prototype, 'getItem', () => {
    throw new Error('Storage disabled');
  });
  await assert.rejects(deleteAccountAndData(user), /Enable site storage/);
  read.mock.restore();
  assert.equal(window.localStorage.getItem(key), entry);
  assert.deepEqual(fake.log, []);
});

test('a browser without Web Locks explains how to retry without racing an upload', async t => {
  const { entry, key } = interruptedUpload();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  t.after(() => { Object.defineProperty(globalThis, 'navigator', original); });
  await assert.rejects(deleteAccountAndData(user), /Update this browser/);
  assert.equal(window.localStorage.getItem(key), entry);
  assert.deepEqual(fake.log, []);
});
