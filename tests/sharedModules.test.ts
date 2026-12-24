import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The web app and the reminder job build separately, so the shared
// code is kept as two identical copies. They must never drift.
for (const name of ['civilDay.ts', 'deliveryCorrections.ts', 'purchaseOrder.ts', 'supplyMath.ts', 'safeLog.ts']) {
  test(`${name} is identical in the web app and the functions`, () => {
    const web = readFileSync(join(process.cwd(), 'src', 'utils', name), 'utf8');
    const job = readFileSync(join(process.cwd(), 'functions', 'src', 'utils', name), 'utf8');
    assert.equal(job, web);
  });
}
