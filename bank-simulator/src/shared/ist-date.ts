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
