/**
 * Exact BigInt monetary input and percentage-to-basis-points helpers for Module D.
 * Mirrors backend PostgreSQL BIGINT paise bounds (9,223,372,036,854,775,807n)
 * without floating-point arithmetic.
 */

export const MAX_POSTGRES_BIGINT = 9223372036854775807n;

export interface ParseINRInputOptions {
  allowZero?: boolean;
}

/**
 * Converts a user-entered INR decimal string (e.g. "50000", "50000.5", "50000.50", "0.50")
 * into an exact decimal-integer paise string using BigInt arithmetic.
 */
export function parseINRInputToPaiseString(
  raw: string,
  options: ParseINRInputOptions = {},
): string {
  if (typeof raw !== 'string') {
    throw new Error('Amount must be a string');
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Amount cannot be empty');
  }

  const decimalPattern = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;
  if (!decimalPattern.test(trimmed)) {
    throw new Error(
      'Enter a valid rupee amount without commas and with at most 2 decimal places',
    );
  }

  const [wholePart, fracPart = ''] = trimmed.split('.');
  const paddedFrac = fracPart.padEnd(2, '0');
  const paise = BigInt(wholePart) * 100n + BigInt(paddedFrac);

  if (!options.allowZero && paise <= 0n) {
    throw new Error('Amount must be greater than zero');
  }

  if (paise < 0n || paise > MAX_POSTGRES_BIGINT) {
    throw new Error('Amount exceeds supported 64-bit integer paise limit');
  }

  return paise.toString();
}

/**
 * Formats a backend decimal-integer paise string to a fixed 2-decimal rupee string
 * suitable for editing in form inputs (e.g. "5000050" -> "50000.50").
 */
export function paiseStringToInputDecimal(paiseStr: string): string {
  const trimmed = paiseStr.trim();
  if (!/^(?:0|[1-9]\d*)$/.test(trimmed)) {
    throw new Error('Paise value must be a non-negative integer string');
  }
  const value = BigInt(trimmed);
  const whole = value / 100n;
  const frac = (value % 100n).toString().padStart(2, '0');
  return `${whole}.${frac}`;
}

/**
 * Converts an annual percentage rate (e.g. "12", "12.5", "12.75", 10.25) into
 * exact integer basis points (0..5000) without floating-point rounding drift.
 */
export function parsePercentToBasisPoints(raw: string | number): number {
  let normalized: string;

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new Error('Interest rate must be a finite number');
    }
    normalized = raw.toString();
  } else if (typeof raw === 'string') {
    normalized = raw.trim();
  } else {
    throw new Error('Interest rate must be a percentage string or number');
  }

  if (!normalized) {
    throw new Error('Interest rate cannot be empty');
  }

  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(normalized)) {
    throw new Error(
      'Interest rate must be a non-negative percentage with at most 2 decimal places (0%–50%)',
    );
  }

  const [wholePart, fracPart = ''] = normalized.split('.');
  const bps = Number(wholePart) * 100 + Number(fracPart.padEnd(2, '0'));

  if (!Number.isInteger(bps) || bps < 0 || bps > 5000) {
    throw new Error('Interest rate must be between 0% and 50.00% (0–5000 bps)');
  }

  return bps;
}
