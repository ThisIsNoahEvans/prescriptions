import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { base, run } from '../../scripts/storage-release.mjs';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const policy = read('storage.rules');
const candidate = policy.replace('function verifiedOwner()', '// reviewed change\n      function verifiedOwner()');
const release = 'projects/ine-things/releases/firebase.storage/ine-things.firebasestorage.app';
const rulesets = 'projects/ine-things/rulesets';
const next = rulesets + '/next';

function service(initial = base) {
  const state = { active: initial, time: 1, writes: [], sources: new Map([[base, policy], [next, candidate]]) };
  state.request = async (path, method = 'GET', body) => {
    if (method !== 'GET') state.writes.push(method);
    if (method === 'POST') {
      assert.equal(path, rulesets);
      assert.deepEqual(body.source.files, [{ name: 'storage.rules', content: candidate }]);
      state.afterCreate?.();
      return { name: next };
    }
    if (method === 'PATCH') {
      assert.equal(path, release);
      assert.equal(body.release.name, release);
      state.active = body.release.rulesetName;
      state.time++;
      state.afterPublish?.();
      return body.release;
    }
    if (path === release) return { rulesetName: state.active, updateTime: state.time };
    assert.ok(state.sources.has(path));
    return { source: { files: [{ name: 'storage.rules', content: state.sources.get(path) }] } };
  };
  return state;
}

test('both Firebase configs refuse direct bucket deployment before requesting credentials', () => {
  for (const config of ['firebase.json', 'firebase.delivery.json']) {
    const { storage } = JSON.parse(read(config));
    assert.equal(storage.rules, 'storage.rules');
    assert.deepEqual(storage.predeploy, ['node scripts/storage-release.mjs']);
  }
  const hook = spawnSync(process.execPath, ['scripts/storage-release.mjs'], { cwd: root, encoding: 'utf8' });
  assert.equal(hook.status, 1);
  assert.match(hook.stderr, /Shared Storage/);
});

test('preflight and already deployed sources never write', async () => {
  const api = service();
  await run(api.request, candidate, 'check');
  await run(api.request, policy, 'deploy');
  assert.deepEqual(api.writes, []);
});

test('an unreviewed live version blocks deployment even for prescription-only drift', async () => {
  const api = service(next);
  await assert.rejects(run(api.request, policy, 'deploy'), /Live rules have changed/);
  assert.deepEqual(api.writes, []);
});

test('protect every shared path, helper, prescription match and default denial', async () => {
  const api = service();
  for (const value of ['/users/', '/shares/', '/passports/', 'isOwner', '/prescriptions/', 'if false']) {
    await assert.rejects(run(api.request, policy.replace(value, 'removed'), 'deploy'), /Refusing|prescription match/);
  }
  await assert.rejects(run(api.request, policy.replace('function verifiedOwner()', 'match /extra'), 'deploy'),
    /ambiguous/);
  assert.deepEqual(api.writes, []);
});

test('a concurrent release change stops publication after creating the draft', async () => {
  const api = service();
  api.afterCreate = () => api.time++;
  await assert.rejects(run(api.request, candidate, 'deploy'), /changed during deployment/);
  assert.deepEqual(api.writes, ['POST']);
});

test('publish, verify, retry and restore only the recorded deployment', async () => {
  const api = service();
  await run(api.request, candidate, 'deploy');
  assert.equal(api.active, next);
  await run(api.request, candidate, 'deploy');
  await assert.rejects(run(api.request, candidate, 'rollback', 'wrong'), /no longer matches/);
  await assert.rejects(run(api.request, policy, 'rollback', 'next'), /no longer matches/);
  await run(api.request, candidate, 'rollback', 'next');
  assert.equal(api.active, base);
  assert.deepEqual(api.writes, ['POST', 'PATCH', 'PATCH']);
});

test('rollback cannot remove another app’s changes', async () => {
  const api = service(next);
  api.sources.set(base, policy.replace('/shares/', '/legacy/'));
  await assert.rejects(run(api.request, candidate, 'rollback', 'next'), /Refusing/);
  assert.deepEqual(api.writes, []);
});

test('an unexpected draft cannot be published', async () => {
  const api = service();
  api.sources.set(next, policy);
  await assert.rejects(run(api.request, candidate, 'deploy'), /Draft Storage rules/);
  assert.deepEqual(api.writes, ['POST']);
});

test('verify the published bytes even if the release points at the expected version', async () => {
  const api = service();
  api.afterPublish = () => api.sources.set(next, policy);
  await assert.rejects(run(api.request, candidate, 'deploy'), /Published Storage rules/);
});
