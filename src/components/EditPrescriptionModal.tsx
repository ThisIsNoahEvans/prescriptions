import { useState, type FormEvent } from 'react';
import { PrescriptionConflict, type PrescriptionDetails } from '../services/prescriptionService';
import { MAX_EMAIL_THRESHOLDS } from '../services/userSettingsService';
import type { Category, Prescription } from '../types';
import { Modal } from './Modal';

interface Props {
  prescription: Prescription;
  categories: Category[];
  onClose: () => void;
  onSave: (details: PrescriptionDetails) => Promise<void>;
}

const field = 'block mt-1 w-full rounded-lg border dark:border-gray-600 dark:bg-gray-700 p-2';

export function EditPrescriptionModal({ prescription, categories, onClose, onSave }: Props) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const days = prescription.emailThresholds?.join(', ') ?? '';
  const buffer = String(prescription.reorderBufferDays ?? 10);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    const read = (key: string) => (form.elements.namedItem(key) as HTMLInputElement).value;
    const name = read('name').trim();
    const packSize = Number(read('packSize'));
    if (!name) return setError('Enter a medication name.');
    if (!Number.isSafeInteger(packSize) || packSize < 1) {
      return setError('Enter a positive whole number of tablets per pack.');
    }
    const details: PrescriptionDetails = {
      name, packSize,
      categoryId: read('categoryId') || undefined,
      notes: read('notes') || undefined,
      reorderBufferDays: prescription.reorderBufferDays,
      emailThresholds: prescription.emailThresholds,
    };
    if (!prescription.asNeeded) {
      if (read('buffer') !== buffer) {
        const value = Number(read('buffer'));
        if (!Number.isSafeInteger(value) || value < 1) {
          return setError('Enter a positive whole number of days to reorder.');
        }
        details.reorderBufferDays = value;
      }
      const input = read('days').trim();
      if (input !== days) {
        const values = input ? input.split(',').map(value => Number(value.trim())) : [];
        if (values.length > MAX_EMAIL_THRESHOLDS || new Set(values).size !== values.length ||
            values.some(value => !Number.isSafeInteger(value) || value < 1)) {
          return setError(`Enter up to ${MAX_EMAIL_THRESHOLDS} different positive whole numbers separated by commas.`);
        }
        details.emailThresholds = values.length ? values.sort((a, b) => b - a) : undefined;
      }
    }

    setSaving(true);
    setError('');
    try {
      await onSave(details);
      onClose();
    } catch (cause) {
      setSaving(false);
      setError(cause instanceof PrescriptionConflict
        ? 'This prescription changed elsewhere. Close and reopen the editor to see the latest details.'
        : 'Could not save changes. Check your connection and try again.');
    }
  }

  return (
    <Modal isOpen onClose={onClose} closeOnBackdropClick={false} contentClassName="p-6 text-gray-900 dark:text-white">
      <form role="dialog" aria-label="Edit prescription" onSubmit={submit}
        onKeyDown={event => { if (event.key === 'Escape' && !saving) onClose(); }}>
        <h2 className="text-2xl font-semibold mb-4">Edit prescription</h2>
        <fieldset disabled={saving} className="grid gap-4">
          <label>Medication name
            <input autoFocus required className={field} name="name" defaultValue={prescription.name} />
          </label>
          <label>Tablets per pack
            <input required type="number" min="1" className={field} name="packSize" defaultValue={prescription.packSize} />
          </label>
          <label>Category
            <select className={field} name="categoryId" defaultValue={prescription.categoryId ?? ''}>
              <option value="">No category</option>
              {prescription.categoryId && !categories.some(c => c.id === prescription.categoryId) &&
                <option value={prescription.categoryId}>Current category (unavailable)</option>}
              {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>Notes
            <textarea className={field} name="notes" defaultValue={prescription.notes} rows={3} />
          </label>
          {!prescription.asNeeded && <>
            <label>Days to reorder
              <input required type="number" min="1" className={field} name="buffer" defaultValue={buffer} />
            </label>
            <label>Email reminders (days before running out)
              <input className={field} name="days" defaultValue={days} placeholder="10, 5" />
              <span className="text-sm text-gray-600 dark:text-gray-300">Separate days with commas. Leave blank to use your defaults.</span>
            </label>
          </>}
          {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
          <div className="flex justify-end gap-3">
            <button type="button" className="px-4 py-2 rounded-lg border" onClick={onClose}>Cancel</button>
            <button type="submit" className="px-4 py-2 rounded-lg bg-blue-700 text-white disabled:opacity-60">
              {saving ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
