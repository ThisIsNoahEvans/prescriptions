import { useState } from 'react';
import { Timestamp } from 'firebase/firestore';
import { formatDisplayDate, storedDateToLocal } from '../utils/dateUtils';
import { civilDayFromStoredDate, formatCivilDay, type CivilDay } from '../utils/civilDay';
import { RenewalFields } from './RenewalFields';

interface Props {
  name: string;
  date?: Timestamp;
  today: CivilDay;
  onSave: (value: Timestamp | null) => Promise<void>;
}

export function RenewalControls({ name, date, today, onSave }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const day = date ? civilDayFromStoredDate(date.toDate()) : null;
  const action = 'font-medium text-blue-700 dark:text-blue-300 hover:underline';

  async function save(value: string | null) {
    setSaving(true);
    setError(false);
    try {
      await onSave(value ? Timestamp.fromDate(new Date(value)) : null);
      setDraft(null);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  if (draft !== null) {
    return (
      <form className="mb-4" onSubmit={e => {
        e.preventDefault();
        if (draft) void save(draft);
      }}>
        <fieldset disabled={saving} className="min-w-0 rounded-lg bg-gray-50 dark:bg-gray-700 p-3 text-sm">
          <RenewalFields required value={draft} initialStart={formatCivilDay(today)} onChange={setDraft} />
          {error && <p role="alert" className="text-red-700 dark:text-red-300">Could not save renewal date. Try again.</p>}
          <div className="mt-3 flex flex-wrap gap-4">
            <button className={action} disabled={!draft} type="submit">Save date</button>
            <button className={action} type="button" onClick={() => setDraft(null)}>Cancel</button>
            {date && <button type="button" className="text-red-700 dark:text-red-300"
              onClick={() => void save(null)}>Remove date</button>}
          </div>
        </fieldset>
      </form>
    );
  }

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-sm">
      {date && day !== null && (
        <p className={day <= today ? 'font-semibold text-red-700 dark:text-red-300' : 'text-gray-800 dark:text-gray-200'}>
          Renew with doctor by {formatDisplayDate(storedDateToLocal(date.toDate()))}
          {day < today ? ' (overdue)' : day === today ? ' (due today)' : ''}
        </p>
      )}
      <button type="button" className={action} aria-label={(date ? 'Edit' : 'Set') + ' renewal date for ' + name}
        onClick={() => {
          setError(false);
          setDraft(day === null ? '' : formatCivilDay(day));
        }}>
        {date ? 'Edit renewal' : 'Set renewal date'}
      </button>
    </div>
  );
}
