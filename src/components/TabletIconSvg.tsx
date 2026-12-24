import type { TabletIcon } from '../types';
import {
  formatTabletIconLabel,
  getTabletContrastStrokes,
  getTabletSizeScale,
  supportsScoreLine,
} from '../utils/tabletIcon';

interface TabletIconSvgProps {
  icon: TabletIcon;
  /** Container box size in Tailwind classes (default: `w-10 h-10`). */
  className?: string;
  /** When true, marks the SVG decorative for screen readers. */
  decorative?: boolean;
  /** Optional explicit accessible label; defaults to a generated description. */
  ariaLabel?: string;
}

/**
 * Renders a crisp inline SVG representing a tablet's shape, size, color, and
 * optional score line. The viewBox is fixed at 40x40 and the shape scales
 * around the center so small, medium, and large tablets stay visibly distinct.
 */
export function TabletIconSvg({
  icon,
  className = 'w-10 h-10',
  decorative = false,
  ariaLabel,
}: TabletIconSvgProps) {
  const scale = getTabletSizeScale(icon.size);
  const { outline, detail, highlight } = getTabletContrastStrokes(icon.color);
  const showScore = Boolean(icon.scored) && supportsScoreLine(icon.shape);
  const label = ariaLabel ?? formatTabletIconLabel(icon);

  const renderShape = () => {
    switch (icon.shape) {
      case 'round':
        return (
          <>
            <circle
              cx="20"
              cy="20"
              r="15"
              fill={icon.color}
              stroke={outline}
              strokeWidth="1.8"
            />
            <path
              d="M 11.5 14 A 11 11 0 0 1 20 9"
              fill="none"
              stroke={highlight}
              strokeWidth="1.6"
              strokeLinecap="round"
            />
            {showScore && (
              <line
                x1="7.5"
                y1="20"
                x2="32.5"
                y2="20"
                stroke={detail}
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            )}
          </>
        );

      case 'oval':
        return (
          <>
            <ellipse
              cx="20"
              cy="20"
              rx="17"
              ry="10.5"
              fill={icon.color}
              stroke={outline}
              strokeWidth="1.8"
            />
            <path
              d="M 10 15.5 A 12 6 0 0 1 22 12.5"
              fill="none"
              stroke={highlight}
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            {showScore && (
              <line
                x1="20"
                y1="11"
                x2="20"
                y2="29"
                stroke={detail}
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            )}
          </>
        );

      case 'capsule':
        return (
          <>
            <g transform="rotate(-24 20 20)">
              {/* Base capsule fill */}
              <rect
                x="4.5"
                y="12"
                width="31"
                height="16"
                rx="8"
                fill={icon.color}
              />
              {/* Two-tone lighter half for unmistakable capsule silhouette */}
              <path
                d="M 20 12 H 27.5 A 8 8 0 0 1 27.5 28 H 20 Z"
                fill="rgba(255, 255, 255, 0.55)"
              />
              {/* Center seam */}
              <line
                x1="20"
                y1="12.5"
                x2="20"
                y2="27.5"
                stroke={detail}
                strokeWidth="1.4"
              />
              {/* Outer border */}
              <rect
                x="4.5"
                y="12"
                width="31"
                height="16"
                rx="8"
                fill="none"
                stroke={outline}
                strokeWidth="1.8"
              />
              {/* Specular highlight */}
              <line
                x1="10.5"
                y1="15.5"
                x2="18.5"
                y2="15.5"
                stroke={highlight}
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </g>
          </>
        );

      case 'oblong':
        return (
          <>
            <rect
              x="4"
              y="11"
              width="32"
              height="18"
              rx="6"
              fill={icon.color}
              stroke={outline}
              strokeWidth="1.8"
            />
            <line
              x1="9.5"
              y1="14.8"
              x2="21.5"
              y2="14.8"
              stroke={highlight}
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            {showScore && (
              <line
                x1="20"
                y1="12"
                x2="20"
                y2="28"
                stroke={detail}
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            )}
          </>
        );

      case 'square':
        return (
          <>
            <rect
              x="7.5"
              y="7.5"
              width="25"
              height="25"
              rx="6"
              fill={icon.color}
              stroke={outline}
              strokeWidth="1.8"
            />
            <line
              x1="12.5"
              y1="11.5"
              x2="22"
              y2="11.5"
              stroke={highlight}
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            {showScore && (
              <line
                x1="9.5"
                y1="20"
                x2="30.5"
                y2="20"
                stroke={detail}
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            )}
          </>
        );

      case 'diamond':
        return (
          <>
            <rect
              x="9"
              y="9"
              width="22"
              height="22"
              rx="4.5"
              transform="rotate(45 20 20)"
              fill={icon.color}
              stroke={outline}
              strokeWidth="1.8"
            />
            <line
              x1="14"
              y1="14"
              x2="20"
              y2="8.5"
              stroke={highlight}
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            {showScore && (
              <line
                x1="11"
                y1="20"
                x2="29"
                y2="20"
                stroke={detail}
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            )}
          </>
        );

      case 'triangle':
        return (
          <>
            <path
              d="M 20 6.5 L 34 31 A 2.8 2.8 0 0 1 31.6 35 L 8.4 35 A 2.8 2.8 0 0 1 6 31 Z"
              fill={icon.color}
              stroke={outline}
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            <line
              x1="14.5"
              y1="20"
              x2="18.2"
              y2="13.5"
              stroke={highlight}
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </>
        );
    }
  };

  return (
    <svg
      viewBox="0 0 40 40"
      className={`flex-shrink-0 ${className}`}
      role={decorative ? undefined : 'img'}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : label}
      data-tablet-shape={icon.shape}
      data-tablet-size={icon.size}
    >
      <g transform={`translate(20 20) scale(${scale}) translate(-20 -20)`}>
        {renderShape()}
      </g>
    </svg>
  );
}
