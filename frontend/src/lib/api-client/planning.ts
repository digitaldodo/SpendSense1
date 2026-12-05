import { authEvents } from '@/features/auth/auth-events';
import type {
  CreateGoalRequest,
  CreateGoalResponse,
  GoalDetailResponse,
  ListContributionsResponse,
  ListGoalsQuery,
  ListGoalsResponse,
  RecordContributionRequest,
  RecordContributionResponse,
  SoftDeleteGoalResponse,
  UpdateGoalRequest,
  UpdateGoalResponse,
} from '@/features/goal-planner/types';
import type {
  PurchaseSimulateReadyResponse,
  PurchaseSimulateRequest,
} from '@/features/purchase-simulator/types';

export interface PlanningRequestOptions {
  onSessionExpired?: () => void;
}

export interface RecordContributionRequestOptions extends PlanningRequestOptions {
  idempotencyKey?: string | null;
}

export class PlanningApiError extends Error {
  public readonly statusCode: number;
  public readonly reason?: string;
  public readonly status?: string;

  constructor(
    message: string,
    statusCode: number,
    options?: { reason?: string; status?: string },
  ) {
    super(message);
    this.name = 'PlanningApiError';
    this.statusCode = statusCode;
    this.reason = options?.reason;
    this.status = options?.status;
  }
}

function handleUnauthorized(options?: PlanningRequestOptions): void {
  if (options?.onSessionExpired) {
    options.onSessionExpired();
    return;
  }
  authEvents.broadcast({ type: 'SESSION_EXPIRED', timestamp: Date.now() });
}

export function buildPlanningApiError(
  statusCode: number,
  rawBody: unknown,
  fallbackMessage: string,
): PlanningApiError {
  const payload =
    rawBody && typeof rawBody === 'object'
      ? (rawBody as Record<string, unknown>)
      : null;

  const message =
    payload && typeof payload.message === 'string' && payload.message.trim().length > 0
      ? payload.message
      : `${fallbackMessage} (${statusCode})`;
  const reason =
    payload && typeof payload.reason === 'string' ? payload.reason : undefined;
  const status =
    payload && typeof payload.status === 'string' ? payload.status : undefined;

  return new PlanningApiError(message, statusCode, { reason, status });
}

async function requestPlanningJson<T>(
  url: string,
  init: RequestInit,
  fallbackMessage: string,
  options?: PlanningRequestOptions,
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    cache: 'no-store',
  });

  const data = (await response.json().catch(() => null)) as unknown;

  if (response.status === 401) {
    handleUnauthorized(options);
  }

  if (!response.ok) {
    throw buildPlanningApiError(response.status, data, fallbackMessage);
  }

  if (data === null) {
    throw new PlanningApiError(fallbackMessage, response.status);
  }

  return data as T;
}

export async function fetchGoals(
  query: ListGoalsQuery = {},
  options?: PlanningRequestOptions,
): Promise<ListGoalsResponse> {
  const params = new URLSearchParams();
  if (query.include_deleted !== undefined) {
    params.set('include_deleted', String(query.include_deleted));
  }
  if (query.available_monthly_savings_paise !== undefined) {
    params.set('available_monthly_savings_paise', query.available_monthly_savings_paise);
  }
  if (query.as_of_date) {
    params.set('as_of_date', query.as_of_date);
  }

  const qs = params.toString();
  const url = qs ? `/api/backend/planning/goals?${qs}` : '/api/backend/planning/goals';

  return requestPlanningJson<ListGoalsResponse>(
    url,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
    'Failed to load financial goals',
    options,
  );
}

export async function createGoal(
  req: CreateGoalRequest,
  options?: PlanningRequestOptions,
): Promise<CreateGoalResponse> {
  return requestPlanningJson<CreateGoalResponse>(
    '/api/backend/planning/goals',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(req),
    },
    'Failed to create financial goal',
    options,
  );
}

export async function fetchGoalDetail(
  goalId: string,
  options?: PlanningRequestOptions,
): Promise<GoalDetailResponse> {
  return requestPlanningJson<GoalDetailResponse>(
    `/api/backend/planning/goals/${encodeURIComponent(goalId)}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
    'Failed to load financial goal',
    options,
  );
}

export async function updateGoal(
  goalId: string,
  req: UpdateGoalRequest,
  options?: PlanningRequestOptions,
): Promise<UpdateGoalResponse> {
  return requestPlanningJson<UpdateGoalResponse>(
    `/api/backend/planning/goals/${encodeURIComponent(goalId)}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(req),
    },
    'Failed to update financial goal',
    options,
  );
}

export async function softDeleteGoal(
  goalId: string,
  options?: PlanningRequestOptions,
): Promise<SoftDeleteGoalResponse> {
  return requestPlanningJson<SoftDeleteGoalResponse>(
    `/api/backend/planning/goals/${encodeURIComponent(goalId)}`,
    {
      method: 'DELETE',
      headers: { Accept: 'application/json' },
    },
    'Failed to delete financial goal',
    options,
  );
}

export async function recordGoalContribution(
  goalId: string,
  req: RecordContributionRequest,
  options?: RecordContributionRequestOptions,
): Promise<RecordContributionResponse> {
  const effectiveKey =
    options?.idempotencyKey !== undefined
      ? options.idempotencyKey
      : req.idempotencyKey;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (typeof effectiveKey === 'string' && effectiveKey.trim().length > 0) {
    headers['Idempotency-Key'] = effectiveKey.trim();
  }

  return requestPlanningJson<RecordContributionResponse>(
    `/api/backend/planning/goals/${encodeURIComponent(goalId)}/contributions`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(req),
    },
    'Failed to record goal contribution',
    options,
  );
}

export async function fetchGoalContributions(
  goalId: string,
  options?: PlanningRequestOptions,
): Promise<ListContributionsResponse> {
  return requestPlanningJson<ListContributionsResponse>(
    `/api/backend/planning/goals/${encodeURIComponent(goalId)}/contributions`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
    'Failed to load goal contributions',
    options,
  );
}

export async function simulatePurchase(
  req: PurchaseSimulateRequest,
  options?: PlanningRequestOptions,
): Promise<PurchaseSimulateReadyResponse> {
  return requestPlanningJson<PurchaseSimulateReadyResponse>(
    '/api/backend/planning/purchase-simulate',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(req),
    },
    'Failed to evaluate purchase simulation',
    options,
  );
}
