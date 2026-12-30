import './support/dom.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { getPrescriptionPhotoSizeError } from '../src/utils/prescriptionPhoto';

const sizeMessage = 'Photo must be smaller than 5 MiB.';

function photo(size: number) {
  return new File([new Uint8Array(size)], 'photo.png', { type: 'image/png' });
}

test('the client photo size limit is exclusive', () => {
  assert.equal(getPrescriptionPhotoSizeError(photo(5_242_879)), null);
  assert.equal(getPrescriptionPhotoSizeError(photo(5_242_880)), sizeMessage);
  assert.equal(getPrescriptionPhotoSizeError(photo(5_242_881)), sizeMessage);
});

test('oversized photos stop form submission and direct upload before any writes', async (t) => {
  const addPrescription = t.mock.fn(async () => 'prescription-id');
  const getFirebaseStorage = t.mock.fn(() => assert.fail('Storage should not be initialized'));
  t.mock.module('../src/firebase/config.ts', { exports: { getFirebaseStorage, getFirebaseDb: () => {} } });
  t.mock.module('../src/services/prescriptionService.ts', { exports: { addPrescription } });
  t.mock.module('../src/services/userSettingsService.ts', {
    exports: { MAX_EMAIL_THRESHOLDS: 10, getUserSettings: async () => ({}) },
  });
  t.mock.module('../src/services/categoryService.ts', {
    exports: { subscribeToCategories: () => () => {}, addCategory: () => {} },
  });
  const { AddPrescriptionForm } = await import('../src/components/AddPrescriptionForm');
  const { uploadPrescriptionPhoto } = await import('../src/services/storageService');
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  t.after(async () => {
    await act(() => root.unmount());
    host.remove();
  });

  const onError = t.mock.fn();
  await act(async () => root.render(createElement(AddPrescriptionForm, {
    userId: 'demo-user', onError, onSuccess: () => {}, onClose: () => {}, onPrescriptionAdded: () => {},
  })));
  const form = document.querySelector('form')!;
  const fileInput = form.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(() => {
    for (const [placeholder, value] of [['e.g., Atorvastatin', 'Test prescription'], ['e.g., 30', '30']]) {
      const input = form.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)!;
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    }
  });

  for (const size of [5_242_880, 5_242_881]) {
    const file = photo(size);
    await act(() => {
      Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
      fileInput.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    assert.equal(form.querySelector('[role="alert"]')?.textContent, sizeMessage);
    await act(async () => form.requestSubmit());
    const calls = onError.mock.calls;
    assert.deepEqual(calls[calls.length - 1]?.arguments, [sizeMessage]);
    assert.equal(addPrescription.mock.callCount(), 0);
    await assert.rejects(uploadPrescriptionPhoto('demo-user', 'prescription-id', file), { message: sizeMessage });
    assert.equal(getFirebaseStorage.mock.callCount(), 0);
  }

  const discard = [...form.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Discard rejected selection');
  assert.ok(discard);
  await act(() => discard.click());
  assert.equal(form.querySelector('[role="alert"]'), null);
  await act(async () => form.requestSubmit());
  assert.equal(addPrescription.mock.callCount(), 1);
  assert.equal(getFirebaseStorage.mock.callCount(), 0);
});
