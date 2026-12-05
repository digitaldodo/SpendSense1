import { ValidationError } from './errors.js';

const CALENDAR_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Returns YYYY-MM-DD in Asia/Kolkata (IST, UTC+05:30).
 */
export function toIstDateString(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;

  if (!year || !month || !day) {
    throw new Error('Failed to format date in Asia/Kolkata timezone.');
  }

  return `${year}-${month}-${day}`;
}

/**
 * Strictly validates an ISO calendar date string (rejects invalid days such as 2026-02-31).
 */
export function parseCalendarDate(value: unknown, fieldName = 'value_date'): string {
  if (typeof value !== 'string') {
    throw new ValidationError(`${fieldName} must be a YYYY-MM-DD string.`);
  }
  const trimmed = value.trim();
  if (!CALENDAR_DATE_REGEX.test(trimmed)) {
    throw new ValidationError(`${fieldName} must match YYYY-MM-DD.`);
  }

  const parsed = new Date(`${trimmed}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new ValidationError(`${fieldName} "${trimmed}" is not a valid calendar date.`);
  }
  return trimmed;
}

export function validateDateRange(fromDate: string, toDate: string): void {
  if (fromDate > toDate) {
    throw new ValidationError(`from_date (${fromDate}) cannot be after to_date (${toDate}).`);
  }
}

export function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

export function addDaysIst(dateStr: string, days: number): string {
  const clean = parseCalendarDate(dateStr, 'date');
  const d = new Date(`${clean}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function addWeeksIst(dateStr: string, weeks: number): string {
  return addDaysIst(dateStr, weeks * 7);
}

export function addMonthsIst(dateStr: string, months: number): string {
  const clean = parseCalendarDate(dateStr, 'date');
  const [yStr, mStr, dStr] = clean.split('-');
  const origYear = Number.parseInt(yStr, 10);
  const origMonthIdx = Number.parseInt(mStr, 10) - 1;
  const origDay = Number.parseInt(dStr, 10);

  const totalMonths = origYear * 12 + origMonthIdx + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth1 = (totalMonths % 12) + 1;
  const clampedDay = Math.min(origDay, daysInMonth(targetYear, targetMonth1));

  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function daysBetweenIst(startDate: string, endDate: string): number {
  const a = Date.parse(`${parseCalendarDate(startDate, 'startDate')}T00:00:00.000Z`);
  const b = Date.parse(`${parseCalendarDate(endDate, 'endDate')}T00:00:00.000Z`);
  return Math.round((b - a) / 86_400_000);
}

export function formatDbCalendarDate(value: string | Date): string {
  if (value instanceof Date) {
    // node-postgres builds DATE (OID 1082) at local midnight; read local fields to avoid UTC day shift.
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}

export function getDayOfMonth(dateStr: string): number {
  const clean = parseCalendarDate(dateStr, 'date');
  return Number.parseInt(clean.slice(8, 10), 10);
}
