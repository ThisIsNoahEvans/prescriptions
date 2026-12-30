import './support/dom';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { Timestamp } from 'firebase/firestore';
import { RenewalControls } from '../src/components/RenewalControls';
import { renewalAfterMonths } from '../src/utils/renewal';
import { parseCivilDay } from '../src/utils/civilDay';

test('renewals use calendar months and clamp only in the final month', () => {
  assert.equal(renewalAfterMonths('2026-01-01', 2), '2026-03-01');
  assert.equal(renewalAfterMonths('2026-01-31', 2), '2026-03-31');
  assert.equal(renewalAfterMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(renewalAfterMonths('2023-12-31', 2), '2024-02-29');
  assert.equal(renewalAfterMonths('2024-02-29', 12), '2025-02-28');
  assert.equal(renewalAfterMonths('9999-12-01', 1), '');
  assert.equal(renewalAfterMonths('2026-02-30', 1), '');
  for (const n of [0, -1, NaN, 1.5]) assert.equal(renewalAfterMonths('2026-01-01', n), '');
});

test('set, retry, review and clear a doctor deadline without rolling it forward', async t => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  t.after(() => act(() => root.unmount()));
  const saved: Array<Timestamp | null> = [];
  let fail = true;
  const show = (today: string, date?: Timestamp) => act(async () => {
    root.render(createElement(RenewalControls, {
      name: 'Example', today: parseCivilDay(today)!, date,
      onSave: async value => {
        if (fail) throw new Error('offline');
        saved.push(value);
      },
    }));
  });
  const click = (label: string) => act(async () => {
    const button = Array.from(host.querySelectorAll('button')).find(b => b.textContent === label);
    assert.ok(button, label);
    button.click();
  });
  await show('2026-01-01');
  await click('Set renewal date');
  await click('Calculate from prescription date');
  const months = host.querySelector<HTMLInputElement>('input[type=number]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(months, '2');
    months.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  assert.match(host.textContent!, /Mar 1, 2026/);
  await click('Save date');
  assert.ok(host.querySelector('[role=alert]'));
  fail = false;
  await click('Save date');
  assert.equal(saved[0]?.toDate().toISOString(), '2026-03-01T00:00:00.000Z');
  await show('2026-03-01', saved[0]!);
  assert.match(host.textContent!, /due today/);
  await show('2026-03-02', saved[0]!);
  assert.match(host.textContent!, /overdue/);
  await click('Edit renewal');
  assert.equal(host.querySelector('input')!.value, '2026-03-01');
  await click('Remove date');
  assert.deepEqual(saved.slice(1), [null]);
});
