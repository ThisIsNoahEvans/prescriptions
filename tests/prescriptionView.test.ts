import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import type { Category, Prescription } from '../src/types';
import { calculateSupplyInfo } from '../src/utils/supplyCalculator';
import { DEFAULT_VIEW, isDueToOrder, visiblePrescriptions, type ListView } from '../src/utils/prescriptionView';

const ts = (iso: string) => Timestamp.fromDate(new Date(`${iso}T00:00:00.000Z`));
const now = new Date(2025, 5, 10, 12);
const categories: Category[] = [{ id: 'c1', name: 'Heart', color: '#000000', createdAt: ts('2025-01-01') }];

function record(id: string, name: string, extra: Partial<Prescription> = {}) {
  const prescription: Prescription = {
    id, name, packSize: 28, dailyDose: 1, startDate: ts('2025-06-01'), startSupply: 100,
    supplyLog: [], createdAt: ts('2025-01-01'), ...extra,
  };
  return { prescription, supplyInfo: calculateSupplyInfo(prescription, now) };
}

const items = [
  record('a', 'Zinc', { startSupply: 12, createdAt: ts('2025-03-01') }),
  record('b', 'Amlodipine', { categoryId: 'c1', createdAt: ts('2025-02-01') }),
  record('c', 'Ibuprofen', { asNeeded: true, dailyDose: 0, notes: 'With fóod' }),
  record('d', 'Bisoprolol', { startSupply: 50, categoryId: 'deleted', createdAt: ts('2025-04-01') }),
];

const names = (view: Partial<ListView>) =>
  visiblePrescriptions(items, categories, { ...DEFAULT_VIEW, ...view }, now).map((i) => i.prescription.name);

test('sorts by order date with as-needed last, by name and by newest', () => {
  assert.deepEqual(names({}), ['Zinc', 'Bisoprolol', 'Amlodipine', 'Ibuprofen']);
  assert.deepEqual(names({ sort: 'name' }), ['Amlodipine', 'Bisoprolol', 'Ibuprofen', 'Zinc']);
  assert.deepEqual(names({ sort: 'latest' }), ['Bisoprolol', 'Zinc', 'Amlodipine', 'Ibuprofen']);
});

test('searches name, notes and category without case or accents', () => {
  assert.deepEqual(names({ query: ' ZIN ' }), ['Zinc']);
  assert.deepEqual(names({ query: 'food' }), ['Ibuprofen']);
  assert.deepEqual(names({ query: 'heart' }), ['Amlodipine']);
  assert.deepEqual(names({ query: 'nothing' }), []);
});

test('filters by category, treating a deleted category as none', () => {
  assert.deepEqual(names({ category: 'category:c1' }), ['Amlodipine']);
  assert.deepEqual(names({ category: 'uncategorised', sort: 'name' }), ['Bisoprolol', 'Ibuprofen', 'Zinc']);
  assert.equal(names({ category: 'category:deleted' }).length, 4);
});

test('due to order means the reorder date has arrived or stock is gone', () => {
  assert.deepEqual(names({ dueOnly: true }), ['Zinc']);
  assert.equal(isDueToOrder(record('e', 'Empty', { startSupply: 0 }), now), true);
  // 20 tablets from 1 June last until 20 June; the reorder date is 10 June.
  assert.equal(isDueToOrder(record('f', 'Today', { startSupply: 20 }), now), true);
  assert.equal(isDueToOrder(record('g', 'Tomorrow', { startSupply: 21 }), now), false);
});

test('an order on its way is not due, and sorts by its run-out date until it is late', () => {
  const ordered = (date: string) => record('h', 'Ordered', { startSupply: 12, order: { date: ts(date), logCount: 0 } });
  const list = [ordered('2025-06-09'), ...items];
  assert.equal(isDueToOrder(list[0], now), false);
  // Zinc is overdue to order; the ordered record follows it despite the same stock.
  assert.deepEqual(
    visiblePrescriptions(list, categories, DEFAULT_VIEW, now).map((i) => i.prescription.name).slice(0, 2),
    ['Zinc', 'Ordered']
  );
  assert.equal(isDueToOrder(ordered('2025-05-01'), now), true);
});

test('paused prescriptions remain searchable but are never due to order', () => {
  const paused = record('held', 'Held', { startSupply: 0, pauseLog: [ts('2025-06-04')] });
  assert.equal(isDueToOrder(paused, now), false);
  const all = visiblePrescriptions([paused, ...items], categories, DEFAULT_VIEW, now);
  assert.equal(all[all.length - 1], paused);
  assert.deepEqual(visiblePrescriptions(all, categories, { ...DEFAULT_VIEW, query: 'held' }, now), [paused]);
});
