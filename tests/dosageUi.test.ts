import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import type { DoseChange, Prescription } from '../src/types';
import { civilDayFromStoredDate, formatCivilDay } from '../src/utils/civilDay';
import { calculateSupplyInfo } from '../src/utils/supplyCalculator';

const ts = (iso: string) => Timestamp.fromDate(new Date(`${iso}T00:00:00.000Z`));

function withDom(t: { after: (fn: () => void) => void }) {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    requestAnimationFrame: dom.window.requestAnimationFrame,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
    dom.window.close();
  });
  return dom;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  );
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

test('PrescriptionCard shows active dose, next scheduled change, and opens dosage editor', async (t) => {
  withDom(t);
  const { createRoot } = await import('react-dom/client');
  const { PrescriptionCard } = await import('../src/components/PrescriptionCard');
  const root = createRoot(document.getElementById('root')!);

  const prescription: Prescription = {
    id: 'rx-1',
    name: 'Test Taper',
    packSize: 28,
    dailyDose: 2,
    doseChanges: [{ effectiveDate: ts('2099-03-08'), dailyDose: 1 }],
    startDate: ts('2025-03-01'),
    startSupply: 50000,
    supplyLog: [],
    createdAt: ts('2025-03-01'),
  };

  const managed: string[] = [];
  try {
    const supplyInfo = calculateSupplyInfo(prescription);
    await act(() =>
      root.render(
        createElement(PrescriptionCard, {
          prescription,
          supplyInfo,
          categories: [],
          onLogDelivery: () => {},
          onViewLogs: () => {},
          onManageDosage: (rx) => {
            managed.push(rx.id);
          },
          onDelete: () => {},
        })
      )
    );

    const text = document.body.textContent ?? '';
    assert.match(text, /Dose: 2 tablets\/day/);
    assert.match(text, /Next: 1 tablet\/day from Mar 8, 2099/);

    const editBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Edit dosage for Test Taper"]'
    );
    assert.ok(editBtn);
    assert.equal(editBtn.textContent, 'Edit Schedule');
    await act(() => editBtn.click());
    assert.deepEqual(managed, ['rx-1']);
  } finally {
    await act(() => root.unmount());
  }
});

test('DosageModal adds, saves, guards backdrop while pending, and retries after error', async (t) => {
  withDom(t);
  t.mock.method(console, 'error');
  const { createRoot } = await import('react-dom/client');
  const { DosageModal } = await import('../src/components/DosageModal');
  const root = createRoot(document.getElementById('root')!);

  const prescription: Prescription = {
    id: 'rx-2',
    name: 'Example Rx',
    packSize: 28,
    dailyDose: 2,
    startDate: ts('2026-03-01'),
    startSupply: 30,
    supplyLog: [],
    createdAt: ts('2026-03-01'),
  };

  const saved: DoseChange[][] = [];
  const errors: string[] = [];
  const successes: string[] = [];
  let finishFirstSave!: () => void;
  let rejectFirstSave!: (err: Error) => void;
  let attempts = 0;
  let closeCalls = 0;

  const renderModal = (open: boolean) =>
    createElement(DosageModal, {
      prescription: open ? prescription : null,
      isOpen: open,
      onClose: () => {
        closeCalls += 1;
        root.render(renderModal(false));
      },
      onSave: (_id, doseChanges) => {
        attempts += 1;
        saved.push(doseChanges);
        if (attempts === 1) {
          return new Promise<void>((resolve, reject) => {
            finishFirstSave = resolve;
            rejectFirstSave = reject;
          });
        }
        return Promise.resolve();
      },
      onError: (msg) => errors.push(msg),
      onSuccess: (msg) => successes.push(msg),
    });

  try {
    await act(() => root.render(renderModal(true)));

    // Add one dose change: should default effective date to startDate + 7 days (2026-03-08)
    const addBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Dose Change')
    );
    assert.ok(addBtn);
    await act(() => addBtn.click());

    const dateInput = document.querySelector<HTMLInputElement>('input[type="date"]');
    const doseInput = document.querySelector<HTMLInputElement>('input[type="number"]');
    assert.ok(dateInput && doseInput);
    assert.equal(dateInput.value, '2026-03-08');

    await act(() => setInputValue(doseInput, '1'));

    // Schedule preview should show 7-day initial phase
    assert.match(document.body.textContent ?? '', /7 days/);

    // Submit first attempt (pending)
    const form = document.querySelector('form')!;
    await act(() => {
      form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    });

    const saveBtn = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    assert.equal(saveBtn.disabled, true);
    assert.equal(saveBtn.textContent, 'Saving...');

    // Backdrop click must not close while saving
    const backdrop = document.body.lastElementChild as HTMLDivElement;
    await act(() => backdrop.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });
    assert.equal(closeCalls, 0);

    // Fail first attempt and verify retry succeeds
    await act(() => rejectFirstSave(new Error('Simulated failure')));
    assert.equal(errors.length, 1);
    assert.equal(saveBtn.disabled, false);

    // Retry succeeds
    await act(() => {
      form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    });
    assert.equal(closeCalls, 1);
    assert.equal(successes.length, 1);
    assert.equal(saved.length, 2);
    assert.equal(saved[1].length, 1);
    assert.equal(
      formatCivilDay(civilDayFromStoredDate(saved[1][0].effectiveDate.toDate())),
      '2026-03-08'
    );
    assert.equal(saved[1][0].dailyDose, 1);
    void finishFirstSave;
  } finally {
    await act(() => root.unmount());
  }
});
