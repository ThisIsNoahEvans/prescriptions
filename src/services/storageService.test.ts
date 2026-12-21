import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALICE,
  BOB,
  BUCKET,
  addPhoto,
  captureConsole,
  downloadUrl,
  fake,
  leaksUrl,
  objectsFor,
  resetFake,
  storage as fakeStorage,
} from '../test/fakeFirebase';
import {
  PhotoCleanupError,
  PhotoOwnershipError,
  deletePrescriptionPhoto,
  deletePrescriptionPhotos,
  resolveOwnedPhotoPath,
} from './storageService';

vi.mock('firebase/storage', async () => (await import('../test/fakeFirebase')).storage);
vi.mock('../firebase/config', async () => (await import('../test/fakeFirebase')).config);

const owner = { userId: ALICE, prescriptionId: 'rx-1' };

beforeEach(() => {
  resetFake();
});

describe('resolveOwnedPhotoPath', () => {
  it('reads the object path from the URL path, ignoring the query and token', () => {
    const url = downloadUrl(`prescriptions/${ALICE}/rx-1/1700000000000_pack photo (1).jpg`);
    expect(url).toContain('?alt=media&token=');
    expect(resolveOwnedPhotoPath(url, owner, BUCKET)).toBe(
      `prescriptions/${ALICE}/rx-1/1700000000000_pack photo (1).jpg`
    );
  });

  it.each([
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
  ])('rejects %s', (_label, value) => {
    expect(() => resolveOwnedPhotoPath(value, owner, BUCKET)).toThrow(PhotoOwnershipError);
  });

  it('never repeats the URL or token in the rejection', () => {
    const url = downloadUrl(`prescriptions/${BOB}/rx-1/a.jpg`);
    try {
      resolveOwnedPhotoPath(url, owner, BUCKET);
      expect.unreachable();
    } catch (error) {
      expect(leaksUrl(String((error as Error).message))).toBe(false);
    }
  });
});

describe('deletePrescriptionPhoto', () => {
  it('deletes the owned object through an SDK reference', async () => {
    const url = addPhoto(ALICE, 'rx-1', 'a.jpg');
    await deletePrescriptionPhoto(url, owner);
    expect(fakeStorage.deleteObject).toHaveBeenCalledWith({ fullPath: `prescriptions/${ALICE}/rx-1/a.jpg` });
    expect(objectsFor(ALICE)).toEqual([]);
  });

  it('refuses another user’s object without calling Storage', async () => {
    const url = addPhoto(BOB, 'rx-1', 'a.jpg');
    await expect(deletePrescriptionPhoto(url, owner)).rejects.toBeInstanceOf(PhotoOwnershipError);
    expect(fakeStorage.deleteObject).not.toHaveBeenCalled();
    expect(objectsFor(BOB)).toEqual([`prescriptions/${BOB}/rx-1/a.jpg`]);
  });

  it('treats an object that is already gone as deleted, so retries are safe', async () => {
    const url = downloadUrl(`prescriptions/${ALICE}/rx-1/gone.jpg`);
    await expect(deletePrescriptionPhoto(url, owner)).resolves.toBeUndefined();
  });

  it('surfaces other Storage failures with only their code', async () => {
    const url = addPhoto(ALICE, 'rx-1', 'a.jpg');
    fake.failingObjects.set(`prescriptions/${ALICE}/rx-1/a.jpg`, 'storage/retry-limit-exceeded');
    const error = await deletePrescriptionPhoto(url, owner).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PhotoCleanupError);
    expect((error as PhotoCleanupError).code).toBe('storage/retry-limit-exceeded');
    expect(leaksUrl((error as Error).message)).toBe(false);
    expect(objectsFor(ALICE)).toHaveLength(1);
  });
});

describe('deletePrescriptionPhotos', () => {
  it('deletes each owned photo once and skips references it does not own', async () => {
    const mine = addPhoto(ALICE, 'rx-1', 'a.jpg');
    const mineToo = addPhoto(ALICE, 'rx-1', 'b.jpg');
    const bobs = addPhoto(BOB, 'rx-1', 'a.jpg');
    const otherRecord = addPhoto(ALICE, 'rx-2', 'a.jpg');

    const result = await deletePrescriptionPhotos(owner, [mine, mine, mineToo, bobs, otherRecord, 42]);

    expect(result).toEqual({ deleted: 2, skipped: 3 });
    expect(objectsFor(ALICE)).toEqual([`prescriptions/${ALICE}/rx-2/a.jpg`]);
    expect(objectsFor(BOB)).toEqual([`prescriptions/${BOB}/rx-1/a.jpg`]);
  });

  it('accepts a missing photo list', async () => {
    await expect(deletePrescriptionPhotos(owner, undefined)).resolves.toEqual({ deleted: 0, skipped: 0 });
  });

  it('tries every photo, then reports how many failed so the caller can keep the record', async () => {
    const ok = addPhoto(ALICE, 'rx-1', 'ok.jpg');
    const bad = addPhoto(ALICE, 'rx-1', 'bad.jpg');
    fake.failingObjects.set(`prescriptions/${ALICE}/rx-1/bad.jpg`, 'storage/unknown');

    const error = await deletePrescriptionPhotos(owner, [ok, bad]).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PhotoCleanupError);
    expect((error as PhotoCleanupError).failed).toBe(1);
    expect(objectsFor(ALICE)).toEqual([`prescriptions/${ALICE}/rx-1/bad.jpg`]);

    // Retry once the failure clears: the already-deleted photo is not an error.
    fake.failingObjects.clear();
    await expect(deletePrescriptionPhotos(owner, [ok, bad])).resolves.toEqual({ deleted: 2, skipped: 0 });
    expect(objectsFor(ALICE)).toEqual([]);
  });

  it('never logs download URLs or tokens', async () => {
    const lines = captureConsole();
    const bad = addPhoto(ALICE, 'rx-1', 'bad.jpg');
    const bobs = addPhoto(BOB, 'rx-1', 'a.jpg');
    fake.failingObjects.set(`prescriptions/${ALICE}/rx-1/bad.jpg`, 'storage/unauthorized');

    await deletePrescriptionPhotos(owner, [bad, bobs]).catch(() => undefined);

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.filter(leaksUrl)).toEqual([]);
    expect(lines.join('\n')).toContain('storage/unauthorized');
  });
});
