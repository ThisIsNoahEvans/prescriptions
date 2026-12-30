import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { CalendarView } from '../src/components/CalendarView';
import type { Prescription } from '../src/types';
import { storedDate } from './support/supplyFixtures';

function mountCalendar(t: TestContext) {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    requestAnimationFrame: dom.window.requestAnimationFrame,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  Object.assign(globalThis, globals);
  const root = createRoot(dom.window.document.getElementById('root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
    dom.window.close();
  });
  return (prescriptions: Prescription[]) => act(async () => {
    root.render(createElement(CalendarView, { prescriptions }));
  });
}

test('CalendarView keeps events on 2026-03-29 and 2026-03-30 separate under Europe/London DST', async (t) => {
  const render = mountCalendar(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-03-15T12:00:00Z').getTime() });

  const createdAt = Timestamp.fromMillis(0);
  const prescriptions: Prescription[] = [
    {
      id: 'med-sun',
      name: 'SunMed',
      renewalDate: Timestamp.fromDate(storedDate('2026-03-30')),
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

  const previousTz = process.env.TZ;
  process.env.TZ = 'Europe/London';
  t.after(() => {
    if (previousTz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = previousTz;
    }
  });

  await render(prescriptions);

  const grid = document.querySelectorAll('.grid.grid-cols-7')[1];
  assert.ok(grid, 'expected calendar grid');

  // March 2026 starts on a Sunday, so each date is at its day number minus one.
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
  assert.deepEqual(day30Titles, ['Renew SunMed with doctor', 'MonMed delivery (20)']);
});

test('CalendarView discloses full labels on crowded days and keeps three-event days compact', async (t) => {
  const render = mountCalendar(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 2, 15, 12).getTime() });

  const deliveries = ['Alpha tablets', 'Beta tablets', 'Gamma tablets', 'Delta tablets'].map((name, index): Prescription => ({
    id: `delivery-${index}`,
    name,
    packSize: 30,
    dailyDose: 1,
    asNeeded: true,
    startDate: Timestamp.fromDate(storedDate('2026-03-01')),
    startSupply: 0,
    supplyLog: ['2026-03-15', '2026-03-16', ...(index < 3 ? ['2026-03-17'] : [])].map((date) => ({
      date: Timestamp.fromDate(storedDate(date)),
      quantity: index + 1,
    })),
    createdAt: Timestamp.fromMillis(0),
  }));
  const scheduled = [
    { ...deliveries[0], id: 'expiry', name: 'Occasional tablets', asNeeded: false, startSupply: 100, expiryDate: Timestamp.fromDate(storedDate('2026-03-15')), supplyLog: [] },
    { ...deliveries[0], id: 'runout', name: 'Scheduled tablets', asNeeded: false, startSupply: 15, supplyLog: [] },
    {
      ...deliveries[0], id: 'reorder', name: 'Maintenance tablets', asNeeded: false, startSupply: 25, supplyLog: [],
      renewalDate: Timestamp.fromDate(storedDate('2026-03-15')),
    },
  ];
  await render([...deliveries, ...scheduled]);

  const grid = document.querySelectorAll('.grid.grid-cols-7')[1];
  const mixed = grid.children[14].querySelector('button')!;
  const four = grid.children[15].querySelector('button')!;
  assert.equal(mixed.textContent, '+5 more');
  assert.equal(four.textContent, '+1 more');
  assert.equal(grid.children[16].querySelector('button'), null);
  assert.equal(grid.children[16].querySelectorAll('[title]').length, 3);
  assert.equal(document.querySelector('section'), null);

  mixed.focus();
  assert.equal(document.activeElement, mixed);
  await act(async () => mixed.click());
  assert.equal(mixed.getAttribute('aria-expanded'), 'true');
  const panel = document.getElementById(mixed.getAttribute('aria-controls')!)!;
  const deliveryLabels = deliveries.map(({ name }, index) => `${name} delivery (${index + 1})`);
  assert.deepEqual(Array.from(panel.querySelectorAll('li'), (item) => item.textContent), [
    ...deliveryLabels, 'Occasional tablets expires', 'Scheduled tablets runs out', 'Renew Maintenance tablets with doctor',
    'Reorder Maintenance tablets',
  ]);

  // A synced pause hides forecasts but leaves the doctor's deadline in the open list.
  const pauseLog = [Timestamp.fromDate(storedDate('2026-03-15'))];
  await render([...deliveries, ...scheduled.map(record => ({ ...record, pauseLog }))]);
  assert.equal(mixed.textContent, '+3 more');
  assert.deepEqual(Array.from(document.querySelectorAll('section li'), item => item.textContent), [
    ...deliveryLabels, 'Occasional tablets expires', 'Renew Maintenance tablets with doctor',
  ]);

  await act(async () => four.click());
  assert.equal(mixed.getAttribute('aria-expanded'), 'false');
  assert.equal(four.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(Array.from(document.querySelectorAll('section li'), (item) => item.textContent), deliveryLabels);

  await act(async () => four.click());
  assert.equal(four.getAttribute('aria-expanded'), 'false');
  assert.equal(document.querySelector('section'), null);
});
