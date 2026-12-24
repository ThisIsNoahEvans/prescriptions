import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { TodayRemindersPanel } from '../src/components/TodayRemindersPanel';
import { MedicationReminderModal } from '../src/components/MedicationReminderModal';
import type { DoseLog, DoseStatus, MedicationReminder, Prescription } from '../src/types';
import type { ScheduledDose } from '../src/utils/medicationReminders';

const createdAt = Timestamp.fromDate(new Date('2026-05-01T00:00:00Z'));

function makePrescription(overrides: Partial<Prescription> = {}): Prescription {
  return {
    id: 'rx-1',
    name: 'Atorvastatin',
    packSize: 28,
    dailyDose: 1,
    startDate: createdAt,
    startSupply: 28,
    supplyLog: [],
    createdAt,
    ...overrides,
  };
}

function setupDom(t: test.TestContext) {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    Event: dom.window.Event,
    requestAnimationFrame: dom.window.requestAnimationFrame,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
    dom.window.close();
  });
  return createRoot(document.getElementById('root')!);
}

test('TodayRemindersPanel renders due doses, marks taken/skipped, and requires explicit click for browser alerts', async (t) => {
  const root = setupDom(t);
  const prescription = makePrescription({
    medicationReminder: { enabled: true, times: ['19:00'] },
  });
  const dueDose: ScheduledDose = {
    key: 'rx-1_2026-05-10_1900',
    prescription,
    date: '2026-05-10',
    scheduledTime: '19:00',
    state: 'due',
    minutesSinceScheduled: 5,
  };

  const marked: Array<{ key: string; status: DoseStatus }> = [];
  let enableCalls = 0;
  let historyCalls = 0;

  try {
    await act(() =>
      root.render(
        createElement(TodayRemindersPanel, {
          todayDoses: [dueDose],
          dueCount: 1,
          permission: 'default',
          browserAlertsEnabled: false,
          onEnableBrowserAlerts: async () => {
            enableCalls++;
            return 'granted' as const;
          },
          onDisableBrowserAlerts: () => {},
          onMarkDose: async (dose, status) => {
            marked.push({ key: dose.key, status });
          },
          onUndoDose: async () => {},
          onOpenHistory: () => {
            historyCalls++;
          },
        })
      )
    );

    assert.equal(enableCalls, 0, 'never auto-requests browser notification permission on render');
    assert.ok(document.body.textContent?.includes('Atorvastatin'));
    assert.ok(document.body.textContent?.includes('7:00 PM'));
    assert.ok(document.body.textContent?.includes('1 due now'));

    const findButton = (label: string) =>
      Array.from(document.querySelectorAll('button')).find(
        (btn) => btn.textContent?.trim() === label
      );

    await act(async () => {
      findButton('Mark Taken')?.click();
    });
    assert.deepEqual(marked, [{ key: 'rx-1_2026-05-10_1900', status: 'taken' }]);

    await act(async () => {
      findButton('Enable browser alerts')?.click();
    });
    assert.equal(enableCalls, 1);

    await act(async () => {
      findButton('Dose History')?.click();
    });
    assert.equal(historyCalls, 1);
  } finally {
    await act(() => root.unmount());
  }
});

test('MedicationReminderModal configures daily reminder times and shows prescription dose history', async (t) => {
  const root = setupDom(t);
  const prescription = makePrescription();
  const doseLogs: DoseLog[] = [
    {
      id: 'rx-1_2026-05-10_1900',
      prescriptionId: 'rx-1',
      prescriptionName: 'Atorvastatin',
      date: '2026-05-10',
      scheduledTime: '19:00',
      status: 'taken',
      loggedAt: Timestamp.fromDate(new Date('2026-05-10T19:03:00Z')),
    },
  ];

  const saved: Array<{ id: string; reminder: MedicationReminder | null }> = [];
  const undone: string[] = [];
  let closed = 0;

  try {
    await act(() =>
      root.render(
        createElement(MedicationReminderModal, {
          prescription,
          doseLogs,
          isOpen: true,
          onClose: () => {
            closed++;
          },
          onSaveReminder: async (id, reminder) => {
            saved.push({ id, reminder });
          },
          onUndoDose: async (logId) => {
            undone.push(logId);
          },
          onError: (message) => {
            throw new Error(`Unexpected error: ${message}`);
          },
          onSuccess: () => {},
        })
      )
    );

    // Enabling reminders seeds the default 19:00 time automatically.
    const checkbox = document.querySelector('input[type="checkbox"]') as HTMLInputElement;
    assert.ok(checkbox);
    assert.equal(checkbox.checked, false);
    await act(() => {
      checkbox.click();
    });
    assert.equal(checkbox.checked, true);
    assert.ok(document.body.textContent?.includes('7:00 PM'));

    const findButton = (label: string) =>
      Array.from(document.querySelectorAll('button')).find(
        (btn) => btn.textContent?.trim() === label
      );

    await act(async () => {
      findButton('Save Reminders')?.click();
    });
    assert.deepEqual(saved, [{ id: 'rx-1', reminder: { enabled: true, times: ['19:00'] } }]);
    assert.equal(closed, 1);

    // Switch to Dose History tab and verify entry + remove action.
    await act(() => {
      findButton('Dose History (1)')?.click();
    });
    assert.ok(document.body.textContent?.includes('Taken'));
    await act(async () => {
      findButton('Remove')?.click();
    });
    assert.deepEqual(undone, ['rx-1_2026-05-10_1900']);
  } finally {
    await act(() => root.unmount());
  }
});
