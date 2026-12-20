import { useState } from 'react';
import { Prescription } from '../types';
import { calculateSupplyInfo } from '../utils/supplyCalculator';
import {
  getDaysInMonth,
  formatMonthYear,
  isSameDay,
  normalizeDate,
} from '../utils/calendarUtils';
import { normalizeDate as normalizeDateUtil, formatDisplayDate } from '../utils/dateUtils';
import { CalendarTooltip } from './CalendarTooltip';

interface CalendarViewProps {
  prescriptions: Prescription[];
}

type CalendarViewType = 'month' | 'week' | 'day' | '2week' | 'schedule';

interface CalendarEvent {
  type: 'delivery' | 'reorder' | 'runout';
  prescription: Prescription;
  date: Date;
  label?: string;
}

export function CalendarView({ prescriptions }: CalendarViewProps) {
  const [currentDate, setCurrentDate] = useState(new Date());
  const [viewType, setViewType] = useState<CalendarViewType>('month');

  const today = normalizeDateUtil(new Date());

  // Collect all events from all prescriptions
  const events: CalendarEvent[] = [];

  prescriptions.forEach((prescription) => {
    const supplyInfo = calculateSupplyInfo(prescription);

    // Add reorder date
    events.push({
      type: 'reorder',
      prescription,
      date: supplyInfo.reorderDate,
      label: `Reorder ${prescription.name}`,
    });

    // Add run out date
    events.push({
      type: 'runout',
      prescription,
      date: supplyInfo.runOutDate,
      label: `${prescription.name} runs out`,
    });

    // Add delivery dates
    prescription.supplyLog.forEach((log) => {
      events.push({
        type: 'delivery',
        prescription,
        date: log.date.toDate(),
        label: `${prescription.name} delivery (${log.quantity})`,
      });
    });
  });

  // Sort events by date
  events.sort((a, b) => a.date.getTime() - b.date.getTime());

  // Group events by date
  const eventsByDate = new Map<string, CalendarEvent[]>();
  events.forEach((event) => {
    const dateKey = normalizeDate(event.date).toISOString().split('T')[0];
    if (!eventsByDate.has(dateKey)) {
      eventsByDate.set(dateKey, []);
    }
    eventsByDate.get(dateKey)!.push(event);
  });

  const getEventsForDate = (date: Date): CalendarEvent[] => {
    const dateKey = normalizeDate(date).toISOString().split('T')[0];
    return eventsByDate.get(dateKey) || [];
  };

  const getEventTypeColor = (type: string): string => {
    switch (type) {
      case 'delivery':
        return 'bg-green-500 dark:bg-green-600';
      case 'reorder':
        return 'bg-yellow-500 dark:bg-yellow-600';
      case 'runout':
        return 'bg-red-500 dark:bg-red-600';
      default:
        return 'bg-gray-500';
    }
  };

  const getEventTypeIcon = (type: string): string => {
    switch (type) {
      case 'delivery':
        return '📦';
      case 'reorder':
        return '🔄';
      case 'runout':
        return '⚠️';
      default:
        return '•';
    }
  };

  const goToPrevious = () => {
    const newDate = new Date(currentDate);
    if (viewType === 'month') {
      newDate.setMonth(newDate.getMonth() - 1);
    } else if (viewType === 'week' || viewType === '2week') {
      const days = viewType === 'week' ? 7 : 14;
      newDate.setDate(newDate.getDate() - days);
    } else if (viewType === 'day') {
      newDate.setDate(newDate.getDate() - 1);
    } else if (viewType === 'schedule') {
      newDate.setDate(newDate.getDate() - 7);
    }
    setCurrentDate(newDate);
  };

  const goToNext = () => {
    const newDate = new Date(currentDate);
    if (viewType === 'month') {
      newDate.setMonth(newDate.getMonth() + 1);
    } else if (viewType === 'week' || viewType === '2week') {
      const days = viewType === 'week' ? 7 : 14;
      newDate.setDate(newDate.getDate() + days);
    } else if (viewType === 'day') {
      newDate.setDate(newDate.getDate() + 1);
    } else if (viewType === 'schedule') {
      newDate.setDate(newDate.getDate() + 7);
    }
    setCurrentDate(newDate);
  };

  const goToToday = () => {
    setCurrentDate(new Date());
  };

  const getWeekDays = (startDate: Date, days: number): Date[] => {
    const daysArray: Date[] = [];
    for (let i = 0; i < days; i++) {
      const date = new Date(startDate);
      date.setDate(startDate.getDate() + i);
      daysArray.push(date);
    }
    return daysArray;
  };

  const getWeekStart = (date: Date): Date => {
    const d = new Date(date);
    const day = d.getDay();
    const diff = d.getDate() - day;
    return new Date(d.setDate(diff));
  };

  const renderMonthView = () => {
    const days = getDaysInMonth(currentDate);
    const monthYear = formatMonthYear(currentDate);

    return (
      <>
        <h3 className="text-base lg:text-lg font-bold text-gray-900 dark:text-white mb-2 lg:mb-3 text-center">
          {monthYear}
        </h3>

        {/* Day names header */}
        <div className="grid grid-cols-7 gap-0.5 lg:gap-1 mb-1 lg:mb-2">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
            <div
              key={day}
              className="text-center text-xs lg:text-sm font-medium text-gray-600 dark:text-gray-400 py-1 lg:py-2"
            >
              {day}
            </div>
          ))}
        </div>

        {/* Calendar grid */}
        <div className="grid grid-cols-7 gap-0.5 lg:gap-1 h-full auto-rows-fr">
          {days.map((day, index) => {
            const isToday = isSameDay(day, today);
            const isCurrentMonth = day.getMonth() === currentDate.getMonth();
            const dayEvents = getEventsForDate(day);

            return (
              <div
                key={index}
                className={`flex flex-col p-2 lg:p-2.5 border border-gray-200 dark:border-gray-700 rounded ${
                  isCurrentMonth
                    ? 'bg-white dark:bg-gray-800'
                    : 'bg-gray-50 dark:bg-gray-900 opacity-50'
                } ${isToday ? 'ring-2 ring-blue-500 dark:ring-blue-400' : ''}`}
              >
                <div
                  className={`text-sm lg:text-base font-semibold mb-2 flex-shrink-0 ${
                    isToday
                      ? 'text-blue-600 dark:text-blue-400'
                      : isCurrentMonth
                      ? 'text-gray-900 dark:text-gray-100'
                      : 'text-gray-400 dark:text-gray-600'
                  }`}
                >
                  {day.getDate()}
                </div>
                <div className="flex-1 flex flex-col justify-start space-y-1.5 lg:space-y-2 min-h-0">
                  {dayEvents.map((event, eventIndex) => (
                    <CalendarTooltip key={eventIndex} event={event}>
                      <div
                        className={`${getEventTypeColor(
                          event.type
                        )} text-white text-xs lg:text-sm px-2 py-1.5 lg:py-2 rounded cursor-pointer flex-shrink-0`}
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="text-base lg:text-lg">{getEventTypeIcon(event.type)}</span>
                          <span className="truncate font-medium">{event.prescription.name}</span>
                        </div>
                      </div>
                    </CalendarTooltip>
                  ))}
                  {dayEvents.length === 0 && (
                    <div className="text-xs text-gray-400 dark:text-gray-600 text-center py-2 flex-shrink-0">
                      No events
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </>
    );
  };

  const renderWeekView = () => {
    const weekStart = getWeekStart(currentDate);
    const weekDays = getWeekDays(weekStart, 7);
    const weekRange = `${formatDisplayDate(weekDays[0])} - ${formatDisplayDate(weekDays[6])}`;

    return (
      <>
        <h3 className="text-base lg:text-lg font-bold text-gray-900 dark:text-white mb-2 lg:mb-3 text-center">
          {weekRange}
        </h3>

        <div className="grid grid-cols-7 gap-3 h-full auto-rows-fr">
          {weekDays.map((day, index) => {
            const isToday = isSameDay(day, today);
            const dayEvents = getEventsForDate(day);
            const dayName = day.toLocaleDateString('en-US', { weekday: 'short' });

            return (
              <div
                key={index}
                className={`flex flex-col p-3 lg:p-4 border border-gray-200 dark:border-gray-700 rounded ${
                  isToday ? 'ring-2 ring-blue-500 dark:ring-blue-400 bg-blue-50 dark:bg-blue-900/20' : 'bg-white dark:bg-gray-800'
                }`}
              >
                <div className={`text-base lg:text-lg font-semibold mb-3 flex-shrink-0 ${isToday ? 'text-blue-600 dark:text-blue-400' : 'text-gray-900 dark:text-white'}`}>
                  {dayName} {day.getDate()}
                </div>
                <div className="flex-1 flex flex-col justify-start space-y-2 lg:space-y-3 min-h-0 overflow-y-auto">
                  {dayEvents.map((event, eventIndex) => (
                    <CalendarTooltip key={eventIndex} event={event}>
                      <div
                        className={`${getEventTypeColor(event.type)} text-white text-sm lg:text-base px-3 py-2.5 lg:py-3 rounded-lg cursor-pointer shadow-sm flex-shrink-0`}
                      >
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-lg lg:text-xl">{getEventTypeIcon(event.type)}</span>
                          <span className="font-semibold">{event.prescription.name}</span>
                        </div>
                        <div className="text-xs lg:text-sm opacity-90">{event.label}</div>
                      </div>
                    </CalendarTooltip>
                  ))}
                  {dayEvents.length === 0 && (
                    <div className="text-sm text-gray-400 dark:text-gray-600 text-center py-8 flex-shrink-0">
                      No events
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </>
    );
  };

  const render2WeekView = () => {
    const weekStart = getWeekStart(currentDate);
    const twoWeeksDays = getWeekDays(weekStart, 14);
    const range = `${formatDisplayDate(twoWeeksDays[0])} - ${formatDisplayDate(twoWeeksDays[13])}`;

    return (
      <>
        <h3 className="text-base lg:text-lg font-bold text-gray-900 dark:text-white mb-2 lg:mb-3 text-center">
          {range}
        </h3>

        <div className="grid grid-cols-7 gap-2 h-full auto-rows-fr">
          {twoWeeksDays.map((day, index) => {
            const isToday = isSameDay(day, today);
            const dayEvents = getEventsForDate(day);
            const dayName = day.toLocaleDateString('en-US', { weekday: 'short' });

            return (
              <div
                key={index}
                className={`flex flex-col p-2 lg:p-2.5 border border-gray-200 dark:border-gray-700 rounded ${
                  isToday ? 'ring-2 ring-blue-500 dark:ring-blue-400 bg-blue-50 dark:bg-blue-900/20' : 'bg-white dark:bg-gray-800'
                }`}
              >
                <div className={`text-sm lg:text-base font-semibold mb-2 flex-shrink-0 ${isToday ? 'text-blue-600 dark:text-blue-400' : 'text-gray-900 dark:text-white'}`}>
                  {dayName} {day.getDate()}
                </div>
                <div className="flex-1 flex flex-col justify-start space-y-1.5 min-h-0 overflow-y-auto">
                  {dayEvents.map((event, eventIndex) => (
                    <CalendarTooltip key={eventIndex} event={event}>
                      <div
                        className={`${getEventTypeColor(event.type)} text-white text-xs lg:text-sm px-2 py-1.5 rounded cursor-pointer flex-shrink-0`}
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="text-base">{getEventTypeIcon(event.type)}</span>
                          <span className="truncate font-medium">{event.prescription.name}</span>
                        </div>
                      </div>
                    </CalendarTooltip>
                  ))}
                  {dayEvents.length === 0 && (
                    <div className="text-xs text-gray-400 dark:text-gray-600 text-center py-4 flex-shrink-0">
                      No events
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </>
    );
  };

  const renderDayView = () => {
    const isToday = isSameDay(currentDate, today);
    const dayEvents = getEventsForDate(currentDate);
    const dayName = currentDate.toLocaleDateString('en-US', { weekday: 'long' });
    const dateStr = formatDisplayDate(currentDate);

    return (
      <>
        <h3 className="text-base lg:text-lg font-bold text-gray-900 dark:text-white mb-2 lg:mb-3 text-center">
          {dayName}, {dateStr}
        </h3>

        <div className={`flex-1 flex flex-col p-6 lg:p-8 border border-gray-200 dark:border-gray-700 rounded ${
          isToday ? 'ring-2 ring-blue-500 dark:ring-blue-400 bg-blue-50 dark:bg-blue-900/20' : 'bg-white dark:bg-gray-800'
        }`}>
          {dayEvents.length > 0 ? (
            <div className="flex-1 flex flex-col justify-start space-y-3 lg:space-y-4 min-h-0 overflow-y-auto">
              {dayEvents.map((event, eventIndex) => (
                <CalendarTooltip key={eventIndex} event={event}>
                  <div
                    className={`${getEventTypeColor(event.type)} text-white p-4 lg:p-5 rounded-lg shadow-md flex-shrink-0 cursor-pointer`}
                  >
                    <div className="flex items-start gap-3">
                      <span className="text-2xl lg:text-3xl">{getEventTypeIcon(event.type)}</span>
                      <div className="flex-1 min-w-0">
                        <div className="font-bold text-lg lg:text-xl mb-1">{event.prescription.name}</div>
                        <div className="text-sm lg:text-base opacity-90">{event.label}</div>
                      </div>
                    </div>
                  </div>
                </CalendarTooltip>
              ))}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-center text-gray-400 dark:text-gray-600 text-base lg:text-lg">
              No events scheduled for this day
            </div>
          )}
        </div>
      </>
    );
  };

  const renderScheduleView = () => {
    // Get events for the next 14 days from current date
    const startDate = new Date(currentDate);
    const scheduleDays: Date[] = [];
    for (let i = 0; i < 14; i++) {
      const date = new Date(startDate);
      date.setDate(startDate.getDate() + i);
      scheduleDays.push(date);
    }

    const scheduleEvents = scheduleDays
      .map(day => ({
        date: day,
        events: getEventsForDate(day),
      }))
      .filter(day => day.events.length > 0);

    const range = `${formatDisplayDate(scheduleDays[0])} - ${formatDisplayDate(scheduleDays[13])}`;

    return (
      <>
        <h3 className="text-base lg:text-lg font-bold text-gray-900 dark:text-white mb-2 lg:mb-3 text-center">
          Schedule: {range}
        </h3>

        <div className="space-y-3">
          {scheduleEvents.length > 0 ? (
            scheduleEvents.map((dayData, index) => {
              const isToday = isSameDay(dayData.date, today);
              const dayName = dayData.date.toLocaleDateString('en-US', { weekday: 'long' });
              const dateStr = formatDisplayDate(dayData.date);

              return (
                <div
                  key={index}
                  className={`p-3 border border-gray-200 dark:border-gray-700 rounded-lg ${
                    isToday ? 'ring-2 ring-blue-500 dark:ring-blue-400 bg-blue-50 dark:bg-blue-900/20' : 'bg-white dark:bg-gray-800'
                  }`}
                >
                  <div className={`font-semibold text-base lg:text-lg mb-3 ${isToday ? 'text-blue-600 dark:text-blue-400' : 'text-gray-900 dark:text-white'}`}>
                    {dayName}, {dateStr}
                  </div>
                  <div className="space-y-2 lg:space-y-3">
                    {dayData.events.map((event, eventIndex) => (
                      <CalendarTooltip key={eventIndex} event={event}>
                        <div
                          className={`${getEventTypeColor(event.type)} text-white p-3 lg:p-4 rounded-lg shadow-sm flex items-center gap-3 cursor-pointer`}
                        >
                          <span className="text-xl lg:text-2xl">{getEventTypeIcon(event.type)}</span>
                          <div className="flex-1 min-w-0">
                            <div className="font-semibold text-base lg:text-lg truncate">{event.prescription.name}</div>
                            <div className="text-xs lg:text-sm opacity-90 mt-0.5">{event.label}</div>
                          </div>
                        </div>
                      </CalendarTooltip>
                    ))}
                  </div>
                </div>
              );
            })
          ) : (
            <div className="text-center text-gray-400 dark:text-gray-600 py-8">
              No events in the next 14 days
            </div>
          )}
        </div>
      </>
    );
  };

  const renderView = () => {
    switch (viewType) {
      case 'month':
        return renderMonthView();
      case 'week':
        return renderWeekView();
      case '2week':
        return render2WeekView();
      case 'day':
        return renderDayView();
      case 'schedule':
        return renderScheduleView();
      default:
        return renderMonthView();
    }
  };

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg border border-gray-200 dark:border-gray-700 p-3 lg:p-4 flex flex-col h-full max-h-[calc(100vh-200px)]">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 mb-3 lg:mb-4 flex-shrink-0">
        <h2 className="text-lg lg:text-xl font-semibold text-gray-900 dark:text-white">Calendar View</h2>
        
        {/* View selector */}
        <div className="flex flex-wrap gap-1 lg:gap-2">
          {(['month', 'week', '2week', 'day', 'schedule'] as CalendarViewType[]).map((view) => (
            <button
              key={view}
              onClick={() => setViewType(view)}
              className={`px-2 lg:px-3 py-1 text-xs lg:text-sm rounded-lg transition-colors ${
                viewType === view
                  ? 'bg-blue-600 text-white'
                  : 'bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-300 dark:hover:bg-gray-600'
              }`}
            >
              {view === '2week' ? '2 Week' : view.charAt(0).toUpperCase() + view.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {/* Navigation */}
      <div className="flex justify-between items-center mb-3 lg:mb-4 flex-shrink-0">
        <button
          onClick={goToPrevious}
          className="px-2 lg:px-3 py-1 bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors text-sm lg:text-base"
          aria-label="Previous"
        >
          ‹
        </button>
        <button
          onClick={goToToday}
          className="px-3 lg:px-4 py-1 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-xs lg:text-sm"
        >
          Today
        </button>
        <button
          onClick={goToNext}
          className="px-2 lg:px-3 py-1 bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors text-sm lg:text-base"
          aria-label="Next"
        >
          ›
        </button>
      </div>

      {/* Calendar content */}
      <div className="overflow-x-auto flex-1 min-h-0">
        {renderView()}
      </div>

      {/* Legend */}
      <div className="mt-3 lg:mt-4 pt-2 lg:pt-3 border-t border-gray-200 dark:border-gray-700 flex-shrink-0">
        <h4 className="text-xs lg:text-sm font-semibold text-gray-900 dark:text-white mb-2 lg:mb-3">Legend</h4>
        <div className="flex flex-wrap gap-2 lg:gap-4">
          <div className="flex items-center gap-1.5 lg:gap-2">
            <div className="w-3 h-3 lg:w-4 lg:h-4 bg-green-500 dark:bg-green-600 rounded"></div>
            <span className="text-xs lg:text-sm text-gray-700 dark:text-gray-300">Delivery</span>
          </div>
          <div className="flex items-center gap-1.5 lg:gap-2">
            <div className="w-3 h-3 lg:w-4 lg:h-4 bg-yellow-500 dark:bg-yellow-600 rounded"></div>
            <span className="text-xs lg:text-sm text-gray-700 dark:text-gray-300">Reorder Date</span>
          </div>
          <div className="flex items-center gap-1.5 lg:gap-2">
            <div className="w-3 h-3 lg:w-4 lg:h-4 bg-red-500 dark:bg-red-600 rounded"></div>
            <span className="text-xs lg:text-sm text-gray-700 dark:text-gray-300">Run Out Date</span>
          </div>
        </div>
      </div>
    </div>
  );
}
