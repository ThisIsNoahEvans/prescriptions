import { useRef } from 'react';
import { parseCivilDay } from '../utils/civilDay';
import {
  MAX_DOSE_CHANGES,
  type DoseChangeDraft,
  buildDoseSchedulePhases,
  formatDoseLabel,
  formatPhaseDateRange,
  isValidDailyDose,
  suggestNextDoseChangeDate,
} from '../utils/dosage';

interface DoseScheduleEditorProps {
  startDate: string;
  initialDailyDose: string;
  drafts: DoseChangeDraft[];
  onChange: (next: DoseChangeDraft[]) => void;
  disabled?: boolean;
  idPrefix?: string;
}

export function DoseScheduleEditor({
  startDate,
  initialDailyDose,
  drafts,
  onChange,
  disabled = false,
  idPrefix = 'dose-change',
}: DoseScheduleEditorProps) {
  const nextId = useRef(0);

  const handleAddChange = () => {
    if (drafts.length >= MAX_DOSE_CHANGES) return;
    nextId.current += 1;
    onChange([
      ...drafts,
      {
        id: `${idPrefix}-${nextId.current}`,
        effectiveDate: suggestNextDoseChangeDate(startDate, drafts),
        dailyDose: '',
      },
    ]);
  };

  const handleUpdate = (id: string, field: 'effectiveDate' | 'dailyDose', value: string) => {
    onChange(
      drafts.map((draft) => (draft.id === id ? { ...draft, [field]: value } : draft))
    );
  };

  const handleRemove = (id: string) => {
    onChange(drafts.filter((draft) => draft.id !== id));
  };

  const startDay = parseCivilDay(startDate);
  const initialDoseNum = Number(initialDailyDose);
  const parsedDraftChanges = drafts
    .map((draft) => ({
      day: parseCivilDay(draft.effectiveDate.trim()),
      dailyDose: Number(draft.dailyDose.trim()),
    }))
    .filter(
      (entry): entry is { day: number; dailyDose: number } =>
        entry.day !== null &&
        startDay !== null &&
        entry.day > startDay &&
        isValidDailyDose(entry.dailyDose)
    );

  const previewPhases =
    startDay !== null && isValidDailyDose(initialDoseNum) && parsedDraftChanges.length > 0
      ? buildDoseSchedulePhases(startDay, initialDoseNum, parsedDraftChanges)
      : [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">
            Dose Changes (Optional)
          </span>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Add scheduled dose changes, e.g. 2 tablets/day for a week, then 1 tablet/day.
          </p>
        </div>
        <button
          type="button"
          onClick={handleAddChange}
          disabled={disabled || drafts.length >= MAX_DOSE_CHANGES}
          className="px-3 py-1.5 text-sm font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          + Add Dose Change
        </button>
      </div>

      {drafts.length > 0 && (
        <div className="space-y-3">
          {drafts.map((draft, index) => {
            const dateInputId = `${idPrefix}-date-${draft.id}`;
            const doseInputId = `${idPrefix}-dose-${draft.id}`;
            return (
              <div
                key={draft.id}
                className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-3 items-end p-3 bg-gray-50 dark:bg-gray-700/60 rounded-lg border border-gray-200 dark:border-gray-600"
              >
                <div className="min-w-0">
                  <label
                    htmlFor={dateInputId}
                    className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1"
                  >
                    From Date
                  </label>
                  <input
                    type="date"
                    id={dateInputId}
                    value={draft.effectiveDate}
                    onChange={(e) => handleUpdate(draft.id, 'effectiveDate', e.target.value)}
                    disabled={disabled}
                    required
                    className="w-full p-2.5 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white text-sm"
                  />
                </div>
                <div className="min-w-0">
                  <label
                    htmlFor={doseInputId}
                    className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1"
                  >
                    New Daily Dose (Tablets)
                  </label>
                  <input
                    type="number"
                    id={doseInputId}
                    min="0.000001"
                    step="any"
                    value={draft.dailyDose}
                    onChange={(e) => handleUpdate(draft.id, 'dailyDose', e.target.value)}
                    disabled={disabled}
                    required
                    placeholder="e.g., 1 or 0.5"
                    className="w-full p-2.5 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:text-white text-sm"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => handleRemove(draft.id)}
                  disabled={disabled}
                  aria-label={`Remove dose change ${index + 1}`}
                  className="px-3 py-2.5 text-sm font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-800/60 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  Remove
                </button>
              </div>
            );
          })}
        </div>
      )}

      {previewPhases.length > 1 && (
        <div className="p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-800/60">
          <p className="text-xs font-semibold text-blue-900 dark:text-blue-200 mb-1.5">
            Schedule Preview
          </p>
          <ul className="space-y-1 text-xs text-blue-800 dark:text-blue-300">
            {previewPhases.map((phase) => (
              <li key={phase.startDay}>
                <span className="font-medium">{formatPhaseDateRange(phase)}:</span>{' '}
                {formatDoseLabel(phase.dailyDose)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
