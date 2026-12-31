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

test('photo picker and remove controls expose native buttons with visible keyboard focus', async (t) => {
  const { PhotoUpload } = await import('../src/components/PhotoUpload');
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  t.after(async () => {
    await act(() => root.unmount());
    host.remove();
  });

  const onPhotosChange = t.mock.fn();
  const onSizeErrorChange = t.mock.fn();
  const render = (disabled = false) => act(() => root.render(createElement(PhotoUpload, {
    onPhotosChange, onSizeErrorChange, disabled,
  })));
  await render();

  const picker = host.querySelector('button')!;
  const input = host.querySelector('input')!;
  assert.match(picker.textContent ?? '', /Add Photos/);
  assert.equal(picker.type, 'button');
  assert.ok(picker.classList.contains('focus-visible:outline'));
  picker.focus();
  assert.equal(document.activeElement, picker);

  const file = new window.File(['photo'], 'photo.png', { type: 'image/png' });
  const previewLoaded = new Promise<void>((resolve) => {
    globalThis.FileReader = class extends window.FileReader {
      constructor() {
        super();
        this.addEventListener('loadend', () => resolve(), { once: true });
      }
    };
  });
  t.after(() => Reflect.deleteProperty(globalThis, 'FileReader'));
  const openPicker = t.mock.method(input, 'click', () => {
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  await act(async () => {
    picker.click();
    await previewLoaded;
  });
  assert.equal(openPicker.mock.callCount(), 1);
  assert.deepEqual(onPhotosChange.mock.calls[0]?.arguments, [[file]]);
  assert.ok(host.querySelector('img[alt="Preview 1"]'));

  const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove photo"]')!;
  assert.ok(remove.classList.contains('focus:opacity-100'));
  remove.focus();
  assert.equal(document.activeElement, remove);
  await act(() => remove.click());
  assert.deepEqual(onPhotosChange.mock.calls[1]?.arguments, [[]]);
  assert.equal(host.querySelector('img'), null);

  await render(true);
  assert.equal(picker.disabled, true);
  picker.click();
  assert.equal(openPicker.mock.callCount(), 1);
});

for (const overlappingSelections of [false, true]) {
  test(overlappingSelections ? 'previews from overlapping selections stay associated with their files' : 'removing a preview after reverse reads removes its file', async (t) => {
    const { PhotoUpload } = await import('../src/components/PhotoUpload');
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    t.after(async () => {
      await act(() => root.unmount());
      host.remove();
      Reflect.deleteProperty(globalThis, 'FileReader');
    });

    const first = new window.File(['first'], 'photo.png', { type: 'image/png' });
    const second = new window.File(['second'], 'photo.png', { type: 'image/png' });
    const readers = new Map<File, FileReader>();
    globalThis.FileReader = class extends window.FileReader {
      override readAsDataURL(file: File) {
        readers.set(file, this);
      }
    };
    const completeRead = (file: File, preview: string) => act(() => {
      const reader = readers.get(file);
      assert.ok(reader);
      Object.defineProperty(reader, 'result', { value: preview });
      reader.dispatchEvent(new window.Event('load'));
    });
    let filesForSubmission: File[] = [];
    await act(() => root.render(createElement(PhotoUpload, {
      onPhotosChange: (files) => { filesForSubmission = files; },
      onSizeErrorChange: () => {},
    })));
    const input = host.querySelector('input')!;
    const select = (files: File[]) => act(() => {
      Object.defineProperty(input, 'files', { configurable: true, value: files });
      input.dispatchEvent(new window.Event('change', { bubbles: true }));
    });

    if (overlappingSelections) {
      await select([first]);
      await select([second]);
    } else {
      await select([first, second]);
    }
    assert.equal(filesForSubmission.length, 2);
    assert.equal(filesForSubmission[0], first);
    assert.equal(filesForSubmission[1], second);

    const firstPreview = 'data:image/png;base64,Zmlyc3Q=';
    const secondPreview = 'data:image/png;base64,c2Vjb25k';
    await completeRead(second, secondPreview);
    await completeRead(first, firstPreview);
    assert.deepEqual([...host.querySelectorAll('img')].map((image) => image.src), [firstPreview, secondPreview]);

    const secondImage = host.querySelector(`img[src="${secondPreview}"]`);
    assert.ok(secondImage);
    const remove = secondImage.parentElement?.querySelector('button');
    assert.ok(remove);
    await act(() => remove.click());

    assert.equal(filesForSubmission.length, 1);
    assert.equal(filesForSubmission[0], first);
    assert.deepEqual([...host.querySelectorAll('img')].map((image) => image.src), [firstPreview]);
  });
}

test('a failed photo preview identifies the file and can be removed to free its slot', async (t) => {
  const { PhotoUpload } = await import('../src/components/PhotoUpload');
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  t.after(async () => {
    await act(() => root.unmount());
    host.remove();
    Reflect.deleteProperty(globalThis, 'FileReader');
  });

  const good = new window.File(['good'], 'good.png', { type: 'image/png' });
  const failed = new window.File(['failed'], 'failed.png', { type: 'image/png' });
  const readers = new Map<File, FileReader>();
  globalThis.FileReader = class extends window.FileReader {
    override readAsDataURL(file: File) {
      readers.set(file, this);
    }
  };
  const onPhotosChange = t.mock.fn();
  await act(() => root.render(createElement(PhotoUpload, {
    maxPhotos: 2, onPhotosChange, onSizeErrorChange: () => {},
  })));
  const input = host.querySelector('input')!;
  await act(() => {
    Object.defineProperty(input, 'files', { value: [good, failed] });
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  assert.match(host.textContent ?? '', /Maximum 2 photos reached/);

  await act(() => {
    readers.get(failed)!.dispatchEvent(new window.Event('error'));
    const reader = readers.get(good)!;
    Object.defineProperty(reader, 'result', { value: 'data:image/png;base64,Z29vZA==' });
    reader.dispatchEvent(new window.Event('load'));
  });
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /failed\.png/);
  assert.ok(host.querySelector('img[alt="Preview 1"]'));

  const removeFailed = host.querySelector<HTMLButtonElement>('button[aria-label="Remove photo failed.png"]');
  assert.ok(removeFailed);
  await act(() => removeFailed.click());
  assert.deepEqual(onPhotosChange.mock.calls[onPhotosChange.mock.callCount() - 1]?.arguments, [[good]]);
  assert.equal(host.querySelector('[role="alert"]'), null);
  assert.match(host.textContent ?? '', /Add Photos \(1 slot remaining\)/);
  assert.ok(host.querySelector('img[alt="Preview 1"]'));

  const removeGood = host.querySelector<HTMLButtonElement>('button[aria-label="Remove photo"]')!;
  await act(() => removeGood.click());
  assert.deepEqual(onPhotosChange.mock.calls[onPhotosChange.mock.callCount() - 1]?.arguments, [[]]);
});
