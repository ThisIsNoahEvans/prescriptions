import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Prescription } from '../src/types.ts';
import { calculateSupplyInfo } from '../src/utils/supplyCalculator.ts';
import { captureConsole } from './support/captureConsole.ts';

// Synthetic record. Every identifying field uses an obviously fake value so a
// leak into the logs is easy to detect.
const SYNTHETIC = {
  id: 'rxSyntheticDoc0000000001',
  name: 'Synthexamol 10mg',
  notes: 'synthetic private note',
  photoUrl: 'https://firebasestorage.example.test/v0/b/demo/o/p.png?alt=media&token=synthetic-token',
  categoryId: 'catSynthetic0001',
};

function timestamp(date: Date) {
  return { toDate: () => date } as unknown as Prescription['startDate'];
}

function syntheticPrescription(overrides: Partial<Prescription> = {}): Prescription {
  const start = new Date();
  start.setDate(start.getDate() - 5);
  return {
    id: SYNTHETIC.id,
    name: SYNTHETIC.name,
    packSize: 28,
    dailyDose: 1,
    startDate: timestamp(start),
    startSupply: 28,
    supplyLog: [{ date: timestamp(start), quantity: 28 }],
    photoUrls: [SYNTHETIC.photoUrl],
    categoryId: SYNTHETIC.categoryId,
    notes: SYNTHETIC.notes,
    emailThresholds: [10, 5],
    reorderBufferDays: 7,
    createdAt: timestamp(start),
    ...overrides,
  };
}

function assertNoSyntheticValues(output: string) {
  for (const value of Object.values(SYNTHETIC)) {
    assert.ok(!output.includes(value), `log output leaked ${value}`);
  }
  assert.ok(!output.includes('synthetic-token'), 'log output leaked a download token');
}

test('a successful calculation logs nothing', async () => {
  let result: ReturnType<typeof calculateSupplyInfo> | undefined;
  const output = await captureConsole(() => {
    result = calculateSupplyInfo(syntheticPrescription());
  });
  assert.equal(output, '');
  assert.equal(result?.currentSupply, 50);
});

test('a failed calculation logs only a safe code', async () => {
  const broken = syntheticPrescription({
    startDate: {
      toDate: () => {
        throw Object.assign(new Error(`bad record ${SYNTHETIC.id} ${SYNTHETIC.name}`), { code: 'invalid-argument' });
      },
    } as unknown as Prescription['startDate'],
  });
  let result: ReturnType<typeof calculateSupplyInfo> | undefined;
  const output = await captureConsole(() => {
    result = calculateSupplyInfo(broken);
  });
  assert.equal(output, '[SupplyCalc] failed (code: invalid-argument)');
  assertNoSyntheticValues(output);
  assert.equal(result?.currentSupply, 0);
});

test('an invalid reorder date logs no record values', async () => {
  const output = await captureConsole(() => {
    calculateSupplyInfo(syntheticPrescription({ reorderBufferDays: Number.POSITIVE_INFINITY }));
  });
  assert.equal(output, '[SupplyCalc] invalid reorder date; using fallback');
  assertNoSyntheticValues(output);
});
