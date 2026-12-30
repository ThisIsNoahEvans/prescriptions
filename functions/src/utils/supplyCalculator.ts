import { logSafeError } from './safeLog';
import { civilDayToUtcDate } from './civilDay';
import type { CivilDay } from './civilDay';
import { accountDay, storedDay } from './dateUtils';
import { currentDeliveries } from './deliveryCorrections';
import type { DeliveryCorrection, LoggedDelivery } from './deliveryCorrections';
import { estimateSupply } from './supplyMath';

export interface PrescriptionData {
  id: string;
  name: string;
  packSize: number;
  dailyDose: number;
  pauseLog?: FirebaseFirestore.Timestamp[]; // Alternating pause and resume dates at UTC midnight.
  asNeeded?: boolean; // When true, dailyDose is zero and there is no forecast.
  doseChanges?: Array<{
    effectiveDate: FirebaseFirestore.Timestamp;
    dailyDose: number;
  }>;
  expiryDate?: FirebaseFirestore.Timestamp;
  expiryReminder?: unknown;
  startDate: FirebaseFirestore.Timestamp;
  startSupply: number;
  supplyLog: Array<LoggedDelivery<FirebaseFirestore.Timestamp>>; // As first logged; read with currentDeliveries()
  supplyCorrections?: Array<DeliveryCorrection<FirebaseFirestore.Timestamp>>; // Later fixes to supplyLog entries
  emailThresholds?: number[]; // Array of days before run out date
  order?: unknown; // Latest order; see utils/purchaseOrder.ts
  reorderBufferDays?: number; // Number of days before run out date to reorder (based on delivery time)
  reorderReminder?: unknown; // Last reorder reminder sent; written only by the job (see SentReorderReminder)
  runOutReminder?: unknown; // Last run-out reminder sent; written only by the job (see SentRunOutReminder)
}

export interface SupplyInfo {
  currentSupply: number; // Stock left after the account day's dose
  runOutDate: Date; // Last day with a full dose in stock (00:00 UTC on that date)
  reorderDate: Date; // runOutDate minus the record's lead time (00:00 UTC)
  daysRemaining: number; // Whole days of doses left after the account day
  currentDailyDose: number; // Daily dose active on the account day (or initial dose before startDate)
  today: CivilDay; // The account day the estimate is for
  lastDay: CivilDay; // runOutDate as a calendar date
  reorderDay: CivilDay; // reorderDate as a calendar date
  hasCoverage: boolean; // False when stock does not cover one full dose
  startsLater: boolean; // Start date is after the account day
  gap: boolean; // Stock ran out before a later delivery arrived
}

/**
 * Calculates supply information for a prescription as of the account day
 * (see ACCOUNT_TIME_ZONE in dateUtils.ts). The arithmetic lives in
 * supplyMath.ts, which the web app shares byte for byte, so the web and the
 * job agree for the same calendar date. Returned Dates are 00:00 UTC on the
 * calendar date, which formats correctly in UTC.
 */
export function calculateSupplyInfo(prescription: PrescriptionData, now: Date = new Date()): SupplyInfo {
  const today = accountDay(now);
  try {
    const doseChanges = Array.isArray(prescription.doseChanges)
      ? prescription.doseChanges
          .filter((entry) => entry && typeof entry.effectiveDate?.toDate === 'function')
          .map((entry) => ({
            day: storedDay(entry.effectiveDate),
            dailyDose: entry.dailyDose,
          }))
      : undefined;

    const estimate = estimateSupply(
      {
        startDay: storedDay(prescription.startDate),
        startSupply: prescription.startSupply,
        dailyDose: prescription.dailyDose,
        deliveries: currentDeliveries(prescription.supplyLog, prescription.supplyCorrections).map((delivery) => ({
          day: storedDay(delivery.date),
          quantity: delivery.quantity,
        })),
        doseChanges,
        pauseLog: prescription.pauseLog?.map(storedDay),
        reorderBufferDays: prescription.reorderBufferDays,
      },
      today
    );

    return {
      currentSupply: estimate.remaining,
      runOutDate: civilDayToUtcDate(estimate.lastDay),
      reorderDate: civilDayToUtcDate(estimate.reorderDay),
      daysRemaining: estimate.daysLeft,
      currentDailyDose: estimate.currentDailyDose,
      today,
      lastDay: estimate.lastDay,
      reorderDay: estimate.reorderDay,
      hasCoverage: estimate.hasCoverage,
      startsLater: estimate.startsLater,
      gap: estimate.gap,
    };
  } catch (error) {
    logSafeError('SupplyCalc', error);
    return {
      currentSupply: 0,
      runOutDate: civilDayToUtcDate(today),
      reorderDate: civilDayToUtcDate(today),
      daysRemaining: 0,
      currentDailyDose: 0,
      today,
      lastDay: today,
      reorderDay: today,
      hasCoverage: false,
      startsLater: false,
      gap: false,
    };
  }
}
