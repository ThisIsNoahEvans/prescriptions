import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateSupply } from '../src/utils/supplyMath.ts';

// The reminder job reads every account in one run, so one absurd stored
// quantity must not stop it from finishing.
test('absurdly large quantities and doses still finish', () => {
  for (const huge of [1e16, 1e30, Number.MAX_VALUE]) {
    for (const dailyDose of [0.000001, 1, huge]) {
      const estimate = estimateSupply(
        {
          startDay: 20000,
          startSupply: huge,
          dailyDose,
          deliveries: [{ day: 20001, quantity: huge }],
          doseChanges: [{ day: 20005, dailyDose: huge }],
        },
        20001
      );
      assert.equal(estimate.valid, true);
      assert.equal(estimate.hasCoverage, true);
      assert.ok(Number.isSafeInteger(estimate.daysLeft));
    }
  }
});

test('doseChanges on the same day keep the latest entry and ignore malformed entries', () => {
  const estimate = estimateSupply(
    {
      startDay: 100,
      startSupply: 20,
      dailyDose: 2,
      deliveries: [],
      doseChanges: [
        { day: 105, dailyDose: 4 },
        { day: 105, dailyDose: 1 },
        { day: 106, dailyDose: 0 },
        { day: 107, dailyDose: -2 },
        { day: 108, dailyDose: Number.NaN },
      ],
    },
    105
  );
  // Days 100..104: 5 * 2 = 10 used. Day 105 uses 1 (last entry for day 105): 9 left.
  assert.equal(estimate.currentDailyDose, 1);
  assert.equal(estimate.remaining, 9);
  assert.equal(estimate.daysLeft, 9);
  assert.equal(estimate.lastDay, 114);
});

test('doseChanges on or before startDay override the opening daily dose', () => {
  const estimate = estimateSupply(
    {
      startDay: 100,
      startSupply: 10,
      dailyDose: 1,
      deliveries: [],
      doseChanges: [
        { day: 95, dailyDose: 4 },
        { day: 100, dailyDose: 2 },
      ],
    },
    100
  );
  assert.equal(estimate.currentDailyDose, 2);
  assert.equal(estimate.remaining, 8);
  assert.equal(estimate.daysLeft, 4);
  assert.equal(estimate.lastDay, 104);
});
