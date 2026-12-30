import './support/dom';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { Timestamp } from 'firebase/firestore';
import { PrescriptionCard } from '../src/components/PrescriptionCard';
import { CalendarView } from '../src/components/CalendarView';
import { useMedicationReminders } from '../src/hooks/useMedicationReminders';
import { calculateSupplyInfo } from '../src/utils/supplyCalculator';
import type { Prescription } from '../src/types';

test('the card toggles tracking and the calendar keeps only deliveries during a pause', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 2, 5, 12).getTime() });
  const day = Timestamp.fromDate(new Date('2026-03-05'));
  const rx: Prescription = {
    id: 'pack', name: 'Test pack', dailyDose: 1, packSize: 28, startSupply: 12,
    startDate: day, createdAt: day, notes: 'Keep this note', supplyLog: [{ date: day, quantity: 2 }],
    medicationReminder: { enabled: true, times: ['19:00'] },
  };
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  t.after(async () => { await act(() => root.unmount()); });
  const toggle = t.mock.fn(async (record: Prescription) => { assert.equal(record.id, rx.id); });
  const render = (prescription: Prescription) => act(() => root.render(createElement('div', {},
    createElement(PrescriptionCard, {
      prescription, supplyInfo: calculateSupplyInfo(prescription), categories: [],
      onLogDelivery() {}, onViewLogs() {}, onManageDosage() {}, onManageReminders() {},
      onDelete() {}, onPause: toggle,
    }),
    createElement(CalendarView, { prescriptions: [prescription] }),
  )));
  const click = async (action: string) => {
    const button = document.querySelector<HTMLButtonElement>(`[aria-label="${action} tracking for Test pack"]`);
    assert.ok(button);
    await act(async () => button.click());
  };
  await render(rx);
  await click('Pause');
  const paused = { ...rx, pauseLog: [day] };
  await render(paused);
  assert.match(document.body.textContent!, /Paused · ~13 tablets left/);
  assert.match(document.body.textContent!, /Keep this note/);
  assert.doesNotMatch(document.body.textContent!, /Order Today|Re-order Date|Est. Run Out Date|Daily at/);
  assert.ok(document.querySelector('[title="Test pack delivery (2)"]'));
  assert.equal(document.querySelector('[title="Reorder Test pack"], [title="Test pack runs out"]'), null);
  await click('Resume');
  assert.deepEqual(toggle.mock.calls.map(call => call.arguments[0]), [rx, paused]);
  await render({ ...rx, pauseLog: [day, day] });
  assert.match(document.body.textContent!, /Daily at/);
  assert.ok(document.querySelector('[title="Test pack runs out"]'));
});

test('resuming after midnight uses the new local day for browser reminders', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 2, 28, 12).getTime() });
  const day = Timestamp.fromDate(new Date('2026-03-28'));
  const rx: Prescription = {
    id: 'pack', name: 'Test pack', dailyDose: 1, packSize: 28, startSupply: 12,
    startDate: day, createdAt: day, supplyLog: [], pauseLog: [day],
    medicationReminder: { enabled: true, times: ['11:45'] },
  };
  function Today({ record }: { record: Prescription }) {
    const { todayDoses } = useMedicationReminders([record], []);
    return createElement('span', {}, todayDoses[0]?.date ?? 'No reminders');
  }
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  t.after(async () => { await act(() => root.unmount()); });
  await act(() => root.render(createElement(Today, { record: rx })));
  assert.equal(container.textContent, 'No reminders');
  t.mock.timers.setTime(new Date(2026, 2, 29, 12).getTime());
  await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); });
  const record = { ...rx, pauseLog: [day, Timestamp.fromDate(new Date('2026-03-29'))] };
  await act(() => root.render(createElement(Today, { record })));
  assert.equal(container.textContent, '2026-03-29');
});
