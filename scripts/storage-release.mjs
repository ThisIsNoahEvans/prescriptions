// The Rules API replaces a whole bucket policy, including TravelMapper's paths.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const project = 'ine-things';
const bucket = 'ine-things.firebasestorage.app';
const release = `projects/${project}/releases/firebase.storage/${bucket}`;
const rulesets = `projects/${project}/rulesets`;
// Pin the immutable starting version in the PR that changes storage.rules.
export const base = `${rulesets}/50ee3f52-ce95-46a3-ab58-10f9d8380610`;

function sharedPolicy(source) {
  // Only the body of the existing prescription match may vary. Fail closed
  // on layout changes or additional matches instead of guessing boundaries.
  const header = '\n    match /prescriptions/{userId}/{prescriptionId}/{fileName} {\n';
  const parts = source.split(header);
  const end = parts[1]?.indexOf('\n    }\n');
  if (parts.length !== 2 || end < 0 || /\bmatch\s/.test(parts[1].slice(0, end))) {
    throw new Error('Missing or ambiguous prescription match');
  }
  return parts[0] + header + parts[1].slice(end);
}

async function readSource(request, name) {
  if (!name.startsWith(rulesets + '/')) throw new Error('Unexpected ruleset project');
  const { source } = await request(name);
  if (source.files.length !== 1 || source.files[0].name !== 'storage.rules') {
    throw new Error('Unexpected shared ruleset files');
  }
  return source.files[0].content;
}

export async function run(request, candidate, command, rollbackFrom) {
  if (!['check', 'deploy', 'rollback'].includes(command)) throw new Error('Unknown Storage command');
  const current = await request(release);
  const live = await readSource(request, current.rulesetName);
  const rollback = command === 'rollback';
  const target = rollback ? await readSource(request, base) : candidate;
  console.log('Current Storage ruleset', current.rulesetName, current.updateTime);
  if (rollback) {
    if (current.rulesetName !== `${rulesets}/${rollbackFrom}` || live !== candidate) {
      throw new Error('Live release no longer matches the deployment to roll back');
    }
  } else if (live !== candidate && current.rulesetName !== base) {
    throw new Error('Live rules have changed. Review the new release before updating the base');
  }

  if (sharedPolicy(live) !== sharedPolicy(target)) {
    throw new Error('Refusing to replace TravelMapper paths, shared helpers or fallback rules');
  }
  if (live === target) {
    console.log('Live source matches. No changes needed.');
    return;
  }
  if (command === 'check') {
    console.log('Only the prescription match differs from the reviewed base.');
    return;
  }

  let next = base;
  if (!rollback) {
    const created = await request(rulesets, 'POST', {
      source: { files: [{ name: 'storage.rules', content: candidate }] },
    });
    next = created.name;
    if (await readSource(request, next) !== candidate) {
      throw new Error('Draft Storage rules differ from the reviewed source');
    }
  }
  console.log('Target Storage ruleset', next);
  // Creating the immutable ruleset can take time. Recheck under the shared
  // deployment lock immediately before moving the live release pointer.
  const latest = await request(release);
  if (latest.rulesetName !== current.rulesetName || latest.updateTime !== current.updateTime) {
    throw new Error('Storage release changed during deployment');
  }
  await request(release, 'PATCH', { release: { name: release, rulesetName: next } });
  const published = await request(release);
  if (published.rulesetName !== next || await readSource(request, next) !== target) {
    throw new Error('Published Storage rules do not match the target. Check the live release immediately');
  }
  console.log('Verified published Storage ruleset', next);
}

// The Firebase predeploy hook must also fail closed on older Node versions.
if (import.meta.main === undefined) throw new Error('Storage releases require Node 22.18+ or 24.2+');
if (import.meta.main) {
  const [command, rollbackFrom, ...extra] = process.argv.slice(2);
  if (!['check', 'deploy', 'rollback'].includes(command) || extra.length ||
      (command === 'rollback') !== Boolean(rollbackFrom)) {
    console.error('Shared Storage requires node scripts/storage-release.mjs check, deploy or rollback <ruleset-id>. See docs/shared-storage.md');
    process.exit(1);
  }
  const token = execFileSync('gcloud', ['auth', 'application-default', 'print-access-token'], {
    encoding: 'utf8',
  }).trim();
  const request = async (path, method = 'GET', body) => {
    const response = await fetch(`https://firebaserules.googleapis.com/v1/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'x-goog-user-project': project,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`${method} ${path} failed with HTTP ${response.status}`);
    return response.json();
  };
  await run(request, readFileSync(new URL('../storage.rules', import.meta.url), 'utf8'), command, rollbackFrom);
}
