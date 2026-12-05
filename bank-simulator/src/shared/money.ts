/**
 * Exact integer-paise arithmetic and JSON decimal-integer-string serialization.
 * 1 INR = 100 paise. Never converts financial totals to IEEE-754 numbers.
 */

export const MAX_POSTGRES_BIGINT = 9223372036854775807n;
export const MIN_POSTGRES_BIGINT = -9223372036854775808n;

const NON_NEGATIVE_INT_REGEX = /^(?:0|[1-9]\d{0,18})$/;
const SIGNED_INT_REGEX = /^-?(?:0|[1-9]\d{0,18})$/;

function parseBigIntInput(
  value: unknown,
  fieldName: string,
  allowZero: boolean,
): bigint {
  let parsed: bigint;

  if (typeof value === 'bigint') {
    parsed = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!NON_NEGATIVE_INT_REGEX.test(trimmed)) {
      throw new Error(
        `${fieldName} must be a non-negative decimal integer string in paise (no floats, signs, or commas).`,
      );
    }
    parsed = BigInt(trimmed);
  } else {
    throw new Error(
      `${fieldName} must be serialized as a decimal integer string in paise.`,
    );
  }

  if (parsed > MAX_POSTGRES_BIGINT) {
    throw new Error(`${fieldName} exceeds maximum PostgreSQL BIGINT paise limit.`);
  }

  if (allowZero ? parsed < 0n : parsed <= 0n) {
    throw new Error(
      allowZero
        ? `${fieldName} must be zero or positive paise.`
        : `${fieldName} must be strictly greater than zero paise.`,
    );
  }

  return parsed;
}

export function parsePositivePaise(value: unknown, fieldName = 'amount_paise'): bigint {
  return parseBigIntInput(value, fieldName, false);
}

export function parseNonNegativePaise(value: unknown, fieldName = 'amount_paise'): bigint {
  return parseBigIntInput(value, fieldName, true);
}

export function parseSignedPaiseFromDb(value: unknown, fieldName = 'amount_paise'): bigint {
  if (typeof value === 'bigint') {
    if (value < MIN_POSTGRES_BIGINT || value > MAX_POSTGRES_BIGINT) {
      throw new Error(`${fieldName} outside PostgreSQL BIGINT range.`);
    }
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!SIGNED_INT_REGEX.test(trimmed)) {
      throw new Error(`Invalid signed BIGINT paise value for ${fieldName}: "${value}".`);
    }
    const parsed = BigInt(trimmed);
    if (parsed < MIN_POSTGRES_BIGINT || parsed > MAX_POSTGRES_BIGINT) {
      throw new Error(`${fieldName} outside PostgreSQL BIGINT range.`);
    }
    return parsed;
  }
  throw new Error(`Unexpected database BIGINT representation for ${fieldName}.`);
}

export function serializePaise(value: bigint): string {
  return value.toString(10);
}

/**
 * Formats integer paise into an exact 2-decimal INR string (e.g. -12505n -> "-125.05").
 */
export function formatPaiseToDecimalINR(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const rupees = abs / 100n;
  const rem = (abs % 100n).toString(10).padStart(2, '0');
  return `${negative ? '-' : ''}${rupees.toString(10)}.${rem}`;
}
