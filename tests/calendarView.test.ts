import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { CalendarView } from '../src/components/CalendarView';
import type { Prescription } from '../src/types';
import { storedDate } from './support/supplyFixtures';

test('CalendarView keeps events on 2026-03-29 and 2026-03-30 separate under Europe/London DST', async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    requestAnimationFrame: dom.window.requestAnimationFrame,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
  });

  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-03-15T12:00:00Z').getTime() });

  const createdAt = Timestamp.fromMillis(0);
  const prescriptions: Prescription[] = [
    {
      id: 'med-sun',
      name: 'SunMed',
      packSize: 30,
      dailyDose: 1,
      startDate: Timestamp.fromDate(storedDate('2026-03-01')),
      startSupply: 100,
      supplyLog: [
        {
          date: Timestamp.fromDate(storedDate('2026-03-29')),
          quantity: 10,
        },
      ],
      createdAt,
    },
    {
      id: 'med-mon',
      name: 'MonMed',
      expiryDate: Timestamp.fromDate(storedDate('2026-03-29')),
      asNeeded: true,
      packSize: 30,
      dailyDose: 1,
      startDate: Timestamp.fromDate(storedDate('2026-03-01')),
      startSupply: 100,
      supplyLog: [
        {
          date: Timestamp.fromDate(storedDate('2026-03-30')),
          quantity: 20,
        },
      ],
      createdAt,
    },
  ];

  const root = createRoot(document.getElementById('root')!);

  const previousTz = process.env.TZ;
  process.env.TZ = 'Europe/London';
  t.after(() => {
    if (previousTz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = previousTz;
    }
  });

  try {
    await act(async () => {
      root.render(createElement(CalendarView, { prescriptions }));
    });

    const grid = document.querySelectorAll('.grid.grid-cols-7')[1];
    assert.ok(grid, 'expected calendar grid');

    // In March 2026, March 1 is a Sunday (index 0), so March 29 is index 28 and March 30 is index 29.
    const day29Cell = grid.children[28];
    const day30Cell = grid.children[29];
    assert.ok(day29Cell, 'expected cell for 29 March');
    assert.ok(day30Cell, 'expected cell for 30 March');

    assert.equal(day29Cell.firstElementChild?.textContent, '29');
    assert.equal(day30Cell.firstElementChild?.textContent, '30');

    const day29Titles = Array.from(day29Cell.querySelectorAll('[title]')).map((el) =>
      el.getAttribute('title'),
    );
    const day30Titles = Array.from(day30Cell.querySelectorAll('[title]')).map((el) =>
      el.getAttribute('title'),
    );

    assert.deepEqual(day29Titles, ['SunMed delivery (10)', 'MonMed expires']);
    assert.deepEqual(day30Titles, ['MonMed delivery (20)']);
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});
