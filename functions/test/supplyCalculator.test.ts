import { captureConsole } from './captureConsole.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { calculateSupplyInfo } from '../src/utils/supplyCalculator.ts';
import type { PrescriptionData } from '../src/utils/supplyCalculator.ts';
import { formatCivilDay } from '../src/utils/civilDay.ts';
import { accountDay } from '../src/utils/dateUtils.ts';

// Same fixture table as the web test (tests/supplyCalculator.test.ts), so the
// job and the web app must agree on every case.
interface SupplyCase {
  name: string;
  timeZone?: string;
  today: string;
  record: {
    start: string;
    startSupply: number;
    dailyDose: number;
    deliveries: Array<[string, number]>;
    pauseLog?: string[];
    corrections?: Array<[number, string, number]>;
    doseChanges?: Array<[string, number]>;
    reorderBufferDays?: number;
  };
  expect: Record<string, unknown>;
}

const cases = (JSON.parse(
  readFileSync(join(process.cwd(), '..', 'tests', 'fixtures', 'supplyCases.json'), 'utf8')
) as { cases: SupplyCase[] }).cases;

const ts = (iso: string) =>
  ({ toDate: () => new Date(`${iso}T00:00:00.000Z`) }) as unknown as FirebaseFirestore.Timestamp;

function withTimeZone<T>(timeZone: string, body: () => T): T {
  const previous = process.env.TZ;
  process.env.TZ = timeZone;
  try {
    return body();
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}

for (const c of cases) {
  test(`job: ${c.name}`, () => {
    // The server's own zone must not matter: run in the case's zone too.
    withTimeZone(c.timeZone ?? 'UTC', () => {
      const prescription: PrescriptionData = {
        id: 'doc-a',
        name: 'Synthetic',
        packSize: 28,
        dailyDose: c.record.dailyDose,
        startDate: ts(c.record.start),
        startSupply: c.record.startSupply,
        supplyLog: c.record.deliveries.map(([iso, quantity]) => ({ date: ts(iso), quantity })),
        pauseLog: c.record.pauseLog?.map(ts),
        supplyCorrections: c.record.corrections?.map(([index, iso, quantity], n) => ({
          correctionId: `correction-${n}`, deliveryId: `legacy-${index}`,
          date: ts(iso), quantity, correctedAt: ts(iso),
        })),
        ...(c.record.doseChanges !== undefined && {
          doseChanges: c.record.doseChanges.map(([iso, dailyDose]) => ({
            effectiveDate: ts(iso),
            dailyDose,
          })),
        }),
        ...(c.record.reorderBufferDays !== undefined && { reorderBufferDays: c.record.reorderBufferDays }),
      };
      // The scheduled run time: 09:00 UTC on the account day.
      const now = new Date(`${c.today}T09:00:00.000Z`);

      const info = calculateSupplyInfo(prescription, now);
      assert.equal(formatCivilDay(info.today), c.today);
      assert.deepEqual(
        {
          remaining: info.currentSupply,
          daysLeft: info.daysRemaining,
          lastDay: formatCivilDay(info.lastDay),
          reorderDay: formatCivilDay(info.reorderDay),
          ...(c.expect.currentDailyDose !== undefined && { currentDailyDose: info.currentDailyDose }),
          hasCoverage: info.hasCoverage,
          startsLater: info.startsLater,
          gap: info.gap,
        },
        c.expect
      );
      // Dates for the email templates are 00:00 UTC on the same calendar date.
      assert.equal(info.runOutDate.toISOString().slice(0, 10), c.expect.lastDay);
    });
  });
}

test('the account day is the UTC date of the run, whatever the server zone', () => {
  for (const zone of ['UTC', 'Europe/London', 'America/Los_Angeles', 'Pacific/Auckland']) {
    withTimeZone(zone, () => {
      assert.equal(formatCivilDay(accountDay(new Date('2025-03-30T09:00:00Z'))), '2025-03-30');
      assert.equal(formatCivilDay(accountDay(new Date('2025-03-30T23:59:59Z'))), '2025-03-30');
      assert.equal(formatCivilDay(accountDay(new Date('2025-03-31T00:00:00Z'))), '2025-03-31');
    });
  }
});

test('supply diagnostics omit private fields on success and failure', async () => {
  const record = {
    id: 'private-document', name: 'Synthetic medicine', packSize: 28,
    notes: 'Private note', photoUrls: ['https://example.test/image?token=secret'],
    startDate: ts('2025-01-01'), createdAt: ts('2025-01-01'),
    dailyDose: 1, startSupply: 28, supplyLog: [],
  };
  const now = new Date('2025-01-02T12:00:00Z');
  assert.equal(await captureConsole(() => {
    assert.ok(calculateSupplyInfo(record, now).currentSupply > 0);
  }), '');
  const broken = {
    toDate() {
      throw Object.assign(new Error(JSON.stringify(record)), { code: 'invalid-argument' });
    },
  } as unknown as typeof record.startDate;
  assert.equal(await captureConsole(() => {
    assert.equal(calculateSupplyInfo({ ...record, startDate: broken }, now).currentSupply, 0);
  }), '[SupplyCalc] failed (code: invalid-argument)');
});
