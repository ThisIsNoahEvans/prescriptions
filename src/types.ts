import { Timestamp } from 'firebase/firestore';
import type { DeliveryCorrection, ResolvedDelivery } from './utils/deliveryCorrections';

export interface SupplyLogEntry {
  /**
   * Unique ID of the submitted delivery, shared by retries of that submission.
   * Absent on legacy entries written before #51; iOS writes the same field.
   */
  eventId?: string;
  date: Timestamp;
  quantity: number;
}

/** A correction to one delivery. See utils/deliveryCorrections.ts. */
export type SupplyCorrection = DeliveryCorrection<Timestamp>;

/** A delivery with its latest correction applied. */
export type Delivery = ResolvedDelivery<Timestamp>;

export interface DoseChange {
  /** Calendar date (00:00 UTC) from which this daily dose applies. */
  effectiveDate: Timestamp;
  /** Daily dose in tablets from `effectiveDate` onward. */
  dailyDose: number;
}

export interface MedicationReminder {
  enabled: boolean;
  /** Daily local reminder times in 24-hour "HH:MM" format (1–6 entries, sorted ascending). */
  times: string[];
}

export type DoseStatus = 'taken' | 'skipped';

export interface DoseLog {
  id: string;
  prescriptionId: string;
  prescriptionName: string;
  /** Local calendar date in "YYYY-MM-DD" format. */
  date: string;
  /** Scheduled daily local time in 24-hour "HH:MM" format. */
  scheduledTime: string;
  status: DoseStatus;
  loggedAt: Timestamp;
}

/** The latest order placed for a prescription. See utils/purchaseOrder.ts. */
export interface PurchaseOrder {
  date: Timestamp; // 00:00 UTC on the day the order was placed
  logCount: number; // Length of supplyLog when the order was marked
}

export type TabletShape =
  | 'round'
  | 'oval'
  | 'capsule'
  | 'oblong'
  | 'square'
  | 'diamond'
  | 'triangle';

export type TabletSize = 'small' | 'medium' | 'large';

export interface TabletIcon {
  shape: TabletShape;
  size: TabletSize;
  /** Hex color in #RRGGBB format. */
  color: string;
  /** Optional dividing score line across the tablet face. */
  scored?: boolean;
}

export interface Prescription {
  id: string;
  name: string;
  packSize: number;
  dailyDose: number;
  pauseLog?: Timestamp[]; // Alternating pause and resume dates at UTC midnight.
  asNeeded?: boolean; // When true, dailyDose is zero and there is no forecast.
  doseChanges?: DoseChange[]; // Optional dated changes to dailyDose (e.g., 2/day for a week, then 1/day)
  startDate: Timestamp;
  startSupply: number;
  supplyLog: SupplyLogEntry[]; // Deliveries as first logged; read them with currentDeliveries()
  supplyCorrections?: SupplyCorrection[]; // Later fixes to supplyLog entries, oldest first
  order?: PurchaseOrder; // Latest order; a delivery logged afterwards completes it
  photoUrls?: string[]; // Array of Firebase Storage URLs for medication photos
  categoryId?: string; // Optional category ID
  expiryDate?: Timestamp;
  renewalDate?: Timestamp; // Renew with the doctor by this date (UTC midnight)
  notes?: string; // Optional notes
  emailThresholds?: number[]; // Array of days before run out date to send email reminders (e.g., [10, 5])
  reorderBufferDays?: number; // Number of days before run out date to reorder (based on delivery time, e.g., 10 for 10-day delivery, 1 for next-day)
  medicationReminder?: MedicationReminder; // Optional daily dose reminder times (#11)
  tabletIcon?: TabletIcon; // Optional tablet shape, size, color and score line (#35)
  createdAt: Timestamp;
}

export interface Category {
  id: string;
  name: string;
  color: string; // Hex color code
  createdAt: Timestamp;
}

export interface SupplyInfo {
  currentSupply: number; // Stock left after today's dose
  runOutDate: Date; // Last day with a full dose in stock
  reorderDate: Date; // runOutDate minus the record's lead time
  daysRemaining: number; // Whole days of doses left after today
  currentDailyDose: number; // Daily dose active today (or initial dose before startDate)
  hasCoverage: boolean; // False when stock does not cover one full dose
  startsLater: boolean; // Start date is after today
  gap: boolean; // Stock ran out before a later delivery arrived
}

