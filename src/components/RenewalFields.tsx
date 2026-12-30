import { useState } from 'react';
import { formatDisplayDate, storedDateToLocal } from '../utils/dateUtils';
import { renewalAfterMonths } from '../utils/renewal';

const field = 'mt-1 block w-full min-w-0 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-2';

interface Props {
  value: string;
  onChange: (date: string) => void;
  initialStart: string;
  required?: boolean;
}

export function RenewalFields({ value, onChange, initialStart, required }: Props) {
  const [manualDate, setManualDate] = useState<string | null>(null);
  const calculate = manualDate !== null;
  const [start, setStart] = useState(initialStart);
  const [months, setMonths] = useState('');

  // Firestore timestamps stop at the end of year 9999.
  const [year, month] = start.split('-').map(Number);
  const maxMonths = start ? (9999 - year) * 12 + 12 - month : undefined;

  return (
    <fieldset className="min-w-0 space-y-2 text-sm text-gray-800 dark:text-gray-200">
      <legend className="font-medium">Renew with doctor{!required && ' (optional)'}</legend>
      {calculate ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <label className="min-w-0">Prescribed on
              <input className={field} type="date" required max="9999-12-31" value={start}
                onChange={e => {
                  setStart(e.target.value);
                  onChange(renewalAfterMonths(e.target.value, Number(months)));
                }} />
            </label>
            <label>Valid for (months)
              <input className={field} type="number" required min="1" max={maxMonths} step="1" value={months}
                onChange={e => {
                  setMonths(e.target.value);
                  onChange(renewalAfterMonths(start, Number(e.target.value)));
                }} />
            </label>
          </div>
          <p aria-live="polite">{value
            ? 'Renew by ' + formatDisplayDate(storedDateToLocal(new Date(value)))
            : 'Enter a date and a whole number of months to calculate the deadline.'}</p>
        </>
      ) : (
        <input className={field} aria-label="Renew with doctor by" type="date" max="9999-12-31"
          required={required} value={value} onChange={e => onChange(e.target.value)} />
      )}
      <button type="button" className="text-blue-700 dark:text-blue-300 hover:underline"
        onClick={() => {
          if (!calculate) {
            setManualDate(value);
            setStart(initialStart);
            setMonths('');
            onChange('');
          } else {
            onChange(value || manualDate);
            setManualDate(null);
          }
        }}>
        {calculate ? 'Enter deadline directly' : 'Calculate from prescription date'}
      </button>
    </fieldset>
  );
}
