import './support/dom';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ExpiryDate } from '../src/components/ExpiryDate';

test('expiry editor preserves the stored calendar day and only removes on confirmation', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const date = Timestamp.fromDate(new Date('2020-03-29'));
  const saves: string[][] = [];
  await act(() => root.render(createElement(ExpiryDate, {
    prescription: {
      id: 'rx', name: 'Example', expiryDate: date, startDate: date, createdAt: date,
      packSize: 10, dailyDose: 1, startSupply: 10, supplyLog: [],
    },
    onSave: async (id, value) => { saves.push([id, value]); },
  })));
  const click = async (label: string) => {
    const button = Array.from(container.querySelectorAll('button')).find(b => b.textContent === label);
    assert.ok(button);
    await act(async () => button.click());
  };
  assert.match(container.textContent ?? '', /Expired/);
  await click('Edit expiry date');
  assert.equal(container.querySelector('input')?.value, '2020-03-29');
  await click('Clear');
  await click('Cancel');
  assert.deepEqual(saves, []);
  await click('Edit expiry date');
  await click('Clear');
  await click('Remove expiry date');
  assert.deepEqual(saves, [['rx', '']]);
  await act(() => root.unmount());
  container.remove();
});
