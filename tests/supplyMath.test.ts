import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateSupply } from '../src/utils/supplyMath.ts';

// The reminder job reads every account in one run, so one absurd stored
// quantity must not stop it from finishing.
test('absurdly large quantities and doses still finish', () => {
  for (const huge of [1e16, 1e30, Number.MAX_VALUE]) {
    for (const dailyDose of [0.000001, 1, huge]) {
      const estimate = estimateSupply(
        { startDay: 20000, startSupply: huge, dailyDose, deliveries: [{ day: 20001, quantity: huge }] },
        20001
      );
      assert.equal(estimate.valid, true);
      assert.equal(estimate.hasCoverage, true);
      assert.ok(Number.isSafeInteger(estimate.daysLeft));
    }
  }
});
