import { useState } from 'react';
import { formatCivilDay, parseCivilDay, type CivilDay } from '../utils/civilDay';
import type { OpenOrder } from '../utils/purchaseOrder';

interface OrderControlsProps {
  name: string;
  order: OpenOrder | null;
  today: CivilDay;
  /** Places an order dated `day`, or cancels it with null. */
  onChange: (day: CivilDay | null) => Promise<void>;
  /** Changes only the date of the open order. */
  onRedate: (day: CivilDay) => Promise<void>;
}

const linkClass = 'text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50';

/** "Mark as ordered", and what can be done with an order not yet delivered. */
export function OrderControls({ name, order, today, onChange, onRedate }: OrderControlsProps) {
  const [isSaving, setIsSaving] = useState(false);
  const [isEditingDate, setIsEditingDate] = useState(false);

  const save = async (action: () => Promise<void>) => {
    setIsSaving(true);
    try {
      await action();
    } finally {
      setIsSaving(false);
    }
  };

  if (!order) {
    return (
      <button type="button" disabled={isSaving} onClick={() => save(() => onChange(today))}
        aria-label={`Mark ${name} as ordered`} className={linkClass}>
        Mark as ordered
      </button>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {isEditingDate ? (
        <input
          type="date"
          aria-label={`Order date for ${name}`}
          autoFocus
          max={formatCivilDay(today)}
          defaultValue={formatCivilDay(order.orderedDay)}
          onBlur={(event) => {
            // Saved on leaving the field: typing a date passes through other valid dates.
            const day = parseCivilDay(event.target.value);
            setIsEditingDate(false);
            if (day !== null && day <= today && day !== order.orderedDay) void save(() => onRedate(day));
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          className="p-1 text-sm border border-gray-300 dark:border-gray-600 rounded-md dark:bg-gray-800 dark:text-white"
        />
      ) : (
        <button type="button" disabled={isSaving} onClick={() => setIsEditingDate(true)}
          aria-label={`Change order date for ${name}`} className={linkClass}>
          Change date
        </button>
      )}
      {order.late && (
        <button type="button" disabled={isSaving} onClick={() => save(() => onChange(today))}
          aria-label={`Order ${name} again`} className={linkClass}>
          Ordered again today
        </button>
      )}
      <button type="button" disabled={isSaving} onClick={() => save(() => onChange(null))}
        aria-label={`Cancel order for ${name}`} className={linkClass}>
        Cancel order
      </button>
    </div>
  );
}
