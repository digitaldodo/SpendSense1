import { parseDateStr, todayIST } from '@spendsense/financial-modules/goal-planner';

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const UUID_V7_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MAX_POSTGRES_BIGINT = 9223372036854775807n;

export class GoalValidationError extends Error {
  public readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'GoalValidationError';
  }
}

export class GoalNotFoundError extends Error {
  public readonly statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = 'GoalNotFoundError';
  }
}

export class GoalConflictError extends Error {
  public readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'GoalConflictError';
  }
}

export interface ValidatedListGoalsQuery {
  includeDeleted: boolean;
  availableMonthlySavingsPaise?: bigint;
  asOfDate: string;
}

export interface ValidatedCreateGoalInput {
  id?: string;
  name: string;
  description: string | null;
  targetAmountPaise: bigint;
  monthlyContributionPaise: bigint;
  targetDate: string;
  priorityTier: 1 | 2 | 3;
  isActive: boolean;
  initialSavedPaise: bigint;
  initialContributionId?: string;
  initialContributionDate: string;
  initialNotes: string | null;
  idempotencyKey: string | null;
}

export interface ValidatedUpdateGoalInput {
  name?: string;
  description?: string | null;
  targetAmountPaise?: bigint;
  monthlyContributionPaise?: bigint;
  targetDate?: string;
  priorityTier?: 1 | 2 | 3;
  isActive?: boolean;
}

export interface ValidatedRecordContributionInput {
  id?: string;
  amountPaise: bigint;
  contributionDate: string;
  notes: string | null;
  idempotencyKey: string | null;
}

/**
 * Parses a paise amount supplied either as an exact integer string (preferred, preserves
 * full 64-bit precision) or a safe non-negative JavaScript integer.
 */
export function parsePaiseBigInt(
  raw: unknown,
  fieldName: string,
  options: { allowZero: boolean },
): bigint {
  let value: bigint;

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^(?:0|[1-9]\d*)$/.test(trimmed)) {
      throw new GoalValidationError(
        `Field '${fieldName}' must be a non-negative integer paise string`,
      );
    }
    value = BigInt(trimmed);
  } else if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      throw new GoalValidationError(
        `Field '${fieldName}' must be a safe non-negative integer (or decimal-integer string for large amounts)`,
      );
    }
    value = BigInt(raw);
  } else {
    throw new GoalValidationError(
      `Field '${fieldName}' must be an integer paise string or safe integer`,
    );
  }

  if (!options.allowZero && value <= 0n) {
    throw new GoalValidationError(`Field '${fieldName}' must be strictly greater than zero`);
  }
  if (value < 0n || value > MAX_POSTGRES_BIGINT) {
    throw new GoalValidationError(
      `Field '${fieldName}' exceeds supported 64-bit integer paise limit`,
    );
  }
  return value;
}

/**
 * Validates and parses non-negative PostgreSQL BIGINT paise values returning from the database.
 * Rejects unsafe JavaScript numbers (> Number.MAX_SAFE_INTEGER), non-integers, malformed strings,
 * and out-of-range values rather than silently corrupting monetary precision.
 */
export function parseStoredPaiseBigInt(raw: unknown, fieldName: string): bigint {
  let value: bigint;

  if (typeof raw === 'bigint') {
    value = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^(?:0|[1-9]\d*)$/.test(trimmed)) {
      throw new Error(
        `Invalid stored paise string for '${fieldName}': expected non-negative base-10 integer`,
      );
    }
    value = BigInt(trimmed);
  } else if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      throw new Error(
        `Unsafe or invalid numeric database paise value for '${fieldName}': ` +
          'must be a safe non-negative integer or exact string serialization',
      );
    }
    value = BigInt(raw);
  } else {
    throw new Error(`Invalid database paise payload type for '${fieldName}': ${typeof raw}`);
  }

  if (value < 0n || value > MAX_POSTGRES_BIGINT) {
    throw new Error(
      `Stored paise value for '${fieldName}' exceeds PostgreSQL BIGINT range [0, ${MAX_POSTGRES_BIGINT}]`,
    );
  }
  return value;
}

export function validateCalendarDate(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string') {
    throw new GoalValidationError(`Field '${fieldName}' must be a YYYY-MM-DD date string`);
  }
  const trimmed = raw.trim();
  try {
    parseDateStr(trimmed);
  } catch {
    throw new GoalValidationError(`Field '${fieldName}' must be a valid YYYY-MM-DD calendar date`);
  }
  return trimmed;
}

function validateUuidV7(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string' || !UUID_V7_REGEX.test(raw)) {
    throw new GoalValidationError(`Field '${fieldName}' must be a valid UUID v7`);
  }
  return raw.toLowerCase();
}

export function validateGoalParamId(id: string): string {
  if (!UUID_REGEX.test(id)) {
    throw new GoalValidationError('Goal ID must be a valid UUID');
  }
  return id.toLowerCase();
}

function validateOptionalText(
  raw: unknown,
  fieldName: string,
  maxLength: number,
): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') {
    throw new GoalValidationError(`Field '${fieldName}' must be a string or null`);
  }
  if (raw.length > maxLength) {
    throw new GoalValidationError(`Field '${fieldName}' cannot exceed ${maxLength} characters`);
  }
  return raw;
}

function validatePriorityTier(raw: unknown): 1 | 2 | 3 {
  if (raw !== 1 && raw !== 2 && raw !== 3) {
    throw new GoalValidationError("Field 'priorityTier' must be 1, 2, or 3");
  }
  return raw;
}

function validateIdempotencyKey(raw: unknown, fieldName: string): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new GoalValidationError(`Field '${fieldName}' must be a string`);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > 128) {
    throw new GoalValidationError(`Field '${fieldName}' cannot exceed 128 characters`);
  }
  return trimmed;
}

export function validateListGoalsQuery(
  query: Record<string, unknown>,
): ValidatedListGoalsQuery {
  const rawIncludeDeleted = query.include_deleted ?? query.includeDeleted;
  let includeDeleted = false;
  if (rawIncludeDeleted !== undefined) {
    if (rawIncludeDeleted === 'true' || rawIncludeDeleted === true) {
      includeDeleted = true;
    } else if (rawIncludeDeleted === 'false' || rawIncludeDeleted === false) {
      includeDeleted = false;
    } else {
      throw new GoalValidationError("Query param 'include_deleted' must be 'true' or 'false'");
    }
  }

  const rawSavings =
    query.available_monthly_savings_paise ?? query.availableMonthlySavingsPaise;
  const availableMonthlySavingsPaise =
    rawSavings !== undefined && rawSavings !== ''
      ? parsePaiseBigInt(rawSavings, 'available_monthly_savings_paise', { allowZero: true })
      : undefined;

  const rawAsOf = query.as_of_date ?? query.asOfDate;
  const asOfDate =
    rawAsOf !== undefined && rawAsOf !== ''
      ? validateCalendarDate(rawAsOf, 'as_of_date')
      : todayIST();

  return {
    includeDeleted,
    availableMonthlySavingsPaise,
    asOfDate,
  };
}

export function validateCreateGoalRequest(body: unknown): ValidatedCreateGoalInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new GoalValidationError('Request body must be a valid JSON object');
  }
  const payload = body as Record<string, unknown>;

  const id =
    payload.id !== undefined && payload.id !== null
      ? validateUuidV7(payload.id, 'id')
      : undefined;

  if (typeof payload.name !== 'string') {
    throw new GoalValidationError("Field 'name' is required and must be a string");
  }
  const trimmedName = payload.name.trim();
  if (trimmedName.length === 0 || trimmedName.length > 120) {
    throw new GoalValidationError("Field 'name' must be between 1 and 120 non-whitespace characters");
  }

  const description = validateOptionalText(payload.description, 'description', 500) ?? null;

  const targetAmountPaise = parsePaiseBigInt(payload.targetAmountPaise, 'targetAmountPaise', {
    allowZero: false,
  });

  const monthlyContributionPaise =
    payload.monthlyContributionPaise !== undefined && payload.monthlyContributionPaise !== null
      ? parsePaiseBigInt(payload.monthlyContributionPaise, 'monthlyContributionPaise', {
          allowZero: true,
        })
      : 0n;

  const targetDate = validateCalendarDate(payload.targetDate, 'targetDate');

  const priorityTier =
    payload.priorityTier !== undefined && payload.priorityTier !== null
      ? validatePriorityTier(payload.priorityTier)
      : 2;

  let isActive = true;
  if (payload.isActive !== undefined) {
    if (typeof payload.isActive !== 'boolean') {
      throw new GoalValidationError("Field 'isActive' must be a boolean");
    }
    isActive = payload.isActive;
  }

  const initialSavedPaise =
    payload.initialSavedPaise !== undefined && payload.initialSavedPaise !== null
      ? parsePaiseBigInt(payload.initialSavedPaise, 'initialSavedPaise', { allowZero: true })
      : 0n;

  const initialContributionId =
    payload.initialContributionId !== undefined && payload.initialContributionId !== null
      ? validateUuidV7(payload.initialContributionId, 'initialContributionId')
      : undefined;

  if (initialSavedPaise > 0n && !isActive) {
    throw new GoalValidationError(
      'Cannot record a positive initialSavedPaise on an inactive goal',
    );
  }

  const initialContributionDate =
    payload.initialContributionDate !== undefined && payload.initialContributionDate !== null
      ? validateCalendarDate(payload.initialContributionDate, 'initialContributionDate')
      : todayIST();

  const initialNotes = validateOptionalText(payload.initialNotes, 'initialNotes', 500) ?? null;
  const idempotencyKey = validateIdempotencyKey(payload.idempotencyKey, 'idempotencyKey');

  return {
    id,
    name: trimmedName,
    description,
    targetAmountPaise,
    monthlyContributionPaise,
    targetDate,
    priorityTier,
    isActive,
    initialSavedPaise,
    initialContributionId,
    initialContributionDate,
    initialNotes,
    idempotencyKey,
  };
}

const PROTECTED_UPDATE_FIELDS = [
  'id',
  'user_id',
  'userId',
  'current_saved_paise',
  'currentSavedPaise',
  'created_at',
  'createdAt',
  'updated_at',
  'updatedAt',
  'deleted_at',
  'deletedAt',
] as const;

export function validateUpdateGoalRequest(body: unknown): ValidatedUpdateGoalInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new GoalValidationError('Request body must be a valid JSON object');
  }
  const payload = body as Record<string, unknown>;

  for (const forbidden of PROTECTED_UPDATE_FIELDS) {
    if (forbidden in payload && payload[forbidden] !== undefined) {
      throw new GoalValidationError(`Field '${forbidden}' is protected and cannot be modified`);
    }
  }

  const out: ValidatedUpdateGoalInput = {};
  let hasUpdate = false;

  if ('name' in payload && payload.name !== undefined) {
    if (typeof payload.name !== 'string') {
      throw new GoalValidationError("Field 'name' must be a string");
    }
    const trimmed = payload.name.trim();
    if (trimmed.length === 0 || trimmed.length > 120) {
      throw new GoalValidationError("Field 'name' must be between 1 and 120 non-whitespace characters");
    }
    out.name = trimmed;
    hasUpdate = true;
  }

  if ('description' in payload && payload.description !== undefined) {
    out.description = validateOptionalText(payload.description, 'description', 500) ?? null;
    hasUpdate = true;
  }

  if ('targetAmountPaise' in payload && payload.targetAmountPaise !== undefined) {
    out.targetAmountPaise = parsePaiseBigInt(payload.targetAmountPaise, 'targetAmountPaise', {
      allowZero: false,
    });
    hasUpdate = true;
  }

  if ('monthlyContributionPaise' in payload && payload.monthlyContributionPaise !== undefined) {
    out.monthlyContributionPaise = parsePaiseBigInt(
      payload.monthlyContributionPaise,
      'monthlyContributionPaise',
      { allowZero: true },
    );
    hasUpdate = true;
  }

  if ('targetDate' in payload && payload.targetDate !== undefined) {
    out.targetDate = validateCalendarDate(payload.targetDate, 'targetDate');
    hasUpdate = true;
  }

  if ('priorityTier' in payload && payload.priorityTier !== undefined) {
    out.priorityTier = validatePriorityTier(payload.priorityTier);
    hasUpdate = true;
  }

  if ('isActive' in payload && payload.isActive !== undefined) {
    if (typeof payload.isActive !== 'boolean') {
      throw new GoalValidationError("Field 'isActive' must be a boolean");
    }
    out.isActive = payload.isActive;
    hasUpdate = true;
  }

  if (!hasUpdate) {
    throw new GoalValidationError('At least one mutable goal field must be provided');
  }

  return out;
}

export function validateRecordContributionRequest(
  body: unknown,
  headerIdempotencyKey?: string,
): ValidatedRecordContributionInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new GoalValidationError('Request body must be a valid JSON object');
  }
  const payload = body as Record<string, unknown>;

  const id =
    payload.id !== undefined && payload.id !== null
      ? validateUuidV7(payload.id, 'id')
      : undefined;

  const amountPaise = parsePaiseBigInt(payload.amountPaise, 'amountPaise', {
    allowZero: false,
  });

  const contributionDate =
    payload.contributionDate !== undefined && payload.contributionDate !== null
      ? validateCalendarDate(payload.contributionDate, 'contributionDate')
      : todayIST();

  const notes = validateOptionalText(payload.notes, 'notes', 500) ?? null;

  const bodyKey = validateIdempotencyKey(payload.idempotencyKey, 'idempotencyKey');
  const headerKey = validateIdempotencyKey(headerIdempotencyKey, 'Idempotency-Key');

  if (bodyKey !== null && headerKey !== null && bodyKey !== headerKey) {
    throw new GoalValidationError(
      "Header 'Idempotency-Key' and body 'idempotencyKey' do not match",
    );
  }

  return {
    id,
    amountPaise,
    contributionDate,
    notes,
    idempotencyKey: headerKey ?? bodyKey,
  };
}
