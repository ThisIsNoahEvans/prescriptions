import { Timestamp } from 'firebase/firestore';

export interface SupplyLogEntry {
  /**
   * Unique ID of the submitted delivery, shared by retries of that submission.
   * Absent on legacy entries written before #51; iOS writes the same field.
   */
  eventId?: string;
  date: Timestamp;
  quantity: number;
}

export interface DoseChange {
  /** Calendar date (00:00 UTC) from which this daily dose applies. */
  effectiveDate: Timestamp;
  /** Daily dose in tablets from `effectiveDate` onward. */
  dailyDose: number;
}

export interface Prescription {
  id: string;
  name: string;
  packSize: number;
  dailyDose: number;
  doseChanges?: DoseChange[]; // Optional dated changes to dailyDose (e.g., 2/day for a week, then 1/day)
  startDate: Timestamp;
  startSupply: number;
  supplyLog: SupplyLogEntry[];
  photoUrls?: string[]; // Array of Firebase Storage URLs for medication photos
  categoryId?: string; // Optional category ID
  notes?: string; // Optional notes
  emailThresholds?: number[]; // Array of days before run out date to send email reminders (e.g., [10, 5])
  reorderBufferDays?: number; // Number of days before run out date to reorder (based on delivery time, e.g., 10 for 10-day delivery, 1 for next-day)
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

