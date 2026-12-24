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
  assert.equal(isDueToOrder(record('e', 'Empty', { startSupply: 0 }).supplyInfo, now), true);
  // 20 tablets from 1 June last until 20 June; the reorder date is 10 June.
  assert.equal(isDueToOrder(record('f', 'Today', { startSupply: 20 }).supplyInfo, now), true);
  assert.equal(isDueToOrder(record('g', 'Tomorrow', { startSupply: 21 }).supplyInfo, now), false);
});
