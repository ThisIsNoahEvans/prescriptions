import { useState } from 'react';
import type { Prescription } from '../types';
import { formatDisplayDate, storedDateToLocal } from '../utils/dateUtils';

export function ExpiryInput({ value, onChange }: { value: string; onChange: (date: string) => void }) {
  return (
    <label className="block min-w-0 text-sm font-medium text-gray-700 dark:text-gray-300">
      Expiry date (optional)
      <input
        type="date"
        max="9999-12-31"
        value={value}
        onChange={e => onChange(e.target.value)}
        className="mt-1 block w-full min-w-0 rounded-lg border border-gray-300 bg-white p-3 dark:border-gray-600 dark:bg-gray-700"
      />
      <span className="mt-1 block font-normal">Adds a calendar entry and an email reminder up to 7 days before expiry.</span>
    </label>
  );
}

export type SaveExpiry = (id: string, date: string) => Promise<void>;

export function ExpiryDate({ prescription, onSave }: { prescription: Prescription; onSave?: SaveExpiry }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const date = prescription.expiryDate?.toDate();
  const local = date && storedDateToLocal(date);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const expired = local && local < today;

  if (draft === null) {
    return (
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        {local && (
          <span className={expired ? 'font-semibold text-red-700 dark:text-red-300' : 'text-gray-800 dark:text-gray-100'}>
            {expired ? 'Expired' : 'Expires'} {formatDisplayDate(local)}
          </span>
        )}
        {onSave && (
          <button type="button" className="py-1 text-blue-700 underline dark:text-blue-300"
            aria-label={`${date ? 'Edit' : 'Add'} expiry date for ${prescription.name}`}
            onClick={() => { setFailed(false); setDraft(date?.toISOString().slice(0, 10) ?? ''); }}>
            {date ? 'Edit expiry date' : 'Add expiry date'}
          </button>
        )}
      </div>
    );
  }

  return (
    <form className="mb-4" onSubmit={async e => {
      e.preventDefault();
      if (!onSave || saving) return;
      setSaving(true);
      setFailed(false);
      try {
        await onSave(prescription.id, draft);
        setDraft(null);
      } catch {
        setFailed(true);
      } finally {
        setSaving(false);
      }
    }}>
      <fieldset disabled={saving}>
        <ExpiryInput value={draft} onChange={setDraft} />
        {failed && <p role="alert">Could not save the expiry date. Please try again.</p>}
        <div className="mt-2 flex gap-3 text-sm">
          <button disabled={!date && !draft} className="rounded-lg bg-blue-700 px-3 py-2 text-white disabled:opacity-50">
            {date && !draft ? 'Remove expiry date' : 'Save'}
          </button>
          {date && draft && <button type="button" onClick={() => setDraft('')}>Clear</button>}
          <button type="button" onClick={() => setDraft(null)}>Cancel</button>
        </div>
      </fieldset>
    </form>
  );
}
