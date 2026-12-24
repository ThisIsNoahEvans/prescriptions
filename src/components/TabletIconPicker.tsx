import type { TabletIcon, TabletShape, TabletSize } from '../types';
import {
  DEFAULT_TABLET_ICON,
  TABLET_COLORS,
  TABLET_SHAPES,
  TABLET_SIZES,
  formatTabletIconLabel,
  supportsScoreLine,
} from '../utils/tabletIcon';
import { TabletIconSvg } from './TabletIconSvg';

interface TabletIconPickerProps {
  value: TabletIcon;
  onChange: (next: TabletIcon) => void;
  disabled?: boolean;
  idPrefix?: string;
}

export function TabletIconPicker({
  value,
  onChange,
  disabled = false,
  idPrefix = 'tablet-icon',
}: TabletIconPickerProps) {
  const canScore = supportsScoreLine(value.shape);
  const current = value ?? DEFAULT_TABLET_ICON;

  const setShape = (shape: TabletShape) => {
    onChange({
      ...current,
      shape,
      scored: supportsScoreLine(shape) ? current.scored : false,
    });
  };

  const setSize = (size: TabletSize) => {
    onChange({ ...current, size });
  };

  const setColor = (color: string) => {
    onChange({ ...current, color });
  };

  const setScored = (scored: boolean) => {
    onChange({ ...current, scored });
  };

  return (
    <div className="space-y-4">
      {/* Live preview */}
      <div className="flex items-center gap-4 p-3.5 bg-gray-50 dark:bg-gray-700/70 rounded-lg border border-gray-200 dark:border-gray-600">
        <div className="w-14 h-14 flex items-center justify-center rounded-lg bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 flex-shrink-0">
          <TabletIconSvg icon={current} className="w-11 h-11" />
        </div>
        <div className="min-w-0">
          <p className="text-xs font-medium text-gray-500 dark:text-gray-400">Preview</p>
          <p className="text-sm font-medium text-gray-900 dark:text-white mt-0.5 break-words">
            {formatTabletIconLabel(current)}
          </p>
        </div>
      </div>

      {/* Shape */}
      <div>
        <span className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
          Shape
        </span>
        <div className="grid grid-cols-4 sm:grid-cols-7 gap-2" role="group" aria-label="Tablet shape">
          {TABLET_SHAPES.map((option) => {
            const selected = current.shape === option.value;
            return (
              <button
                key={option.value}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                onClick={() => setShape(option.value)}
                className={`flex flex-col items-center justify-center gap-1 p-2 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 ${
                  selected
                    ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-200 ring-1 ring-blue-500'
                    : 'border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-600'
                }`}
              >
                <TabletIconSvg
                  icon={{
                    shape: option.value,
                    size: 'medium',
                    color: current.color,
                    scored: option.supportsScore && Boolean(current.scored),
                  }}
                  className="w-7 h-7"
                  decorative
                />
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Size */}
      <div>
        <span className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
          Size
        </span>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="Tablet size">
          {TABLET_SIZES.map((option) => {
            const selected = current.size === option.value;
            return (
              <button
                key={option.value}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                onClick={() => setSize(option.value)}
                className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg border text-sm font-medium transition-colors disabled:opacity-50 ${
                  selected
                    ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-200 ring-1 ring-blue-500'
                    : 'border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-600'
                }`}
              >
                <TabletIconSvg
                  icon={{
                    shape: current.shape,
                    size: option.value,
                    color: current.color,
                    scored: canScore && Boolean(current.scored),
                  }}
                  className="w-7 h-7"
                  decorative
                />
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Color */}
      <div>
        <span className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
          Color
        </span>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Tablet color">
          {TABLET_COLORS.map((color) => {
            const selected = current.color.toUpperCase() === color.hex.toUpperCase();
            return (
              <button
                key={color.hex}
                type="button"
                disabled={disabled}
                aria-label={color.name}
                aria-pressed={selected}
                title={color.name}
                onClick={() => setColor(color.hex)}
                className={`w-8 h-8 rounded-full border transition-transform focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-gray-800 disabled:opacity-50 ${
                  selected
                    ? 'border-blue-600 ring-2 ring-blue-500 ring-offset-1 dark:ring-offset-gray-800 scale-110'
                    : 'border-gray-400 dark:border-gray-500 hover:scale-105'
                }`}
                style={{ backgroundColor: color.hex }}
              />
            );
          })}
        </div>
      </div>

      {/* Score line */}
      {canScore && (
        <label
          htmlFor={`${idPrefix}-scored`}
          className="flex items-center gap-2.5 cursor-pointer select-none"
        >
          <input
            id={`${idPrefix}-scored`}
            type="checkbox"
            checked={Boolean(current.scored)}
            disabled={disabled}
            onChange={(e) => setScored(e.target.checked)}
            className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <span className="text-sm text-gray-700 dark:text-gray-300">
            Show score line across tablet
          </span>
        </label>
      )}
    </div>
  );
}
