import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateSupplyInfo, type PrescriptionData } from '../src/utils/supplyCalculator.ts';
import { captureConsole } from './captureConsole.ts';

const SYNTHETIC_ID = 'rxSyntheticDoc0000000001';
const SYNTHETIC_NAME = 'Synthexamol 10mg';

function timestamp(date: Date) {
  return { toDate: () => date } as unknown as PrescriptionData['startDate'];
}

test('failed calculations log a safe code without record details', async () => {
  const broken = {
    id: SYNTHETIC_ID,
    name: SYNTHETIC_NAME,
    packSize: 28,
    dailyDose: 1,
    startDate: {
      toDate: () => {
        throw Object.assign(new Error(`bad ${SYNTHETIC_ID}`), { code: 'invalid-argument' });
      },
    },
    startSupply: 28,
    supplyLog: [],
  } as unknown as PrescriptionData;
  let currentSupply = -1;
  const output = await captureConsole(() => {
    currentSupply = calculateSupplyInfo(broken).currentSupply;
  });
  assert.equal(currentSupply, 0);
  assert.equal(output, '[Supply calculation] failed (code: invalid-argument)');
});

test('successful calculations log nothing', async () => {
  const output = await captureConsole(() => {
    calculateSupplyInfo({
      id: SYNTHETIC_ID,
      name: SYNTHETIC_NAME,
      packSize: 28,
      dailyDose: 1,
      startDate: timestamp(new Date()),
      startSupply: 28,
      supplyLog: [],
    });
  });
  assert.equal(output, '');
});
