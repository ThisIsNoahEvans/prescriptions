// Static checks on firestore.rules that need no emulator or Java.
// They catch structural slips and a return of the #54 hasAll() update pattern;
// rules behaviour is covered by rules.test.mjs in the emulator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('../../firestore.rules', import.meta.url)), 'utf8');
// Drop comments and string contents so brackets inside them are ignored.
const code = source
  .replace(/\/\/.*$/gm, '')
  .replace(/'(?:[^'\\\n]|\\.)*'/g, "''");

test('brackets, braces and parentheses are balanced', () => {
  const pairs = { ')': '(', ']': '[', '}': '{' };
  const stack = [];
  code.split('\n').forEach((line, index) => {
    for (const ch of line) {
      if ('([{'.includes(ch)) stack.push({ ch, line: index + 1 });
      else if (ch in pairs) {
        const open = stack.pop();
        assert.ok(open && open.ch === pairs[ch], `unexpected "${ch}" on line ${index + 1}`);
      }
    }
  });
  assert.deepEqual(stack, [], 'unclosed bracket');
});

test('every called helper function is defined', () => {
  const defined = new Set([...code.matchAll(/function\s+(\w+)\s*\(/g)].map((m) => m[1]));
  const builtins = new Set([
    'diff', 'affectedKeys', 'hasOnly', 'hasAll', 'hasAny', 'keys', 'size', 'get', 'match',
    'service', 'exists', 'matches',
  ]);
  const calls = [...code.matchAll(/(?<![.\w])(\w+)\s*\(/g)]
    .map((m) => m[1])
    .filter((name) => !['function', 'if', 'match', 'return'].includes(name));
  for (const name of calls) {
    assert.ok(defined.has(name) || builtins.has(name), `${name}() is called but not defined`);
  }
});

test('no update condition accepts extra keys via affectedKeys().hasAll()', () => {
  assert.doesNotMatch(code, /affectedKeys\(\)\s*\.\s*hasAll/);
  assert.doesNotMatch(code, /changed\s*\.\s*hasAll/);
});

test('prescription and category updates go through hasOnly() validators', () => {
  // Function bodies from the raw source, so the quoted key names are kept.
  const body = (name) => {
    const start = source.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `${name} is missing`);
    return source.slice(start, source.indexOf('\n    }', start));
  };
  assert.match(source, /allow update: if isOwner\(userId\) && isValidPrescriptionUpdate\(\);/);
  assert.match(source, /allow update: if isOwner\(userId\) && isValidCategoryUpdate\(\);/);
  const keys = (fn) => [...body(fn).matchAll(/changed\.hasOnly\(\[([^\]]*)\]\)/g)]
    .flatMap((m) => m[1].split(',').map((k) => k.trim().replace(/'/g, '')));

  const prescriptionKeys = keys('isValidPrescriptionUpdate');
  assert.deepEqual(
    [...new Set(prescriptionKeys)].sort(),
    ['categoryId', 'doseChanges', 'emailThresholds', 'expiryDate', 'medicationReminder', 'name', 'notes', 'order', 'packSize', 'pauseLog', 'photoUrls', 'renewalDate', 'reorderBufferDays', 'supplyCorrections', 'supplyLog', 'tabletIcon'],
  );
  assert.deepEqual([...new Set(keys('isValidCategoryUpdate'))].sort(), ['color', 'name']);
});

test('prescription and category creates go through hasOnly() validators', () => {
  assert.match(source, /allow create: if isOwner\(userId\) && isValidPrescriptionCreate\(request\.resource\.data\);/);
  assert.match(source, /allow create: if isOwner\(userId\) && isValidCategoryCreate\(request\.resource\.data\);/);
  for (const name of ['isValidPrescriptionCreate', 'isValidCategoryCreate']) {
    const start = source.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `${name} is missing`);
    assert.match(source.slice(start, source.indexOf('\n    }', start)), /data\.keys\(\)\.hasOnly\(\[/);
  }
  assert.doesNotMatch(source, /allow write:/);
});

test('signed-out access and the catch-all stay denied', () => {
  assert.match(source, /function isOwner\(userId\) \{\s*return isAuthenticated\(\) && request\.auth\.uid == userId\s*&& request\.auth\.token\.email_verified == true;/);
  assert.match(source, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  for (const m of source.matchAll(/allow [\w, ]+: if ([^;]+);/g)) {
    if (m[1].trim() === 'false') continue;
    assert.match(m[1], /^\s*isOwner\(userId\)/, `rule does not start with isOwner: ${m[0]}`);
  }
});
