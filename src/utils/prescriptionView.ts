import type { Category, Prescription, SupplyInfo } from '../types';
import { normalizeDate } from './dateUtils';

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

/** The reorder date is today or past, or there is no full dose left. As-needed records are never due. */
export function isDueToOrder(info: SupplyInfo | null, now: Date = new Date()): boolean {
  if (!info) return false;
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

  return items
    .filter(({ prescription, supplyInfo }) => {
      const assigned = categories.find((c) => c.id === prescription.categoryId);
      if (view.dueOnly && !isDueToOrder(supplyInfo, now)) return false;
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
          Number(!a.supplyInfo) - Number(!b.supplyInfo) ||
          (a.supplyInfo?.reorderDate.getTime() ?? 0) - (b.supplyInfo?.reorderDate.getTime() ?? 0);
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
