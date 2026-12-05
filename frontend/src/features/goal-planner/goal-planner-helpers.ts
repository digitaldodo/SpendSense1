import { formatPaiseToINR, getTodayIST } from '@/lib/format';
import {
  parseINRInputToPaiseString,
  parsePercentToBasisPoints,
} from './money-input';
import type {
  CreateGoalRequest,
  GoalContributionDTO,
  GoalPriorityTier,
  GoalStatus,
  GoalWithProgressDTO,
  ListGoalsResponse,
  RecordContributionRequest,
  UpdateGoalRequest,
} from './types';
import { paiseStringToInputDecimal } from './money-input';

export type GoalStatusFilter = 'all' | GoalStatus;

export interface GoalFilterCriteria {
  searchQuery: string;
  statusFilter: GoalStatusFilter;
}

export interface GoalFormDraft {
  name: string;
  description: string;
  targetAmountInr: string;
  targetDate: string;
  monthlyContributionInr: string;
  priorityTier: GoalPriorityTier;
  isActive: boolean;
  includeOpeningBalance: boolean;
  initialSavedInr: string;
  initialContributionDate: string;
  initialNotes: string;
}

export interface GoalDraftIds {
  goalId: string;
  initialContributionId: string;
}

const VALID_ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isValidCalendarDateStr(dateStr: string): boolean {
  if (!VALID_ISO_DATE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return (
    utc.getUTCFullYear() === y &&
    utc.getUTCMonth() === m - 1 &&
    utc.getUTCDate() === d
  );
}

export function createInitialGoalFormDraft(): GoalFormDraft {
  return {
    name: '',
    description: '',
    targetAmountInr: '',
    targetDate: '',
    monthlyContributionInr: '',
    priorityTier: 2,
    isActive: true,
    includeOpeningBalance: false,
    initialSavedInr: '',
    initialContributionDate: getTodayIST(),
    initialNotes: '',
  };
}

/**
 * Formats a backend decimal-integer paise string to Indian Rupee display text
 * using exact BigInt precision.
 */
export function formatPaiseStringToINR(paiseStr: string): string {
  const trimmed = paiseStr.trim();
  if (!/^-?(?:0|[1-9]\d*)$/.test(trimmed)) {
    return '₹0.00';
  }
  return formatPaiseToINR(BigInt(trimmed));
}

/**
 * Filters backend-returned goals cleanly using only API-provided attributes.
 */
export function filterGoals(
  goals: readonly GoalWithProgressDTO[],
  criteria: GoalFilterCriteria,
): GoalWithProgressDTO[] {
  const normalizedSearch = criteria.searchQuery.trim().toLowerCase();

  return goals.filter((goal) => {
    if (criteria.statusFilter !== 'all' && goal.status !== criteria.statusFilter) {
      return false;
    }
    if (normalizedSearch.length > 0) {
      const nameMatches = goal.name.toLowerCase().includes(normalizedSearch);
      const descMatches = (goal.description ?? '')
        .toLowerCase()
        .includes(normalizedSearch);
      if (!nameMatches && !descMatches) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Aggregates saved and target totals across non-deleted goals from the API response
 * while keeping shortfall, commitments, and waterfall pool figures verbatim from backend DTOs.
 */
export function extractGoalOverviewMetrics(data: ListGoalsResponse): {
  totalSavedPaise: string;
  totalTargetPaise: string;
  activeCount: number;
  nonDeletedCount: number;
} {
  let totalSaved = 0n;
  let totalTarget = 0n;
  let activeCount = 0;
  let nonDeletedCount = 0;

  for (const goal of data.goals) {
    if (goal.deletedAt !== null) continue;
    nonDeletedCount += 1;
    if (goal.isActive) activeCount += 1;
    totalSaved += BigInt(goal.currentSavedPaise);
    totalTarget += BigInt(goal.targetAmountPaise);
  }

  return {
    totalSavedPaise: totalSaved.toString(),
    totalTargetPaise: totalTarget.toString(),
    activeCount,
    nonDeletedCount,
  };
}

export interface GoalFormValidationSuccess {
  ok: true;
  payload: CreateGoalRequest;
}

export interface GoalFormValidationFailure {
  ok: false;
  error: string;
}

/**
 * Validates Goal Creation inputs and converts rupee entries to exact paise strings
 * without floating-point arithmetic. Uses stable caller-supplied UUIDv7 draft IDs
 * so transient retries remain consistent with backend uniqueness checks.
 */
export function validateAndBuildCreateGoalPayload(
  draft: GoalFormDraft,
  draftIds: GoalDraftIds,
): GoalFormValidationSuccess | GoalFormValidationFailure {
  const trimmedName = draft.name.trim();
  if (trimmedName.length === 0 || trimmedName.length > 120) {
    return {
      ok: false,
      error: 'Goal name must be between 1 and 120 characters.',
    };
  }

  if (draft.description.length > 500) {
    return {
      ok: false,
      error: 'Description cannot exceed 500 characters.',
    };
  }

  let targetAmountPaise: string;
  try {
    targetAmountPaise = parseINRInputToPaiseString(draft.targetAmountInr, {
      allowZero: false,
    });
  } catch (err: unknown) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Target amount: ${err.message}`
          : 'Enter a valid positive target amount.',
    };
  }

  const trimmedDate = draft.targetDate.trim();
  if (!isValidCalendarDateStr(trimmedDate)) {
    return {
      ok: false,
      error: 'Please enter a valid target date (YYYY-MM-DD).',
    };
  }

  let monthlyContributionPaise = '0';
  if (draft.monthlyContributionInr.trim().length > 0) {
    try {
      monthlyContributionPaise = parseINRInputToPaiseString(
        draft.monthlyContributionInr,
        { allowZero: true },
      );
    } catch (err: unknown) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? `Monthly contribution: ${err.message}`
            : 'Enter a valid monthly contribution amount.',
      };
    }
  }

  let initialSavedPaise: string | undefined;
  let initialContributionId: string | undefined;
  let initialContributionDate: string | undefined;
  let initialNotes: string | null | undefined;

  if (draft.includeOpeningBalance && draft.initialSavedInr.trim().length > 0) {
    try {
      const parsedInitial = parseINRInputToPaiseString(draft.initialSavedInr, {
        allowZero: true,
      });
      if (BigInt(parsedInitial) > 0n) {
        if (!draft.isActive) {
          return {
            ok: false,
            error:
              'Paused/inactive goals cannot include a positive opening saved balance.',
          };
        }
        const trimmedInitialDate = draft.initialContributionDate.trim();
        if (!isValidCalendarDateStr(trimmedInitialDate)) {
          return {
            ok: false,
            error: 'Please enter a valid opening contribution date (YYYY-MM-DD).',
          };
        }
        if (draft.initialNotes.length > 500) {
          return {
            ok: false,
            error: 'Opening contribution notes cannot exceed 500 characters.',
          };
        }
        initialSavedPaise = parsedInitial;
        initialContributionId = draftIds.initialContributionId;
        initialContributionDate = trimmedInitialDate;
        initialNotes =
          draft.initialNotes.trim().length > 0 ? draft.initialNotes.trim() : null;
      }
    } catch (err: unknown) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? `Starting saved amount: ${err.message}`
            : 'Enter a valid starting saved balance.',
      };
    }
  }

  const payload: CreateGoalRequest = {
    id: draftIds.goalId,
    name: trimmedName,
    description: draft.description.trim().length > 0 ? draft.description.trim() : null,
    targetAmountPaise,
    monthlyContributionPaise,
    targetDate: trimmedDate,
    priorityTier: draft.priorityTier,
    isActive: draft.isActive,
    ...(initialSavedPaise !== undefined
      ? {
          initialSavedPaise,
          initialContributionId,
          initialContributionDate,
          initialNotes,
        }
      : {}),
  };

  return { ok: true, payload };
}

// ---------------------------------------------------------------------------
// Goal Editing Helpers (PATCH /api/backend/planning/goals/:id)
// ---------------------------------------------------------------------------

export interface GoalEditDraft {
  name: string;
  description: string;
  targetAmountInr: string;
  targetDate: string;
  monthlyContributionInr: string;
  priorityTier: GoalPriorityTier;
  isActive: boolean;
}

export function createGoalEditDraft(goal: GoalWithProgressDTO): GoalEditDraft {
  return {
    name: goal.name,
    description: goal.description ?? '',
    targetAmountInr: paiseStringToInputDecimal(goal.targetAmountPaise),
    targetDate: goal.targetDate,
    monthlyContributionInr: paiseStringToInputDecimal(goal.monthlyContributionPaise),
    priorityTier: goal.priorityTier,
    isActive: goal.isActive,
  };
}

export type GoalEditValidationResult =
  | { ok: true; payload: UpdateGoalRequest }
  | { ok: false; error: string };

/**
 * Validates Goal Edit inputs and emits ONLY mutable fields changed from `original`.
 * Protected fields (id, user_id, currentSavedPaise, deletedAt, timestamps) are never sent.
 */
export function validateAndBuildUpdateGoalPayload(
  draft: GoalEditDraft,
  original: GoalWithProgressDTO,
): GoalEditValidationResult {
  const trimmedName = draft.name.trim();
  if (trimmedName.length === 0 || trimmedName.length > 120) {
    return {
      ok: false,
      error: 'Goal name must be between 1 and 120 characters.',
    };
  }

  if (draft.description.length > 500) {
    return {
      ok: false,
      error: 'Description cannot exceed 500 characters.',
    };
  }

  let targetAmountPaise: string;
  try {
    targetAmountPaise = parseINRInputToPaiseString(draft.targetAmountInr, {
      allowZero: false,
    });
  } catch (err: unknown) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Target amount: ${err.message}`
          : 'Enter a valid positive target amount.',
    };
  }

  const trimmedDate = draft.targetDate.trim();
  if (!isValidCalendarDateStr(trimmedDate)) {
    return {
      ok: false,
      error: 'Please enter a valid target date (YYYY-MM-DD).',
    };
  }

  let monthlyContributionPaise = '0';
  if (draft.monthlyContributionInr.trim().length > 0) {
    try {
      monthlyContributionPaise = parseINRInputToPaiseString(
        draft.monthlyContributionInr,
        { allowZero: true },
      );
    } catch (err: unknown) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? `Monthly contribution: ${err.message}`
            : 'Enter a valid monthly contribution amount.',
      };
    }
  }

  const normalizedDesc =
    draft.description.trim().length > 0 ? draft.description.trim() : null;

  const payload: UpdateGoalRequest = {};
  let changed = false;

  if (trimmedName !== original.name) {
    payload.name = trimmedName;
    changed = true;
  }
  if (normalizedDesc !== (original.description ?? null)) {
    payload.description = normalizedDesc;
    changed = true;
  }
  if (targetAmountPaise !== original.targetAmountPaise) {
    payload.targetAmountPaise = targetAmountPaise;
    changed = true;
  }
  if (monthlyContributionPaise !== original.monthlyContributionPaise) {
    payload.monthlyContributionPaise = monthlyContributionPaise;
    changed = true;
  }
  if (trimmedDate !== original.targetDate) {
    payload.targetDate = trimmedDate;
    changed = true;
  }
  if (draft.priorityTier !== original.priorityTier) {
    payload.priorityTier = draft.priorityTier;
    changed = true;
  }
  if (draft.isActive !== original.isActive) {
    payload.isActive = draft.isActive;
    changed = true;
  }

  if (!changed) {
    return {
      ok: false,
      error: 'No changes detected to update.',
    };
  }

  return { ok: true, payload };
}

// ---------------------------------------------------------------------------
// Contribution Recording & Deterministic History Helpers
// ---------------------------------------------------------------------------

export interface ContributionDraft {
  amountInr: string;
  contributionDate: string;
  notes: string;
}

export interface ContributionAttemptTokens {
  contributionId: string;
  idempotencyKey: string;
}

export function createInitialContributionDraft(): ContributionDraft {
  return {
    amountInr: '',
    contributionDate: getTodayIST(),
    notes: '',
  };
}

export type ContributionValidationResult =
  | { ok: true; payload: RecordContributionRequest; idempotencyKey: string }
  | { ok: false; error: string };

/**
 * Validates contribution fields against backend rules (`amountPaise > 0`,
 * valid `YYYY-MM-DD`, `notes <= 500`) and binds stable attempt idempotency tokens.
 */
export function validateAndBuildContributionPayload(
  draft: ContributionDraft,
  tokens: ContributionAttemptTokens,
): ContributionValidationResult {
  let amountPaise: string;
  try {
    amountPaise = parseINRInputToPaiseString(draft.amountInr, { allowZero: false });
  } catch (err: unknown) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Contribution amount: ${err.message}`
          : 'Enter a valid positive contribution amount.',
    };
  }

  const trimmedDate = draft.contributionDate.trim();
  if (!isValidCalendarDateStr(trimmedDate)) {
    return {
      ok: false,
      error: 'Please enter a valid contribution date (YYYY-MM-DD).',
    };
  }

  if (draft.notes.length > 500) {
    return {
      ok: false,
      error: 'Notes cannot exceed 500 characters.',
    };
  }

  const normalizedNotes =
    draft.notes.trim().length > 0 ? draft.notes.trim() : null;

  return {
    ok: true,
    idempotencyKey: tokens.idempotencyKey,
    payload: {
      id: tokens.contributionId,
      amountPaise,
      contributionDate: trimmedDate,
      notes: normalizedNotes,
      idempotencyKey: tokens.idempotencyKey,
    },
  };
}

/**
 * Deterministic ordering matching backend `(contribution_date DESC, created_at DESC, id DESC)`.
 */
export function sortContributionsDeterministic(
  contributions: readonly GoalContributionDTO[],
): GoalContributionDTO[] {
  return [...contributions].sort((a, b) => {
    if (a.contributionDate !== b.contributionDate) {
      return b.contributionDate.localeCompare(a.contributionDate);
    }
    if (a.createdAt !== b.createdAt) {
      return b.createdAt.localeCompare(a.createdAt);
    }
    return b.id.localeCompare(a.id);
  });
}

export { parsePercentToBasisPoints };
