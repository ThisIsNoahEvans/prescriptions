import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Prescription } from '../types';
import { formatDisplayDate } from '../utils/dateUtils';

interface CalendarTooltipProps {
  event: {
    type: 'delivery' | 'reorder' | 'runout';
    prescription: Prescription;
    date: Date;
    label?: string;
  };
  children: React.ReactNode;
}

export function CalendarTooltip({ event, children }: CalendarTooltipProps) {
  const [isVisible, setIsVisible] = useState(false);
  const [isAnimating, setIsAnimating] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const tooltipRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);

  const updatePosition = () => {
    if (!triggerRef.current || !tooltipRef.current) return;

    const triggerRect = triggerRef.current.getBoundingClientRect();
    const tooltipRect = tooltipRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    let top = triggerRect.bottom + 8;
    let left = triggerRect.left + triggerRect.width / 2 - tooltipRect.width / 2;

    // Adjust if tooltip goes off screen
    if (left < 8) {
      left = 8;
    } else if (left + tooltipRect.width > viewportWidth - 8) {
      left = viewportWidth - tooltipRect.width - 8;
    }

    // If tooltip would go below viewport, show above instead
    if (top + tooltipRect.height > viewportHeight - 8) {
      top = triggerRect.top - tooltipRect.height - 8;
    }

    setPosition({ top, left });
  };

  useEffect(() => {
    if (isVisible) {
      updatePosition();
      const handleResize = () => updatePosition();
      const handleScroll = () => updatePosition();
      window.addEventListener('resize', handleResize);
      window.addEventListener('scroll', handleScroll, true);
      return () => {
        window.removeEventListener('resize', handleResize);
        window.removeEventListener('scroll', handleScroll, true);
      };
    }
  }, [isVisible]);

  const handleMouseEnter = () => {
    // Set a small delay to ensure position is calculated after render
    requestAnimationFrame(() => {
      setIsAnimating(true);
      setIsVisible(true);
    });
  };

  const handleMouseLeave = () => {
    setIsAnimating(false);
    setTimeout(() => {
      setIsVisible(false);
    }, 200); // Match transition duration
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    // Only prevent default if not already visible to avoid interfering with scrolling
    if (!isVisible) {
      e.preventDefault();
      requestAnimationFrame(() => {
        setIsAnimating(true);
        setIsVisible(true);
      });
    }
  };

  useEffect(() => {
    if (isVisible) {
      const handleClickOutside = (e: MouseEvent | TouchEvent) => {
        if (
          tooltipRef.current &&
          !tooltipRef.current.contains(e.target as Node) &&
          triggerRef.current &&
          !triggerRef.current.contains(e.target as Node)
        ) {
          setIsAnimating(false);
          setTimeout(() => {
            setIsVisible(false);
          }, 200); // Match transition duration
        }
      };

      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('touchstart', handleClickOutside);
      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
        document.removeEventListener('touchstart', handleClickOutside);
      };
    }
  }, [isVisible]);

  const getEventTypeInfo = () => {
    switch (event.type) {
      case 'delivery':
        return {
          title: 'Delivery',
          color: 'bg-green-500 dark:bg-green-600',
        };
      case 'reorder':
        return {
          title: 'Reorder Date',
          color: 'bg-yellow-500 dark:bg-yellow-600',
        };
      case 'runout':
        return {
          title: 'Run Out Date',
          color: 'bg-red-500 dark:bg-red-600',
        };
    }
  };

  const eventInfo = getEventTypeInfo();

  const tooltipContent = isVisible && typeof document !== 'undefined' && document.body ? (
    createPortal(
      <div
        ref={tooltipRef}
        className={`fixed z-50 bg-white dark:bg-gray-800 rounded-lg shadow-xl border border-gray-200 dark:border-gray-700 p-4 min-w-[250px] max-w-[320px] pointer-events-auto transition-all duration-200 ${
          isAnimating
            ? 'opacity-100 scale-100 translate-y-0'
            : 'opacity-0 scale-95 translate-y-1'
        }`}
        style={{
          top: `${position.top}px`,
          left: `${position.left}px`,
        }}
      >
        <div className="flex items-start gap-3">
          <div className={`${eventInfo.color} text-white rounded-lg p-2 w-10 h-10 flex items-center justify-center flex-shrink-0`}>
            <div className="w-2 h-2 bg-white rounded-full"></div>
          </div>
          <div className="flex-1 min-w-0">
            <div className="font-semibold text-base text-gray-900 dark:text-white mb-1">
              {event.prescription.name}
            </div>
            <div className="text-sm text-gray-600 dark:text-gray-400 mb-2">
              {eventInfo.title}
            </div>
            <div className="text-xs text-gray-500 dark:text-gray-500 mb-1">
              Date: {formatDisplayDate(event.date)}
            </div>
            {event.type === 'delivery' && (() => {
              const deliveryLog = event.prescription.supplyLog.find(log => {
                const logDate = normalizeDate(log.date.toDate());
                const eventDate = normalizeDate(event.date);
                return logDate.getTime() === eventDate.getTime();
              });
              return deliveryLog ? (
                <div className="text-xs text-gray-500 dark:text-gray-500">
                  Quantity: {deliveryLog.quantity}
                </div>
              ) : null;
            })()}
            {event.prescription.notes && (
              <div className="mt-2 pt-2 border-t border-gray-200 dark:border-gray-700">
                <div className="text-xs text-gray-500 dark:text-gray-500 line-clamp-2">
                  {event.prescription.notes}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>,
      document.body
    )
  ) : null;

  return (
    <>
      <div
        ref={triggerRef}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onTouchStart={handleTouchStart}
        className="relative"
      >
        {children}
      </div>
      {tooltipContent}
    </>
  );
}

function normalizeDate(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

