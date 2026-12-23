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
        createdAt: ts(c.record.start),
        ...(c.record.reorderBufferDays !== undefined && { reorderBufferDays: c.record.reorderBufferDays }),
      } as Prescription;

      // The browser's clock on the local calendar date `today`.
      const [y, m, d] = c.today.split('-').map(Number);
      const [hh, mm] = (c.localTime ?? '12:00').split(':').map(Number);
      const now = new Date(y, m - 1, d, hh, mm);

      const info = calculateSupplyInfo(prescription, now);
      assert.deepEqual(
        {
          remaining: info.currentSupply,
          daysLeft: info.daysRemaining,
          lastDay: formatCivilDay(civilDayFromLocalDate(info.runOutDate)),
          reorderDay: formatCivilDay(civilDayFromLocalDate(info.reorderDate)),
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
