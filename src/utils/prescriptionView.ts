import { isPaused } from './supplyMath';
import type { Category, Prescription, SupplyInfo } from '../types';
import { civilDayFromLocalDate } from './civilDay';
import { normalizeDate } from './dateUtils';
import { openOrder } from './purchaseOrder';

// Search, filter and sort for the prescription list. The iPhone app follows the
// same rules in ios/App/PrescriptionList.swift.

export type SortOrder = 'order' | 'name' | 'latest';

export interface ListView {
  query: string;
  sort: SortOrder;
  /** 'all', 'uncategorised' or `category:<id>`. */
  category: string;
  dueOnly: boolean;
}

export const DEFAULT_VIEW: ListView = { query: '', sort: 'order', category: 'all', dueOnly: false };

export interface ListItem {
  prescription: Prescription;
  supplyInfo: SupplyInfo | null;
}

/** An order on its way that has not become late. */
function awaitsDelivery(prescription: Prescription, now: Date): boolean {
  const order = openOrder(prescription, civilDayFromLocalDate(now));
  return order !== null && !order.late;
}

/**
 * The reorder date is today or past, or there is no full dose left, and no order
 * is on its way. As-needed records are never due.
 */
export function isDueToOrder({ prescription, supplyInfo: info }: ListItem, now: Date = new Date()): boolean {
  if (!info || isPaused(prescription) || awaitsDelivery(prescription, now)) return false;
  const today = normalizeDate(now);
  return info.reorderDate <= today || !info.hasCoverage || info.runOutDate < today;
}

/** Ignores case and accents. */
function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** A selected category that no longer exists counts as 'all'. */
export function selectedCategory(category: string, categories: Category[]): string {
  const known = category === 'uncategorised' || categories.some((c) => category === `category:${c.id}`);
  return known ? category : 'all';
}

/** Whether the view hides anything. */
export function isNarrowed(view: ListView, categories: Category[]): boolean {
  return view.query.trim() !== '' || view.dueOnly || selectedCategory(view.category, categories) !== 'all';
}

export function visiblePrescriptions<T extends ListItem>(
  items: T[],
  categories: Category[],
  view: ListView,
  now: Date = new Date()
): T[] {
  const text = fold(view.query.trim());
  const category = selectedCategory(view.category, categories);

  // With an order on its way, the run-out date is the next one to watch.
  const nextDate = ({ prescription, supplyInfo }: T) =>
    (awaitsDelivery(prescription, now) ? supplyInfo?.runOutDate : supplyInfo?.reorderDate)?.getTime() ?? 0;

  return items
    .filter((item) => {
      const { prescription } = item;
      const assigned = categories.find((c) => c.id === prescription.categoryId);
      if (view.dueOnly && !isDueToOrder(item, now)) return false;
      if (category === 'uncategorised' && assigned) return false;
      if (category.startsWith('category:') && category !== `category:${assigned?.id}`) return false;
      return (
        !text ||
        [prescription.name, prescription.notes ?? '', assigned?.name ?? ''].some((value) =>
          fold(value).includes(text)
        )
      );
    })
    .sort((a, b) => {
      let difference = 0;
      if (view.sort === 'order') {
        // Records without a forecast (as needed) come last.
        difference =
          Number(isPaused(a.prescription)) - Number(isPaused(b.prescription)) ||
          Number(!a.supplyInfo) - Number(!b.supplyInfo) ||
          nextDate(a) - nextDate(b);
      } else if (view.sort === 'latest') {
        // A record just added has no server timestamp until the write lands.
        const added = (p: Prescription) => p.createdAt?.toMillis() ?? Number.MAX_SAFE_INTEGER;
        difference = added(b.prescription) - added(a.prescription);
      }
      return (
        difference ||
        a.prescription.name.localeCompare(b.prescription.name, undefined, { numeric: true }) ||
        a.prescription.id.localeCompare(b.prescription.id)
      );
    });
}
