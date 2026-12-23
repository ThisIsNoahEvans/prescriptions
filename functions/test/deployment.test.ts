import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkReorderDates } from '../src/index.ts';

// What `firebase deploy` reads from the module and from firebase.json.
test('checkReorderDates deploys as a daily 09:00 UTC schedule with its secrets', () => {
  const { __endpoint: endpoint } = checkReorderDates;
  assert.equal(endpoint.platform, 'gcfv2');
  assert.equal(endpoint.scheduleTrigger?.schedule, '0 9 * * *');
  assert.equal(endpoint.scheduleTrigger?.timeZone, 'UTC');
  assert.deepEqual(endpoint.secretEnvironmentVariables, [
    { key: 'SENDGRID_API_KEY' },
    { key: 'SENDGRID_FROM_EMAIL' },
  ]);
});

test('the upload leaves out bun.lock so that Cloud Build installs with npm', () => {
  // npm runs the tests from functions/.
  const config = JSON.parse(readFileSync(join(process.cwd(), '../firebase.json'), 'utf8'));
  // Setting `ignore` replaces the Firebase CLI defaults, so they are repeated.
  for (const entry of ['node_modules', '.git', 'bun.lock']) {
    assert.ok(config.functions.ignore.includes(entry), `${entry} must be ignored`);
  }
  assert.ok(!config.functions.ignore.includes('package-lock.json'));
});
