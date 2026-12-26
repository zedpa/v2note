export type CalendarDate = `${number}-${number}-${number}`;

const DAY_MS = 86_400_000;
const pad = (value: number) => String(value).padStart(2, "0");

function formatDate(year: number, month: number, day: number): CalendarDate {
  return `${String(year).padStart(4, "0")}-${pad(month)}-${pad(day)}` as CalendarDate;
}

export function toLocalCalendarDate(date: Date): CalendarDate {
  return formatDate(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

export function toUtcCalendarDate(date: Date): CalendarDate {
  return formatDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

export function calendarDateParts(date: Date) {
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), weekday: date.getUTCDay() };
}

/** Interpret a calendar field as its written day, including legacy ISO datetime values. */
export function parseCalendarDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2})(?::?(\d{2}))?)?)?$/i.exec(value);
  if (!match) return null;
  const [, yearText, monthText, dayText, hour = "0", minute = "0", second = "0", zoneHour = "0", zoneMinute = "0"] = match;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59 || Number(zoneHour) > 23 || Number(zoneMinute) > 59) return null;
  const year = Number(yearText);
  const month = Number(monthText) - 1;
  const day = Number(dayText);
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
  return date;
}

/** Group a timestamp by its local day. Older date-only values already name a day. */
export function timestampToLocalCalendarDate(value: string): CalendarDate | null {
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const day = parseCalendarDate(text);
    return day && toUtcCalendarDate(day);
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]/i.test(text) && !parseCalendarDate(text)) return null;
  const timestamp = new Date(text);
  return Number.isFinite(timestamp.getTime()) ? toLocalCalendarDate(timestamp) : null;
}

/** Calendar-day difference for values returned by parseCalendarDate. */
export function calendarDaysBetween(later: Date, earlier: Date): number {
  return (later.getTime() - earlier.getTime()) / DAY_MS;
}

export function getCalendarWeek(day: Date): { weekNum: number; start: CalendarDate; end: CalendarDate } {
  const monday = new Date(day);
  monday.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);
  const thursday = new Date(monday);
  thursday.setUTCDate(monday.getUTCDate() + 3);
  const yearStart = new Date(thursday);
  yearStart.setUTCMonth(0, 1);
  return {
    weekNum: Math.ceil((calendarDaysBetween(thursday, yearStart) + 1) / 7),
    start: toUtcCalendarDate(monday),
    end: toUtcCalendarDate(sunday),
  };
}
