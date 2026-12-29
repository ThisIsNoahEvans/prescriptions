import './support/dom';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { LogDeliveryModal } from '../src/components/LogDeliveryModal';
import { LogPharmacyDeliveryModal } from '../src/components/LogPharmacyDeliveryModal';
import type { BatchDelivery } from '../src/services/deliveryBatch';
import type { DeliveryEvent } from '../src/services/deliveryLog';
import type { Prescription } from '../src/types';

const at = Timestamp.fromMillis(0);
const prescription = (id: string, name: string, packSize: number): Prescription => ({
  id, name, packSize, dailyDose: 1, startDate: at, startSupply: 0, supplyLog: [], createdAt: at,
});
const prescriptions = [
  prescription('c', 'Cetirizine', 30),
  prescription('a', 'Atorvastatin', 28),
  prescription('b', 'Bisoprolol', 56),
];

test('reviews only the selected items, then retries only unsaved ones with the same event', async (t) => {
  t.mock.method(console, 'error', () => {});
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  t.after(async () => { await act(async () => root.unmount()); });

  const writes: { id: string; event: DeliveryEvent }[] = [];
  const errors: string[] = [];
  const successes: BatchDelivery[][] = [];
  let failing = true;
  let isOpen = true;
  const render = () => act(async () => root.render(createElement(LogPharmacyDeliveryModal, {
    prescriptions,
    isOpen,
    onClose: () => { isOpen = false; },
    onSave: async (id: string, event: DeliveryEvent) => {
      writes.push({ id, event });
      if (id === 'b' && failing) throw new Error('offline');
    },
    onError: (message: string) => errors.push(message),
    onSuccess: (_message: string, saved: BatchDelivery[]) => successes.push(saved),
  })));

  const button = (text: string) => {
    const found = Array.from(document.querySelectorAll('button'))
      .find((element) => element.textContent === text);
    assert.ok(found, `button ${text}`);
    return found;
  };
  const click = (element: HTMLElement) => act(async () => element.click());
  const listed = (label: string) =>
    Array.from(document.querySelectorAll(`ul[aria-label="${label}"] li`), (li) => li.textContent);

  await render();
  assert.equal(button('Review').disabled, true);
  const boxes = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  await click(boxes()[0]); // Atorvastatin
  await click(boxes()[1]); // Bisoprolol
  const quantity = document.querySelector<HTMLInputElement>('input[aria-label="Quantity of Atorvastatin"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(quantity, '14');
    quantity.dispatchEvent(new window.Event('input', { bubbles: true }));
  });

  await click(button('Review'));
  assert.deepEqual(listed('To be saved'), ['Atorvastatin14 tablets', 'Bisoprolol56 tablets']);
  assert.equal(writes.length, 0);

  await click(button('Save 2 deliveries'));
  assert.deepEqual(writes.map(({ id }) => id), ['a', 'b']);
  assert.notEqual(writes[0].event.eventId, writes[1].event.eventId);
  assert.deepEqual(listed('Saved'), ['Atorvastatin14 tablets']);
  assert.deepEqual(listed('Not saved yet'), ['Bisoprolol56 tablets']);
  assert.match(errors[0], /Not saved: Bisoprolol\./);
  assert.equal(successes.length, 0);

  // Closing and reopening keeps the unsaved item and its event ID.
  isOpen = false;
  await render();
  isOpen = true;
  await render();
  failing = false;
  await click(button('Retry 1 delivery'));
  assert.deepEqual(writes.slice(2), [writes[1]]);
  assert.deepEqual(successes.map((saved) => saved.map((item) => item.prescriptionId)), [['a', 'b']]);
  assert.equal(isOpen, false);

  // The next collection starts empty.
  await render();
  isOpen = true;
  await render();
  assert.deepEqual(boxes().map((box) => box.checked), [false, false, false]);
});

function warnsBeforeLeaving() {
  const event = new window.Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

test('offline delivery waits for acknowledgement without resubmitting on reconnect', async (t) => {
  t.mock.getter(window.navigator, 'onLine', () => false);
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  t.after(async () => { await act(async () => root.unmount()); });
  let acknowledge!: () => void;
  const pending = new Promise<void>(resolve => { acknowledge = resolve; });
  const save = t.mock.fn(() => pending);
  const success = t.mock.fn();
  await act(async () => root.render(createElement(LogDeliveryModal, {
    prescription: prescriptions[0], isOpen: true, onSave: save,
    onClose: () => {}, onError: assert.fail, onSuccess: success,
  })));
  assert.equal(warnsBeforeLeaving(), false);
  const submit = document.querySelector<HTMLButtonElement>('button[type=submit]')!;
  await act(async () => submit.click());
  assert.match(document.body.textContent!, /offline.*Reconnect/);
  assert.equal(warnsBeforeLeaving(), true);
  assert.equal(submit.disabled, true);
  await act(async () => {
    window.dispatchEvent(new window.Event('online'));
    submit.click();
  });
  assert.match(document.body.textContent!, /Still saving/);
  assert.equal(success.mock.callCount(), 0);
  assert.equal(warnsBeforeLeaving(), true);
  await act(async () => acknowledge());
  assert.equal(success.mock.callCount(), 1);
  assert.equal(save.mock.callCount(), 1);
  assert.equal(warnsBeforeLeaving(), false);
  assert.doesNotMatch(document.body.textContent!, /Still saving/);
});

test('slow pharmacy save warns even after closing until the last write settles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  t.after(async () => { await act(async () => root.unmount()); });
  let fail!: (error: Error) => void;
  const pending = new Promise<void>((_, reject) => { fail = reject; });
  const error = t.mock.fn();
  const render = (isOpen: boolean) => root.render(createElement(LogPharmacyDeliveryModal, {
    prescriptions, isOpen, onClose: () => render(false),
    onSave: async (id: string) => { if (id === 'b') await pending; },
    onError: error, onSuccess: assert.fail,
  }));
  await act(async () => render(true));
  const boxes = document.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
  for (const box of [boxes[0], boxes[1]]) await act(async () => box.click());
  const click = (label: string) => act(async () =>
    Array.from(document.querySelectorAll('button')).find(b => b.textContent === label)!.click());
  await click('Review');
  await click('Save 2 deliveries');
  assert.equal(warnsBeforeLeaving(), true);
  assert.doesNotMatch(document.body.textContent!, /Keep this page open/);
  await act(async () => { t.mock.timers.tick(3000); });
  assert.match(document.body.textContent!, /Keep this page open/);
  await click('Close');
  assert.equal(warnsBeforeLeaving(), true);
  await act(async () => { window.dispatchEvent(new window.Event('offline')); });
  assert.match(document.body.textContent!, /offline/);
  await act(async () => fail(new Error('write failed')));
  assert.equal(error.mock.callCount(), 1);
  assert.equal(warnsBeforeLeaving(), false);
  assert.doesNotMatch(document.body.textContent!, /Keep this page open/);
});
