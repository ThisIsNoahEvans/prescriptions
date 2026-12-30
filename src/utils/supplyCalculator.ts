import { logSafeError } from './safeLog';
import type { Prescription, SupplyInfo } from '../types';
import { civilDayFromLocalDate, civilDayFromStoredDate, civilDayToLocalDate } from './civilDay';
import { currentDeliveries } from './deliveryCorrections';
import { estimateSupply } from './supplyMath';

/**
 * Calculates supply information for a prescription as of the browser's
 * local calendar date. The arithmetic lives in supplyMath.ts, which the
 * scheduled reminder job shares; see that file for the rules (deliveries on
 * their date before the dose, no debt during stock gaps, future deliveries
 * and future starts not counted, per-record lead time).
 *
 * The web app's "today" is the viewer's local date. The reminder job uses
 * its account day instead (functions/src/utils/supplyCalculator.ts).
 * Returned dates are local midnight on the calendar date.
 */
export function calculateSupplyInfo(prescription: Prescription, now: Date = new Date()): SupplyInfo | null {
  if (prescription.asNeeded) return null;
  try {
    const today = civilDayFromLocalDate(now);
    const doseChanges = Array.isArray(prescription.doseChanges)
      ? prescription.doseChanges
          .filter((entry) => entry && typeof entry.effectiveDate?.toDate === 'function')
          .map((entry) => ({
            day: civilDayFromStoredDate(entry.effectiveDate.toDate()),
            dailyDose: entry.dailyDose,
          }))
      : undefined;

    const estimate = estimateSupply(
      {
        startDay: civilDayFromStoredDate(prescription.startDate.toDate()),
        startSupply: prescription.startSupply,
        dailyDose: prescription.dailyDose,
        deliveries: currentDeliveries(prescription.supplyLog, prescription.supplyCorrections).map((delivery) => ({
          day: civilDayFromStoredDate(delivery.date.toDate()),
          quantity: delivery.quantity,
        })),
        doseChanges,
        pauseLog: prescription.pauseLog?.map(date => civilDayFromStoredDate(date.toDate())),
        reorderBufferDays: prescription.reorderBufferDays,
      },
      today
    );

    return {
      currentSupply: estimate.remaining,
      runOutDate: civilDayToLocalDate(estimate.lastDay),
      reorderDate: civilDayToLocalDate(estimate.reorderDay),
      daysRemaining: estimate.daysLeft,
      currentDailyDose: estimate.currentDailyDose,
      hasCoverage: estimate.hasCoverage,
      startsLater: estimate.startsLater,
      gap: estimate.gap,
    };
  } catch (error) {
    logSafeError('SupplyCalc', error);
    // Return safe defaults on error
    return {
      currentSupply: 0,
      runOutDate: new Date(),
      reorderDate: new Date(),
      daysRemaining: 0,
      currentDailyDose: 0,
      hasCoverage: false,
      startsLater: false,
      gap: false,
    };
  }
}
