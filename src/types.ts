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

export interface Prescription {
  id: string;
  name: string;
  packSize: number;
  dailyDose: number;
  startDate: Timestamp;
  startSupply: number;
  supplyLog: SupplyLogEntry[]; // Deliveries as first logged; read them with currentDeliveries()
  supplyCorrections?: SupplyCorrection[]; // Later fixes to supplyLog entries, oldest first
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
  hasCoverage: boolean; // False when stock does not cover one full dose
  startsLater: boolean; // Start date is after today
  gap: boolean; // Stock ran out before a later delivery arrived
}

