import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

// The ine-things project also hosts other apps' functions, in the `default`
// codebase. A deploy offers to delete functions of its own codebase that are
// missing from the source, so this repo must never share theirs.
test('functions deploy under their own codebase, not the shared default', () => {
  const config = JSON.parse(readFileSync(join(process.cwd(), '../firebase.json'), 'utf8'));
  assert.equal(config.functions.codebase, 'prescriptions');
  const { scripts } = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'));
  assert.equal(scripts.deploy, 'firebase deploy --only functions:prescriptions');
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

test('predeploy builds clean and stale Functions and propagates TypeScript errors', (t) => {
  const { functions } = JSON.parse(readFileSync('../firebase.json', 'utf8'));
  const project = mkdtempSync(join(tmpdir(), 'firebase project '));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const resource = join(project, functions.source);
  mkdirSync(join(resource, 'src'), { recursive: true });
  for (const file of ['package.json', 'tsconfig.json']) {
    copyFileSync(file, join(resource, file));
  }

  // Run Firebase's command from the project root, using our installed compiler.
  const build = (source: string) => {
    writeFileSync(join(resource, 'src/index.ts'), source);
    return spawnSync(functions.predeploy.join(' && '), {
      shell: true,
      cwd: project,
      encoding: 'utf8',
      env: {
        ...process.env,
        RESOURCE_DIR: resource,
        PATH: `${join(process.cwd(), 'node_modules/.bin')}:${process.env.PATH}`,
      },
    });
  };

  const output = join(resource, 'lib/index.js');
  for (const marker of ['initial', 'updated']) {
    const result = build(`export const version = "${marker}";`);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(readFileSync(output, 'utf8').includes(marker));
  }

  const failure = build('export const version: number = "invalid";');
  assert.match(failure.stdout + failure.stderr, /TS2322/);
  assert.ok(failure.status !== null && failure.status > 0);
});
