import test from 'node:test';
import assert from 'node:assert/strict';
const unused = 1;
test('deliberate failure', () => assert.equal(1, 2));
