import { parseNonNegativeINRToPaise, MAX_SAFE_PAISE } from '@arth/contracts';
import { ValidationError } from '../categories/category.validation.js';
import { getTodayIST, isValidCalendarDate } from '../spending-forecast/spending-forecast.engine.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CashFlowCommitmentKind =
  | 'expected_income'
  | 'recurring_bill'
  | 'one_off_bill'
  | 'cash_buffer'
  | 'pay_cycle_config';

export type CommitmentCadence =
  | 'once'
  | 'weekly'
  | 'biweekly'
  | 'monthly'
  | 'quarterly'
  | 'annual';

const VALID_KINDS = new Set<CashFlowCommitmentKind>([
  'expected_income',
  'recurring_bill',
  'one_off_bill',
  'cash_buffer',
  'pay_cycle_config',
]);

const VALID_CADENCES = new Set<CommitmentCadence>([
  'once',
  'weekly',
  'biweekly',
  'monthly',
  'quarterly',
  'annual',
]);

export interface CashFlowCommitmentDTO {
  readonly id: string;
  readonly user_id: string;
  readonly kind: CashFlowCommitmentKind;
  readonly label: string;
  readonly amount_paise: string;
  readonly cadence: CommitmentCadence;
  readonly due_date: string | null;
  readonly due_day_of_month: number | null;
  readonly category_id: string | null;
  readonly merchant_hint: string | null;
  readonly is_active: boolean;
  readonly notes: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CreateCommitmentInput {
  readonly id?: string;
  readonly kind: CashFlowCommitmentKind;
  readonly label: string;
  readonly amount_paise: bigint;
  readonly cadence: CommitmentCadence;
  readonly due_date: string | null;
  readonly due_day_of_month: number | null;
  readonly category_id: string | null;
  readonly merchant_hint: string | null;
  readonly is_active: boolean;
  readonly notes: string | null;
}

export interface UpdateCommitmentInput {
  readonly label?: string;
  readonly amount_paise?: bigint;
  readonly cadence?: CommitmentCadence;
  readonly due_date?: string | null;
  readonly due_day_of_month?: number | null;
  readonly category_id?: string | null;
  readonly merchant_hint?: string | null;
  readonly is_active?: boolean;
  readonly notes?: string | null;
}

export interface SafeToSpendEvaluateQuery {
  readonly asOfDate: string;
  readonly extraIncomePaise?: bigint;
  readonly extraExpensePaise?: bigint;
  readonly bufferOverridePaise?: bigint;
  readonly excludeCommitmentIds?: readonly string[];
}

export interface ListCommitmentsQuery {
  readonly kind?: CashFlowCommitmentKind;
  readonly activeOnly: boolean;
}

function parseNonNegativePaiseInput(rawPaise: unknown, rawAmount?: unknown): bigint {
  if (rawPaise !== undefined && rawPaise !== null && rawPaise !== '') {
    if (typeof rawPaise === 'bigint') {
      if (rawPaise < 0n || rawPaise > MAX_SAFE_PAISE) {
        throw new ValidationError('amount_paise must be between 0 and max safe paise');
      }
      return rawPaise;
    }
    if (typeof rawPaise === 'number') {
      if (!Number.isInteger(rawPaise) || rawPaise < 0 || BigInt(rawPaise) > MAX_SAFE_PAISE) {
        throw new ValidationError('amount_paise must be a non-negative safe integer');
      }
      return BigInt(rawPaise);
    }
    if (typeof rawPaise === 'string') {
      const trimmed = rawPaise.trim();
      if (!/^\d{1,16}$/.test(trimmed)) {
        throw new ValidationError('amount_paise must be a non-negative integer string');
      }
      const parsed = BigInt(trimmed);
      if (parsed < 0n || parsed > MAX_SAFE_PAISE) {
        throw new ValidationError('amount_paise exceeds maximum safe limit');
      }
      return parsed;
    }
    throw new ValidationError('Invalid amount_paise format');
  }

  if (rawAmount !== undefined && rawAmount !== null && rawAmount !== '') {
    try {
      return parseNonNegativeINRToPaise(String(rawAmount));
    } catch (err: unknown) {
      throw new ValidationError(err instanceof Error ? err.message : 'Invalid INR amount');
    }
  }

  throw new ValidationError('Either amount_paise or amount is required');
}

function parseOptionalText(value: unknown, fieldName: string, maxLen: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new ValidationError(`${fieldName} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLen) {
    throw new ValidationError(`${fieldName} cannot exceed ${maxLen} characters`);
  }
  return trimmed;
}

export function validateCreateCommitment(body: unknown): CreateCommitmentInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('Request body must be a JSON object');
  }
  const p = body as Record<string, unknown>;

  if (typeof p.kind !== 'string' || !VALID_KINDS.has(p.kind as CashFlowCommitmentKind)) {
    throw new ValidationError('Invalid commitment kind');
  }
  const kind = p.kind as CashFlowCommitmentKind;

  if (typeof p.label !== 'string') {
    throw new ValidationError('label is required');
  }
  const label = p.label.trim();
  if (label.length < 1 || label.length > 120) {
    throw new ValidationError('label must be between 1 and 120 characters');
  }

  let amountPaise = 0n;
  if (kind === 'pay_cycle_config' && p.amount_paise === undefined && p.amount === undefined) {
    amountPaise = 0n;
  } else {
    amountPaise = parseNonNegativePaiseInput(p.amount_paise, p.amount);
  }

  const cadenceRaw = p.cadence ?? (kind === 'one_off_bill' ? 'once' : 'monthly');
  if (typeof cadenceRaw !== 'string' || !VALID_CADENCES.has(cadenceRaw as CommitmentCadence)) {
    throw new ValidationError('Invalid commitment cadence');
  }
  const cadence = cadenceRaw as CommitmentCadence;

  let dueDate: string | null = null;
  if (p.due_date !== undefined && p.due_date !== null && p.due_date !== '') {
    if (!isValidCalendarDate(p.due_date)) {
      throw new ValidationError('due_date must be a valid YYYY-MM-DD calendar date');
    }
    dueDate = p.due_date;
  }
  if (kind === 'one_off_bill' && !dueDate) {
    throw new ValidationError('due_date is required for one_off_bill commitments');
  }

  let dueDayOfMonth: number | null = null;
  if (p.due_day_of_month !== undefined && p.due_day_of_month !== null && p.due_day_of_month !== '') {
    const parsedDay = Number(p.due_day_of_month);
    if (!Number.isInteger(parsedDay) || parsedDay < 1 || parsedDay > 31) {
      throw new ValidationError('due_day_of_month must be an integer between 1 and 31');
    }
    dueDayOfMonth = parsedDay;
  }
  if (kind === 'pay_cycle_config' && dueDayOfMonth === null) {
    throw new ValidationError('due_day_of_month (1-31) is required for pay_cycle_config');
  }

  let categoryId: string | null = null;
  if (p.category_id !== undefined && p.category_id !== null && p.category_id !== '') {
    if (typeof p.category_id !== 'string' || !UUID_REGEX.test(p.category_id)) {
      throw new ValidationError('category_id must be a valid UUID');
    }
    categoryId = p.category_id.toLowerCase();
  }

  let id: string | undefined;
  if (p.id !== undefined) {
    if (typeof p.id !== 'string' || !UUID_REGEX.test(p.id)) {
      throw new ValidationError('id must be a valid UUID');
    }
    id = p.id.toLowerCase();
  }

  return {
    id,
    kind,
    label,
    amount_paise: amountPaise,
    cadence,
    due_date: dueDate,
    due_day_of_month: dueDayOfMonth,
    category_id: categoryId,
    merchant_hint: parseOptionalText(p.merchant_hint, 'merchant_hint', 120),
    is_active: p.is_active === undefined ? true : Boolean(p.is_active),
    notes: parseOptionalText(p.notes, 'notes', 500),
  };
}

export function validateUpdateCommitment(body: unknown): UpdateCommitmentInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('Request body must be a JSON object');
  }
  const p = body as Record<string, unknown>;
  if (p.user_id !== undefined || p.id !== undefined) {
    throw new ValidationError('id and user_id cannot be modified');
  }

  const out: Record<string, unknown> = {};
  let hasUpdates = false;

  if (p.label !== undefined) {
    if (typeof p.label !== 'string') throw new ValidationError('label must be a string');
    const trimmed = p.label.trim();
    if (trimmed.length < 1 || trimmed.length > 120) {
      throw new ValidationError('label must be between 1 and 120 characters');
    }
    out.label = trimmed;
    hasUpdates = true;
  }

  if (p.amount_paise !== undefined || p.amount !== undefined) {
    out.amount_paise = parseNonNegativePaiseInput(p.amount_paise, p.amount);
    hasUpdates = true;
  }

  if (p.cadence !== undefined) {
    if (typeof p.cadence !== 'string' || !VALID_CADENCES.has(p.cadence as CommitmentCadence)) {
      throw new ValidationError('Invalid cadence value');
    }
    out.cadence = p.cadence;
    hasUpdates = true;
  }

  if (p.due_date !== undefined) {
    if (p.due_date === null || p.due_date === '') {
      out.due_date = null;
    } else if (isValidCalendarDate(p.due_date)) {
      out.due_date = p.due_date;
    } else {
      throw new ValidationError('due_date must be a valid YYYY-MM-DD calendar date');
    }
    hasUpdates = true;
  }

  if (p.due_day_of_month !== undefined) {
    if (p.due_day_of_month === null || p.due_day_of_month === '') {
      out.due_day_of_month = null;
    } else {
      const day = Number(p.due_day_of_month);
      if (!Number.isInteger(day) || day < 1 || day > 31) {
        throw new ValidationError('due_day_of_month must be an integer between 1 and 31');
      }
      out.due_day_of_month = day;
    }
    hasUpdates = true;
  }

  if (p.category_id !== undefined) {
    if (p.category_id === null || p.category_id === '') {
      out.category_id = null;
    } else if (typeof p.category_id === 'string' && UUID_REGEX.test(p.category_id)) {
      out.category_id = p.category_id.toLowerCase();
    } else {
      throw new ValidationError('category_id must be a valid UUID or null');
    }
    hasUpdates = true;
  }

  if (p.merchant_hint !== undefined) {
    out.merchant_hint = parseOptionalText(p.merchant_hint, 'merchant_hint', 120);
    hasUpdates = true;
  }

  if (p.is_active !== undefined) {
    if (typeof p.is_active !== 'boolean') {
      throw new ValidationError('is_active must be a boolean');
    }
    out.is_active = p.is_active;
    hasUpdates = true;
  }

  if (p.notes !== undefined) {
    out.notes = parseOptionalText(p.notes, 'notes', 500);
    hasUpdates = true;
  }

  if (!hasUpdates) {
    throw new ValidationError('At least one editable commitment field must be provided');
  }

  return out as UpdateCommitmentInput;
}

export function validateSafeToSpendQuery(query: Record<string, unknown>): SafeToSpendEvaluateQuery {
  const rawAsOf = query.as_of;
  const asOfDate = rawAsOf === undefined || rawAsOf === '' ? getTodayIST() : String(rawAsOf).trim();
  if (!isValidCalendarDate(asOfDate)) {
    throw new ValidationError('as_of must be a valid YYYY-MM-DD calendar date');
  }

  let extraIncomePaise: bigint | undefined;
  if (query.extra_income_paise !== undefined && query.extra_income_paise !== '') {
    extraIncomePaise = parseNonNegativePaiseInput(query.extra_income_paise);
  }

  let extraExpensePaise: bigint | undefined;
  if (query.extra_expense_paise !== undefined && query.extra_expense_paise !== '') {
    extraExpensePaise = parseNonNegativePaiseInput(query.extra_expense_paise);
  }

  let bufferOverridePaise: bigint | undefined;
  if (query.buffer_override_paise !== undefined && query.buffer_override_paise !== '') {
    bufferOverridePaise = parseNonNegativePaiseInput(query.buffer_override_paise);
  }

  let excludeCommitmentIds: string[] | undefined;
  if (typeof query.exclude_ids === 'string' && query.exclude_ids.trim().length > 0) {
    excludeCommitmentIds = query.exclude_ids
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => UUID_REGEX.test(s));
  }

  return {
    asOfDate,
    extraIncomePaise,
    extraExpensePaise,
    bufferOverridePaise,
    excludeCommitmentIds,
  };
}

export function validateListCommitmentsQuery(query: Record<string, unknown>): ListCommitmentsQuery {
  let kind: CashFlowCommitmentKind | undefined;
  if (query.kind !== undefined && query.kind !== '') {
    if (typeof query.kind !== 'string' || !VALID_KINDS.has(query.kind as CashFlowCommitmentKind)) {
      throw new ValidationError('Invalid commitment kind filter');
    }
    kind = query.kind as CashFlowCommitmentKind;
  }
  const activeOnly = query.active_only === 'true' || query.active_only === true;
  return { kind, activeOnly };
}
