import type { TabletIcon, TabletShape, TabletSize } from '../types';

export interface TabletShapeOption {
  value: TabletShape;
  label: string;
  supportsScore: boolean;
}

export interface TabletSizeOption {
  value: TabletSize;
  label: string;
  /** Visual scale factor within the icon viewBox so sizes read clearly. */
  scale: number;
}

export interface TabletColorOption {
  hex: string;
  name: string;
}

export const TABLET_SHAPES: readonly TabletShapeOption[] = [
  { value: 'round', label: 'Round', supportsScore: true },
  { value: 'oval', label: 'Oval', supportsScore: true },
  { value: 'capsule', label: 'Capsule', supportsScore: false },
  { value: 'oblong', label: 'Oblong', supportsScore: true },
  { value: 'square', label: 'Square', supportsScore: true },
  { value: 'diamond', label: 'Diamond', supportsScore: true },
  { value: 'triangle', label: 'Triangle', supportsScore: false },
] as const;

export const TABLET_SIZES: readonly TabletSizeOption[] = [
  { value: 'small', label: 'Small', scale: 0.68 },
  { value: 'medium', label: 'Medium', scale: 0.86 },
  { value: 'large', label: 'Large', scale: 1.0 },
] as const;

export const TABLET_COLORS: readonly TabletColorOption[] = [
  { hex: '#FFFFFF', name: 'White' },
  { hex: '#F5EFE0', name: 'Cream' },
  { hex: '#FACC15', name: 'Yellow' },
  { hex: '#FB923C', name: 'Orange' },
  { hex: '#F472B6', name: 'Pink' },
  { hex: '#EF4444', name: 'Red' },
  { hex: '#60A5FA', name: 'Light blue' },
  { hex: '#2563EB', name: 'Blue' },
  { hex: '#34D399', name: 'Green' },
  { hex: '#A78BFA', name: 'Purple' },
  { hex: '#A16207', name: 'Brown' },
] as const;

export const DEFAULT_TABLET_ICON: TabletIcon = {
  shape: 'round',
  size: 'medium',
  color: '#FFFFFF',
  scored: false,
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const VALID_SHAPES = new Set<string>(TABLET_SHAPES.map((s) => s.value));
const VALID_SIZES = new Set<string>(TABLET_SIZES.map((s) => s.value));

export function supportsScoreLine(shape: TabletShape): boolean {
  return TABLET_SHAPES.find((option) => option.value === shape)?.supportsScore ?? false;
}

export function getTabletSizeScale(size: TabletSize): number {
  return TABLET_SIZES.find((option) => option.value === size)?.scale ?? 0.86;
}

export function getTabletColorName(hex: string): string {
  const normalized = hex.toUpperCase();
  const match = TABLET_COLORS.find((color) => color.hex.toUpperCase() === normalized);
  return match ? match.name : normalized;
}

export function isValidTabletIcon(value: unknown): value is TabletIcon {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.shape !== 'string' || !VALID_SHAPES.has(candidate.shape)) return false;
  if (typeof candidate.size !== 'string' || !VALID_SIZES.has(candidate.size)) return false;
  if (typeof candidate.color !== 'string' || !HEX_COLOR_RE.test(candidate.color)) return false;
  if (candidate.scored !== undefined && typeof candidate.scored !== 'boolean') return false;
  return true;
}

/**
 * Normalize a tablet icon before saving to Firestore: uppercase hex color and
 * strip `scored` when false or unsupported by the shape so the document stays clean.
 */
export function normalizeTabletIcon(icon: TabletIcon | null | undefined): TabletIcon | null {
  if (!icon || !isValidTabletIcon(icon)) return null;
  const normalized: TabletIcon = {
    shape: icon.shape,
    size: icon.size,
    color: icon.color.toUpperCase(),
  };
  if (icon.scored && supportsScoreLine(icon.shape)) {
    normalized.scored = true;
  }
  return normalized;
}

/**
 * Human-readable label for screen readers and previews,
 * e.g. "Medium round white tablet, scored".
 */
export function formatTabletIconLabel(icon: TabletIcon): string {
  const sizeLabel = TABLET_SIZES.find((s) => s.value === icon.size)?.label ?? icon.size;
  const shapeLabel = (
    TABLET_SHAPES.find((s) => s.value === icon.shape)?.label ?? icon.shape
  ).toLowerCase();
  const colorLabel = getTabletColorName(icon.color).toLowerCase();
  const scoredPart = icon.scored && supportsScoreLine(icon.shape) ? ', scored' : '';
  return `${sizeLabel} ${shapeLabel} ${colorLabel} tablet${scoredPart}`;
}

/**
 * Return a readable outline/score stroke color for a given #RRGGBB tablet fill.
 * Light tablets use a darker slate stroke; dark tablets use a lighter tint.
 */
export function getTabletContrastStrokes(hex: string): {
  outline: string;
  detail: string;
  highlight: string;
} {
  const clean = HEX_COLOR_RE.test(hex) ? hex.slice(1) : 'FFFFFF';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

  if (luminance > 0.72) {
    return {
      outline: 'rgba(15, 23, 42, 0.45)',
      detail: 'rgba(15, 23, 42, 0.38)',
      highlight: 'rgba(255, 255, 255, 0.75)',
    };
  }
  if (luminance < 0.35) {
    return {
      outline: 'rgba(15, 23, 42, 0.6)',
      detail: 'rgba(255, 255, 255, 0.6)',
      highlight: 'rgba(255, 255, 255, 0.32)',
    };
  }
  return {
    outline: 'rgba(15, 23, 42, 0.4)',
    detail: 'rgba(15, 23, 42, 0.42)',
    highlight: 'rgba(255, 255, 255, 0.4)',
  };
}
