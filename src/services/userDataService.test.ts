import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';
import {
  ALICE,
  BOB,
  addDoc,
  addPhoto,
  addPrescription,
  captureConsole,
  docsFor,
  fake,
  leaksUrl,
  objectsFor,
  resetFake,
} from '../test/fakeFirebase';
import { deleteAccount } from './authService';
import {
  AuthAccountDeletionError,
  UserDataDeletionError,
  accountDeleteErrorMessage,
  deleteAccountAndData,
  deleteAllUserData,
} from './userDataService';

vi.mock('firebase/firestore', async () => (await import('../test/fakeFirebase')).firestore);
vi.mock('firebase/storage', async () => (await import('../test/fakeFirebase')).storage);
vi.mock('../firebase/config', async () => (await import('../test/fakeFirebase')).config);
vi.mock('./authService', () => ({
  deleteAccount: vi.fn(async () => {
    fake.log.push('auth:delete');
  }),
}));

const alice = { uid: ALICE } as User;

/** Synthetic account: photos, records, categories and settings for two users. */
function seedAccounts() {
  addPrescription(ALICE, 'rx-1', [addPhoto(ALICE, 'rx-1', 'a.jpg'), addPhoto(ALICE, 'rx-1', 'b.jpg')]);
  addPrescription(ALICE, 'rx-2', [addPhoto(ALICE, 'rx-2', 'c.jpg')]);
  addPrescription(ALICE, 'rx-3');
  addDoc(`users/${ALICE}/categories/cat-1`, { name: 'Synthetic category' });
  addDoc(`users/${ALICE}/settings/email`, { defaultEmailThresholds: [10, 5] });
  addDoc(`users/${ALICE}/settings/reminders`, { enabled: true });
  addPrescription(BOB, 'rx-1', [addPhoto(BOB, 'rx-1', 'a.jpg')]);
  addDoc(`users/${BOB}/settings/email`, { defaultEmailThresholds: [10] });
}

function expectBobUntouched() {
  expect(objectsFor(BOB)).toEqual([`prescriptions/${BOB}/rx-1/a.jpg`]);
  expect(docsFor(BOB)).toEqual([`users/${BOB}/prescriptions/rx-1`, `users/${BOB}/settings/email`]);
}

beforeEach(() => {
  resetFake();
});

describe('deleteAllUserData', () => {
  it('removes every photo, record, category and settings document', async () => {
    seedAccounts();

    await expect(deleteAllUserData(ALICE)).resolves.toEqual({
      prescriptions: 3,
      categories: 1,
      settings: 2,
      photosDeleted: 3,
      photosSkipped: 0,
    });

    expect(objectsFor(ALICE)).toEqual([]);
    expect(docsFor(ALICE)).toEqual([]);
    expectBobUntouched();
  });

  it('deletes every photo before any Firestore document', async () => {
    seedAccounts();
    await deleteAllUserData(ALICE);
    const firstRecord = fake.log.findIndex((entry) => entry.startsWith('firestore:'));
    const lastPhoto = fake.log.map((entry) => entry.startsWith('storage:')).lastIndexOf(true);
    expect(lastPhoto).toBeLessThan(firstRecord);
  });

  it('never deletes another user’s photo that a record points at', async () => {
    seedAccounts();
    const path = `users/${ALICE}/prescriptions/rx-3`;
    const bobsUrl = addPhoto(BOB, 'rx-1', 'a.jpg');
    fake.docs.set(path, { photoUrls: [bobsUrl] });

    const result = await deleteAllUserData(ALICE);

    expect(result.photosSkipped).toBe(1);
    expect(docsFor(ALICE)).toEqual([]);
    expectBobUntouched();
  });

  it('keeps all Firestore data when a photo cannot be deleted, then a retry finishes', async () => {
    seedAccounts();
    fake.failingObjects.set(`prescriptions/${ALICE}/rx-2/c.jpg`, 'storage/retry-limit-exceeded');
    const before = docsFor(ALICE);

    const error = await deleteAllUserData(ALICE).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UserDataDeletionError);
    expect((error as UserDataDeletionError).stage).toBe('photos');
    expect(docsFor(ALICE)).toEqual(before);
    expect(objectsFor(ALICE)).toEqual([`prescriptions/${ALICE}/rx-2/c.jpg`]);

    fake.failingObjects.clear();
    await deleteAllUserData(ALICE);
    expect(objectsFor(ALICE)).toEqual([]);
    expect(docsFor(ALICE)).toEqual([]);
    expectBobUntouched();
  });

  it('can be retried after it is interrupted part way through the records', async () => {
    seedAccounts();
    fake.failingDocs.add(`users/${ALICE}/prescriptions/rx-2`);

    const error = await deleteAllUserData(ALICE).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UserDataDeletionError);
    expect((error as UserDataDeletionError).stage).toBe('records');
    // Photos are already gone; the record that failed still lists them.
    expect(objectsFor(ALICE)).toEqual([]);
    expect(docsFor(ALICE)).toContain(`users/${ALICE}/prescriptions/rx-2`);

    fake.failingDocs.clear();
    await deleteAllUserData(ALICE);
    expect(docsFor(ALICE)).toEqual([]);
    expectBobUntouched();
  });

  it('reports data written by another device during the delete', async () => {
    seedAccounts();
    fake.beforeTransaction = () => {
      addDoc(`users/${ALICE}/categories/late`, { name: 'Late' });
      fake.beforeTransaction = undefined;
    };

    const error = await deleteAllUserData(ALICE).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UserDataDeletionError);
    expect((error as UserDataDeletionError).code).toBe('data-remaining');
    await deleteAllUserData(ALICE);
    expect(docsFor(ALICE)).toEqual([]);
  });

  it('succeeds on an account that is already empty', async () => {
    await expect(deleteAllUserData(ALICE)).resolves.toMatchObject({ prescriptions: 0, settings: 0 });
  });
});

describe('deleteAccountAndData', () => {
  it('deletes the Auth account last', async () => {
    seedAccounts();
    await deleteAccountAndData(alice);
    expect(fake.log[fake.log.length - 1]).toBe('auth:delete');
    expect(docsFor(ALICE)).toEqual([]);
    expect(objectsFor(ALICE)).toEqual([]);
  });

  it('keeps the Auth account when the data delete fails', async () => {
    seedAccounts();
    fake.failingObjects.set(`prescriptions/${ALICE}/rx-1/a.jpg`, 'storage/unknown');

    const error = await deleteAccountAndData(alice).catch((caught: unknown) => caught);

    expect(deleteAccount).not.toHaveBeenCalled();
    expect(accountDeleteErrorMessage(error)).toBe(
      "Some photos couldn't be deleted, so your prescriptions, settings and account were kept. Please try again."
    );
  });

  it('can be retried after the Auth delete fails', async () => {
    seedAccounts();
    vi.mocked(deleteAccount).mockRejectedValueOnce(
      Object.assign(new Error('synthetic'), { code: 'auth/requires-recent-login' })
    );

    const error = await deleteAccountAndData(alice).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AuthAccountDeletionError);
    expect(accountDeleteErrorMessage(error)).toMatch(/data was deleted, but your sign-in expired/);
    expect(docsFor(ALICE)).toEqual([]);

    await deleteAccountAndData(alice);
    expect(deleteAccount).toHaveBeenCalledTimes(2);
  });

  it('never logs download URLs or tokens', async () => {
    const lines = captureConsole();
    seedAccounts();
    fake.docs.set(`users/${ALICE}/prescriptions/rx-3`, { photoUrls: [addPhoto(BOB, 'rx-1', 'x.jpg')] });
    fake.failingObjects.set(`prescriptions/${ALICE}/rx-1/a.jpg`, 'storage/unauthorized');

    const error = await deleteAccountAndData(alice).catch((caught: unknown) => caught);

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.filter(leaksUrl)).toEqual([]);
    expect(leaksUrl(accountDeleteErrorMessage(error))).toBe(false);
    expect(leaksUrl((error as Error).message)).toBe(false);
  });
});
