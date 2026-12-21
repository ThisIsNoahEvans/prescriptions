import { beforeEach, describe, expect, it, vi } from 'vitest';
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
import {
  PrescriptionChangedError,
  deletePrescription,
  prescriptionDeleteErrorMessage,
} from './prescriptionService';
import { PhotoCleanupError } from './storageService';

vi.mock('firebase/firestore', async () => (await import('../test/fakeFirebase')).firestore);
vi.mock('firebase/storage', async () => (await import('../test/fakeFirebase')).storage);
vi.mock('../firebase/config', async () => (await import('../test/fakeFirebase')).config);

beforeEach(() => {
  resetFake();
});

describe('deletePrescription', () => {
  it('deletes the record’s photos before the record and leaves everything else alone', async () => {
    const photos = [addPhoto(ALICE, 'rx-1', 'a.jpg'), addPhoto(ALICE, 'rx-1', 'b.jpg')];
    addPrescription(ALICE, 'rx-1', photos);
    addPrescription(ALICE, 'rx-2', [addPhoto(ALICE, 'rx-2', 'c.jpg')]);
    addDoc(`users/${ALICE}/settings/email`, { defaultEmailThresholds: [10] });
    addPrescription(BOB, 'rx-1', [addPhoto(BOB, 'rx-1', 'a.jpg')]);

    await expect(deletePrescription(ALICE, 'rx-1')).resolves.toEqual({ deleted: 2, skipped: 0 });

    expect(objectsFor(ALICE)).toEqual([`prescriptions/${ALICE}/rx-2/c.jpg`]);
    expect(docsFor(ALICE)).toEqual([`users/${ALICE}/prescriptions/rx-2`, `users/${ALICE}/settings/email`]);
    expect(objectsFor(BOB)).toHaveLength(1);
    expect(docsFor(BOB)).toHaveLength(1);
    expect(fake.log[fake.log.length - 1]).toBe(`firestore:delete:users/${ALICE}/prescriptions/rx-1`);
    expect(fake.log.slice(0, 2).every((entry) => entry.startsWith('storage:delete:'))).toBe(true);
  });

  it('never deletes another user’s photo that a record points at', async () => {
    const bobs = addPhoto(BOB, 'rx-1', 'a.jpg');
    addPrescription(ALICE, 'rx-1', [bobs]);

    await expect(deletePrescription(ALICE, 'rx-1')).resolves.toEqual({ deleted: 0, skipped: 1 });

    expect(objectsFor(BOB)).toEqual([`prescriptions/${BOB}/rx-1/a.jpg`]);
    expect(docsFor(ALICE)).toEqual([]);
  });

  it('keeps the record and its references when a photo delete fails, and a retry finishes the job', async () => {
    const photos = [addPhoto(ALICE, 'rx-1', 'ok.jpg'), addPhoto(ALICE, 'rx-1', 'bad.jpg')];
    addPrescription(ALICE, 'rx-1', photos);
    fake.failingObjects.set(`prescriptions/${ALICE}/rx-1/bad.jpg`, 'storage/retry-limit-exceeded');

    const error = await deletePrescription(ALICE, 'rx-1').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PhotoCleanupError);
    expect(prescriptionDeleteErrorMessage(error)).toBe(
      "Couldn't delete 1 of its photos, so the prescription was kept. Please try again."
    );
    expect(fake.docs.get(`users/${ALICE}/prescriptions/rx-1`)?.photoUrls).toEqual(photos);

    fake.failingObjects.clear();
    await deletePrescription(ALICE, 'rx-1');
    expect(objectsFor(ALICE)).toEqual([]);
    expect(docsFor(ALICE)).toEqual([]);
  });

  it('keeps the record when a photo was attached while it was being deleted', async () => {
    addPrescription(ALICE, 'rx-1', [addPhoto(ALICE, 'rx-1', 'a.jpg')]);
    fake.beforeTransaction = () => {
      const path = `users/${ALICE}/prescriptions/rx-1`;
      const late = addPhoto(ALICE, 'rx-1', 'late.jpg');
      fake.docs.set(path, { ...fake.docs.get(path), photoUrls: [late] });
      fake.beforeTransaction = undefined;
    };

    const error = await deletePrescription(ALICE, 'rx-1').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PrescriptionChangedError);
    expect(docsFor(ALICE)).toEqual([`users/${ALICE}/prescriptions/rx-1`]);
    expect(objectsFor(ALICE)).toEqual([`prescriptions/${ALICE}/rx-1/late.jpg`]);

    await deletePrescription(ALICE, 'rx-1');
    expect(objectsFor(ALICE)).toEqual([]);
    expect(docsFor(ALICE)).toEqual([]);
  });

  it('is a no-op for a record that is already gone', async () => {
    await expect(deletePrescription(ALICE, 'missing')).resolves.toEqual({ deleted: 0, skipped: 0 });
  });

  it('never logs download URLs or tokens', async () => {
    const lines = captureConsole();
    addPrescription(ALICE, 'rx-1', [addPhoto(ALICE, 'rx-1', 'bad.jpg'), addPhoto(BOB, 'rx-1', 'a.jpg')]);
    fake.failingObjects.set(`prescriptions/${ALICE}/rx-1/bad.jpg`, 'storage/unauthorized');

    const error = await deletePrescription(ALICE, 'rx-1').catch((caught: unknown) => caught);

    expect(lines.filter(leaksUrl)).toEqual([]);
    expect(leaksUrl(prescriptionDeleteErrorMessage(error))).toBe(false);
  });
});
