import { captureConsole } from './support/captureConsole.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Timestamp } from 'firebase/firestore';
import type { Prescription } from '../src/types.ts';
import { calculateSupplyInfo } from '../src/utils/supplyCalculator.ts';
import { civilDayFromLocalDate, formatCivilDay } from '../src/utils/civilDay.ts';
import { inTimeZone, loadSupplyCases, storedDate } from './support/supplyFixtures.ts';

const ts = (iso: string) => ({ toDate: () => storedDate(iso) }) as unknown as Timestamp;

for (const c of loadSupplyCases()) {
  test(`web: ${c.name}`, () => {
    inTimeZone(c.timeZone ?? 'UTC', () => {
      const prescription = {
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
        createdAt: ts(c.record.start),
        ...(c.record.reorderBufferDays !== undefined && { reorderBufferDays: c.record.reorderBufferDays }),
      } as Prescription;

      // The browser's clock on the local calendar date `today`.
      const [y, m, d] = c.today.split('-').map(Number);
      const [hh, mm] = (c.localTime ?? '12:00').split(':').map(Number);
      const now = new Date(y, m - 1, d, hh, mm);

      const info = calculateSupplyInfo(prescription, now);
      assert.ok(info);
      assert.deepEqual(
        {
          remaining: info.currentSupply,
          daysLeft: info.daysRemaining,
          lastDay: formatCivilDay(civilDayFromLocalDate(info.runOutDate)),
          reorderDay: formatCivilDay(civilDayFromLocalDate(info.reorderDate)),
          ...(c.expect.currentDailyDose !== undefined && { currentDailyDose: info.currentDailyDose }),
          hasCoverage: info.hasCoverage,
          startsLater: info.startsLater,
          gap: info.gap,
        },
        c.expect
      );
      // Returned dates are local midnight, so UI code using local getters
      // sees the right calendar date.
      assert.equal(info.runOutDate.getHours(), 0);
    });
  });
}

test('supply diagnostics omit private fields on success and failure', async () => {
  const record = {
    id: 'private-document', name: 'Synthetic medicine', packSize: 28,
    notes: 'Private note', photoUrls: ['https://example.test/image?token=secret'],
    startDate: ts('2025-01-01'), createdAt: ts('2025-01-01'),
    dailyDose: 1, startSupply: 28, supplyLog: [],
  };
  const now = new Date('2025-01-02T12:00:00Z');
  assert.equal(await captureConsole(() => {
    assert.ok(calculateSupplyInfo(record, now)!.currentSupply > 0);
  }), '');
  const broken = {
    toDate() {
      throw Object.assign(new Error(JSON.stringify(record)), { code: 'invalid-argument' });
    },
  } as unknown as typeof record.startDate;
  assert.equal(await captureConsole(() => {
    assert.equal(calculateSupplyInfo({ ...record, startDate: broken }, now)!.currentSupply, 0);
  }), '[SupplyCalc] failed (code: invalid-argument)');
});
