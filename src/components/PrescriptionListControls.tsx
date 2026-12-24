import { useId } from 'react';
import type { Category } from '../types';
import { DEFAULT_VIEW, isNarrowed, selectedCategory, type ListView, type SortOrder } from '../utils/prescriptionView';

interface PrescriptionListControlsProps {
  view: ListView;
  onChange: (view: ListView) => void;
  categories: Category[];
  dueCount: number;
  shown: number;
  total: number;
}

const FIELD =
  'w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-blue-500';
const LABEL = 'block text-sm font-medium text-gray-600 dark:text-gray-400 mb-1';

export function PrescriptionListControls({
  view,
  onChange,
  categories,
  dueCount,
  shown,
  total,
}: PrescriptionListControlsProps) {
  // The desktop and mobile layouts are both mounted, so ids must be unique.
  const id = useId();
  const category = selectedCategory(view.category, categories);
  const narrowed = isNarrowed(view, categories);

  return (
    <div role="search" className="space-y-3">
      <div className="grid grid-cols-2 sm:grid-cols-[2fr_1fr_1fr] gap-3">
        <div className="col-span-2 sm:col-span-1">
          <label htmlFor={`${id}-query`} className={LABEL}>Search</label>
          <input
            id={`${id}-query`}
            type="search"
            value={view.query}
            onChange={(event) => onChange({ ...view, query: event.target.value })}
            placeholder="Name, category or note"
            className={FIELD}
          />
        </div>
        <div>
          <label htmlFor={`${id}-sort`} className={LABEL}>Sort by</label>
          <select
            id={`${id}-sort`}
            value={view.sort}
            onChange={(event) => onChange({ ...view, sort: event.target.value as SortOrder })}
            className={FIELD}
          >
            <option value="order">Order date</option>
            <option value="name">Name</option>
            <option value="latest">Recently added</option>
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-category`} className={LABEL}>Category</label>
          <select
            id={`${id}-category`}
            value={category}
            onChange={(event) => onChange({ ...view, category: event.target.value })}
            className={FIELD}
          >
            <option value="all">All categories</option>
            {[...categories]
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((item) => (
                <option key={item.id} value={`category:${item.id}`}>{item.name}</option>
              ))}
            <option value="uncategorised">Uncategorised</option>
          </select>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button
          type="button"
          aria-pressed={view.dueOnly}
          onClick={() => onChange({ ...view, dueOnly: !view.dueOnly })}
          className={`rounded-full border px-4 py-1.5 text-sm font-medium transition-colors ${
            view.dueOnly
              ? 'border-blue-600 bg-blue-600 text-white'
              : 'border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200'
          }`}
        >
          Due to order ({dueCount})
        </button>
        <p role="status" className="text-sm text-gray-600 dark:text-gray-400">
          {narrowed ? `Showing ${shown} of ${total}` : `${total} ${total === 1 ? 'prescription' : 'prescriptions'}`}
        </p>
        {narrowed && (
          <button
            type="button"
            onClick={() => onChange({ ...DEFAULT_VIEW, sort: view.sort })}
            className="text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline"
          >
            Clear filters
          </button>
        )}
      </div>
    </div>
  );
}
