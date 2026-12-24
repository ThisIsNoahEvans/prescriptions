import './support/dom';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LogDeliveryModal } from '../src/components/LogDeliveryModal';
import { DeliveryLogsModal } from '../src/components/DeliveryLogsModal';
import { Toast } from '../src/components/Toast';
import { DeliveryChangedError, type DeliveryValues } from '../src/services/deliveryLog';
import type { Prescription, SupplyCorrection } from '../src/types';
import { currentDeliveries, resolveDeliveries } from '../src/utils/deliveryCorrections';

const day = (iso: string) => Timestamp.fromDate(new Date(`${iso}T00:00:00Z`));
const correction = (id: string, deliveryId: string, iso: string, quantity: number): SupplyCorrection => ({
  correctionId: id, deliveryId, date: day(iso), quantity, correctedAt: day('2026-12-20'),
});

const log = [
  { date: day('2026-12-01'), quantity: 28 },
  { eventId: 'evt', date: day('2026-12-02'), quantity: 280 },
  { date: day('2026-12-01'), quantity: 28 },
];

test('corrections apply to the delivery they name and keep the original', () => {
  const resolved = resolveDeliveries(log, [
    correction('a', 'evt', '2026-12-03', 28),
    correction('b', 'legacy-2', '2026-12-01', 0),
    correction('c', 'unknown', '2026-12-01', 99),
  ]);
  assert.deepEqual(resolved.map(({ id, quantity, removed }) => [id, quantity, removed]), [
    ['legacy-0', 28, false], ['evt', 28, false], ['legacy-2', 0, true],
  ]);
  assert.ok(resolved[1].date.isEqual(day('2026-12-03')));
  assert.equal(resolved[1].original, log[1]);
  assert.equal(resolved[0].correctedAt, undefined);
  assert.deepEqual(currentDeliveries(log, undefined).map(({ quantity }) => quantity), [28, 280, 28]);
  assert.deepEqual(resolveDeliveries(undefined, null), []);
});

function mount(t: TestContext): Root {
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  t.after(() => act(() => root.unmount()));
  return root;
}

const button = (name: string) => {
  const match = Array.from(document.querySelectorAll('button'))
    .find((item) => item.textContent === name || item.getAttribute('aria-label') === name);
  assert.ok(match, `No button named ${name}`);
  return match;
};
const press = (name: string) => act(async () => button(name).click());
const type = (id: string, value: string) => act(() => {
  const input = document.getElementById(id) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
});

test('Log Delivery stops oversized quantities and accepts the iPhone maximum', async (t) => {
  const root = mount(t);
  const saved: number[] = [];
  const errors: string[] = [];
  await act(() => root.render(createElement(LogDeliveryModal, {
    prescription: {
      id: 'rx', name: 'Synthetic', packSize: 28, dailyDose: 1, startDate: day('2026-12-01'),
      startSupply: 10, createdAt: day('2026-12-01'), supplyLog: [],
    },
    isOpen: true, onClose: () => {}, onSuccess: () => {},
    onSave: async (_, event) => { saved.push(event.quantity); },
    onError: (message) => errors.push(message),
  })));
  const field = document.querySelector<HTMLInputElement>('#delivery-quantity')!;
  type(field.id, '1000001');
  assert.ok(field.validity.rangeOverflow);
  await press('Save Delivery');
  assert.equal(saved.length, 0);
  // Exercise the submit guard independently of native browser validation.
  await act(async () => { field.form!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
  assert.match(errors[0], /1,000,000/);
  type(field.id, '1000000');
  assert.ok(field.checkValidity());
  await press('Save Delivery');
  assert.deepEqual(saved, [1_000_000]);
});

async function renderLogs(root: Root, corrections: SupplyCorrection[], onCorrect: () => Promise<void>) {
  const saved: Array<[string, string, DeliveryValues, DeliveryValues]> = [];
  const messages: string[] = [];
  const prescription: Prescription = {
    id: 'rx', name: 'Synthetic', packSize: 28, dailyDose: 1, startDate: day('2026-12-01'),
    startSupply: 10, createdAt: day('2026-12-01'), supplyLog: [log[1]], supplyCorrections: corrections,
  };
  await act(() => root.render(createElement(DeliveryLogsModal, {
    prescription, isOpen: true, onClose: () => {},
    onCorrect: (...args) => { saved.push(args); return onCorrect(); },
    onError: (message) => messages.push(`error: ${message}`),
    onSuccess: (message) => messages.push(message),
  })));
  return { saved, messages };
}

test('the log edits a delivery and reports a change made elsewhere', async (t) => {
  const root = mount(t);
  let result: () => Promise<void> = () => Promise.resolve();
  const { saved, messages } = await renderLogs(root, [], () => result());
  const edit = 'Edit delivery of 280 tablets on Dec 2, 2026';

  await press(edit);
  assert.equal((document.getElementById('correct-date') as HTMLInputElement).value, '2026-12-02');
  await type('correct-quantity', '1.5');
  await act(async () => {
    document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  });
  assert.equal(saved.length, 0);
  assert.match(messages.pop()!, /^error: Please enter a valid date/);

  await type('correct-quantity', '28');
  await type('correct-date', '2026-12-03');
  await press('Save Correction');
  const [prescriptionId, deliveryId, seen, next] = saved[0];
  assert.deepEqual([prescriptionId, deliveryId, seen.quantity, next.quantity], ['rx', 'evt', 280, 28]);
  assert.ok(next.date.isEqual(day('2026-12-03')));
  assert.deepEqual(messages, ['Delivery corrected.']);
  assert.equal(document.querySelector('form'), null);

  // Saving without a change writes nothing.
  await press(edit);
  await press('Save Correction');
  assert.equal(saved.length, 1);

  result = () => Promise.reject(new DeliveryChangedError());
  await press(edit);
  await type('correct-quantity', '14');
  await press('Save Correction');
  assert.match(messages.pop()!, /^error: This delivery was changed on another device/);
  assert.equal(document.querySelector('form'), null);
});

test('removing a delivery asks first and keeps the form open after a failure', async (t) => {
  t.mock.method(console, 'error');
  const root = mount(t);
  let fail = true;
  const { saved, messages } = await renderLogs(root, [], () => (
    fail ? Promise.reject(new Error('Simulated failure')) : Promise.resolve()
  ));
  await press('Remove delivery of 280 tablets on Dec 2, 2026');
  assert.equal(saved.length, 0);
  await press('Cancel');
  assert.equal(document.querySelector('form'), null);

  await press('Remove delivery of 280 tablets on Dec 2, 2026');
  await press('Remove Delivery');
  assert.match(messages.pop()!, /^error: Could not save the change/);
  fail = false;
  await press('Remove Delivery');
  assert.equal(saved[1][3].quantity, 0);
  assert.match(messages.pop()!, /^Delivery removed/);
});

test('the log shows a removed delivery with its original values and leaves it out of totals', async (t) => {
  const root = mount(t);
  await renderLogs(root, [correction('a', 'evt', '2026-12-02', 0)], () => Promise.resolve());
  const text = document.body.textContent!;
  assert.match(text, /Deliveries \(0\)/);
  assert.match(text, /Removed on Dec 20, 2026\. First logged as 280 tablets on Dec 2, 2026\./);
  assert.match(text, /Total Delivered:0 tablets/);
  assert.match(text, /Total Supply \(Initial \+ Deliveries\):10 tablets/);
  assert.equal(document.querySelector('button[aria-label^="Edit"]'), null);
});

test('a toast with an action stays long enough to use it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = mount(t);
  let undone = 0;
  let closed = 0;
  const onClose = () => { closed += 1; };
  const render = (action?: { label: string; onClick: () => void }) =>
    act(() => root.render(createElement(Toast, { message: 'Delivery logged.', onClose, action })));

  await render({ label: 'Undo', onClick: () => { undone += 1; } });
  await act(() => t.mock.timers.tick(9000));
  assert.equal(closed, 0);
  await press('Undo');
  assert.equal(undone, 1);
  await act(() => t.mock.timers.tick(1300));
  await act(() => t.mock.timers.tick(300));
  assert.equal(closed, 1);
});
