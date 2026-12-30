import './support/dom.ts';
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { collection, connectFirestoreEmulator, getDocsFromServer, getFirestore } from 'firebase/firestore';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

test('Add Prescription caps reminder days for Enter and Add and saves ten after a replacement', { timeout: 15_000 }, async (t) => {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:18551');
  const userId = crypto.randomUUID();
  const app = initializeApp({ projectId: 'demo-delivery' }, userId);
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 18551, { mockUserToken: { sub: userId, email_verified: true } });
  mock.module('../src/firebase/config.ts', {
    namedExports: {
      getFirebaseDb: () => db,
      getFirebaseStorage: () => assert.fail('No photos were selected'),
    },
  });
  const settings = await import('../src/services/userSettingsService.ts');
  mock.module('../src/services/userSettingsService.ts', {
    namedExports: { ...settings, getUserSettings: async () => ({ defaultEmailThresholds: [10] }) },
  });

  const { AddPrescriptionForm } = await import('../src/components/AddPrescriptionForm.tsx');
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const errors: string[] = [];
  let notifySaved!: (error?: string) => void;
  const saved = new Promise<string | undefined>((resolve) => { notifySaved = resolve; });
  let submitting = false;
  const message = 'You can set up to 10 reminder thresholds. Remove one first.';

  function input(placeholder: string) {
    const field = document.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
    assert.ok(field);
    return field;
  }

  function type(field: HTMLInputElement, value: string) {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  }

  function enter(field: HTMLInputElement) {
    const event = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  }

  const count = () => document.querySelectorAll('button[aria-label$="days threshold"]').length;

  try {
    await act(() => root.render(createElement(AddPrescriptionForm, {
      userId,
      onPrescriptionAdded: notifySaved,
      onClose: () => {},
      onError: (message) => {
        errors.push(message);
        if (submitting) notifySaved(message);
      },
      onSuccess: () => {},
    })));
    assert.equal(count(), 1);

    const field = input('Days (e.g., 10)');
    const label = [...document.querySelectorAll('label')].find(
      (candidate) => candidate.textContent?.trim() === 'Email Reminder Thresholds (Optional)',
    );
    assert.ok(label);
    assert.equal(label.control, field);
    assert.deepEqual(Array.from(field.labels ?? []), [label]);
    const onFieldClick = mock.fn();
    field.addEventListener('click', onFieldClick);
    label.click();
    assert.equal(onFieldClick.mock.callCount(), 1);
    field.removeEventListener('click', onFieldClick);

    const add = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Add');
    assert.ok(add);
    for (let day = 1; day < 10; day++) {
      await act(() => type(field, String(day)));
      await act(() => enter(field));
    }
    assert.equal(count(), 10);
    assert.deepEqual(errors, []);

    await act(() => type(field, '11'));
    await act(() => enter(field));
    assert.equal(count(), 10);
    await act(() => add.click());
    assert.equal(count(), 10);
    assert.deepEqual(errors, [message, message]);

    const remove = document.querySelector<HTMLButtonElement>('button[aria-label="Remove 10 days threshold"]');
    assert.ok(remove);
    await act(() => remove.click());
    assert.equal(count(), 9);
    await act(() => add.click());
    assert.equal(count(), 10);
    assert.equal(field.value, '');
    assert.deepEqual(errors, [message, message]);

    await act(() => type(input('e.g., Atorvastatin'), 'Test Prescription'));
    await act(() => type(input('e.g., 30'), '30'));
    const form = document.querySelector('form');
    assert.ok(form);
    submitting = true;
    await act(async () => {
      form.requestSubmit();
      assert.equal(await saved, undefined);
    });
    const prescriptions = await getDocsFromServer(collection(db, 'users', userId, 'prescriptions'));
    assert.equal(prescriptions.size, 1);
    assert.deepEqual(prescriptions.docs[0].get('emailThresholds'), [11, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  } finally {
    await act(() => root.unmount());
  }
});
