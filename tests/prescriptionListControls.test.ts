import './support/dom';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PrescriptionListControls } from '../src/components/PrescriptionListControls';
import { DEFAULT_VIEW, type ListView } from '../src/utils/prescriptionView';

test('list controls report changes, and clearing keeps the sort order', async () => {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  let latest: ListView = DEFAULT_VIEW;
  function Harness() {
    const [view, setView] = useState<ListView>({ ...DEFAULT_VIEW, sort: 'name', query: 'zinc' });
    latest = view;
    return createElement(PrescriptionListControls, {
      view, onChange: setView, categories: [], dueCount: 2, shown: 1, total: 3,
    });
  }
  await act(() => root.render(createElement(Harness)));
  const button = (text: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text))!;

  assert.match(container.textContent!, /Showing 1 of 3/);
  await act(() => button('Due to order (2)').click());
  assert.equal(latest.dueOnly, true);
  assert.equal(button('Due to order').getAttribute('aria-pressed'), 'true');
  await act(() => button('Clear filters').click());
  assert.deepEqual(latest, { ...DEFAULT_VIEW, sort: 'name' });
  assert.match(container.textContent!, /3 prescriptions/);
  await act(() => root.unmount());
});
