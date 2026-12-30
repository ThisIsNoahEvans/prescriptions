import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { JSDOM } from 'jsdom';

test('photo saves recover partial uploads, ambiguous writes and failed cleanup', async (t) => {
  const dom = new JSDOM('', { url: 'https://example.test' });
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: { request: async (_key: string, action: () => Promise<unknown>) => action() } },
  });
  t.after(() => {
    if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
    else Reflect.deleteProperty(globalThis, 'window');
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else Reflect.deleteProperty(globalThis, 'navigator');
    dom.window.close();
  });

  const missing = Object.assign(new Error('missing'), { code: 'storage/object-not-found' });
  const failure = new Error('Synthetic failure with a fake download token');
  const objects = new Map<string, string>();
  const records = new Map<string, string[]>();
  const logs = t.mock.method(console, 'error', () => {});
  const addPrescription = t.mock.fn(async (_userId: string, _draft: unknown, id: string) => {
    if (!records.has(id)) records.set(id, []);
    return id;
  });
  let failUpload = true;
  let failDelete = true;
  let failWrite: 'before' | 'after' | null = null;
  t.mock.module('../src/firebase/config.ts', { exports: { getFirebaseDb: () => null, getFirebaseStorage: () => null } });
  t.mock.module('../src/services/prescriptionService.ts', { exports: { addPrescription } });
  t.mock.module('../src/services/storageService.ts', {
    exports: {
      uploadPrescriptionPhoto: async (_userId: string, _id: string, _file: File, objectName: string) => {
        if (failUpload && objectName === attempt.objectNames[1]) throw failure;
        const url = `https://example.test/${objectName}?token=synthetic`;
        objects.set(objectName, url);
        return url;
      },
    },
  });
  t.mock.module('firebase/storage', {
    exports: {
      ref: (_storage: unknown, path: string) => path.split('/').pop()!,
      getDownloadURL: async (path: string) => {
        const url = objects.get(path);
        if (!url) throw missing;
        return url;
      },
      deleteObject: async (path: string) => {
        if (failDelete) throw failure;
        if (!objects.delete(path)) throw missing;
      },
    },
  });
  t.mock.module('firebase/firestore', {
    exports: {
      doc: (_db: unknown, _users: string, _userId: string, _collection: string, id: string) => id,
      runTransaction: async (_db: unknown, action: (transaction: unknown) => Promise<boolean>) => action({
        get: async (id: string) => ({ exists: () => records.has(id), get: () => records.get(id) }),
        update: (id: string, update: { photoUrls: string[] }) => {
          if (failWrite === 'before') throw failure;
          records.set(id, update.photoUrls);
          if (failWrite === 'after') throw failure;
        },
      }),
    },
  });

  const { createPhotoSaveAttempt, savePrescriptionWithPhotos } = await import('../src/services/prescriptionPhotoSave');
  const draft = { name: 'Test tablets', packSize: 28, dailyDose: 1, startSupply: 0, startDate: Timestamp.now() };
  const attempt = createPhotoSaveAttempt(2);
  const files = ['first', 'second'].map((name) => new File(['image'], name, { type: 'image/png' }));
  const save = () => savePrescriptionWithPhotos('test-user', draft, attempt, files);
  const recover = () => savePrescriptionWithPhotos('test-user', draft, null, []);
  const linked = () => records.get(attempt.id);

  assert.equal(await save(), 'retry');
  assert.deepEqual(linked(), [objects.get(attempt.objectNames[0])]);
  assert.equal(records.size, 1);
  assert.doesNotMatch(JSON.stringify(logs.mock.calls.map((call) => call.arguments)), /token|https/);
  assert.doesNotMatch(JSON.stringify(dom.window.localStorage), /token|https/);

  failUpload = false;
  failWrite = 'before';
  await assert.rejects(save(), failure);
  assert.deepEqual(linked(), [objects.get(attempt.objectNames[0])]);
  assert.equal(objects.size, 2);

  failWrite = 'after';
  await assert.rejects(save(), failure);
  assert.deepEqual(linked(), [...objects.values()]);
  assert.equal(await save(), 'saved');
  assert.equal(records.size, 1);
  assert.equal(addPrescription.mock.callCount(), 1);
  assert.equal(dom.window.localStorage.length, 0);

  // An interrupted save whose record was removed must retain cleanup state
  // across invocations until all known objects are gone.
  dom.window.localStorage.setItem('prescriptions:photo-save:test-user', JSON.stringify(attempt));
  records.delete(attempt.id);
  await assert.rejects(recover(), failure);
  assert.equal(dom.window.localStorage.length, 1);
  failDelete = false;
  assert.equal(await recover(), 'recovered');
  assert.equal(objects.size, 0);
  assert.equal(dom.window.localStorage.length, 0);
  assert.equal(addPrescription.mock.callCount(), 1);

  // Even recovery of an absent record must not turn untrusted paths into SDK refs.
  const key = 'prescriptions:photo-save:test-user';
  const tampered = JSON.stringify({ ...attempt, objectNames: ['../another-folder'] });
  dom.window.localStorage.setItem(key, tampered);
  await assert.rejects(recover(), /Invalid photo recovery entry/);
  assert.equal(dom.window.localStorage.getItem(key), tampered);
});
