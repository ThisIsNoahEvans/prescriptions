import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import type { Prescription } from '../src/types';
import { civilDayFromLocalDate, civilDayToUtcDate, type CivilDay } from '../src/utils/civilDay';
import { calculateSupplyInfo } from '../src/utils/supplyCalculator';

const today = civilDayFromLocalDate(new Date());
const stored = (day: CivilDay) => Timestamp.fromDate(civilDayToUtcDate(day));

function withDom(t: { after: (fn: () => void) => void }) {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
    dom.window.close();
  });
}

const base: Prescription = {
  id: 'rx-1',
  name: 'Example tablets',
  packSize: 28,
  dailyDose: 1,
  startDate: stored(today - 27),
  startSupply: 28,
  supplyLog: [],
  reorderBufferDays: 5,
  createdAt: stored(today - 27),
};

test('the card marks an order, shows it in place of the prompt, and flags a late one', async (t) => {
  withDom(t);
  const { createRoot } = await import('react-dom/client');
  const { PrescriptionCard } = await import('../src/components/PrescriptionCard');
  const root = createRoot(document.getElementById('root')!);
  const placed: Array<CivilDay | null> = [];

  const show = async (prescription: Prescription) => {
    await act(() => root.render(createElement(PrescriptionCard, {
      prescription,
      supplyInfo: calculateSupplyInfo(prescription),
      categories: [],
      onLogDelivery: () => {},
      onViewLogs: () => {},
      onManageDosage: () => {},
      onDelete: () => {},
      onOrder: async (_: Prescription, day: CivilDay | null) => { placed.push(day); },
      onRedateOrder: async () => {},
    })));
    return document.body.textContent ?? '';
  };
  const press = async (label: string) => {
    const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    assert.ok(button, label);
    await act(async () => button.click());
  };

  try {
    let text = await show(base);
    assert.match(text, /Re-order Date/);
    await press('Mark Example tablets as ordered');

    text = await show({ ...base, order: { date: stored(today), logCount: 0 } });
    assert.match(text, /Order placed.*Ordered .*Expected by/);
    assert.doesNotMatch(text, /Re-order Date|Overdue|Order Today/);
    await press('Cancel order for Example tablets');

    text = await show({ ...base, order: { date: stored(today - 6), logCount: 0 } });
    assert.match(text, /Re-order Date/);
    assert.match(text, /Ordered .*, not logged yet/);
    await press('Order Example tablets again');

    assert.deepEqual(placed, [today, null, today]);
  } finally {
    await act(() => root.unmount());
  }
});
