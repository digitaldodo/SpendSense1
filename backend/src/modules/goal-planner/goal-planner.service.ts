import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { v7 as uuidv7 } from 'uuid';
import {
  computeGoalCommitment,
  computeGoalProgress,
  getISTMonthBoundaries,
  max0,
  runPriorityWaterfall,
  todayIST,
  toPaiseGoalCommitmentSummary,
  type ContributionRecord,
  type FundingStatus,
  type GoalCommitmentPaiseSummary,
  type GoalCommitmentSummary,
  type GoalInput,
  type GoalStatus,
} from '@spendsense/financial-modules/goal-planner';
import type { AppConfig } from '../../config/index.js';
import {
  GoalConflictError,
  GoalNotFoundError,
  GoalValidationError,
  MAX_POSTGRES_BIGINT,
  UUID_V7_REGEX,
  parseStoredPaiseBigInt,
  type ValidatedCreateGoalInput,
  type ValidatedListGoalsQuery,
  type ValidatedRecordContributionInput,
  type ValidatedUpdateGoalInput,
} from './goal-planner.validation.js';

export interface StoredFinancialGoalRow {
  id: string;
  user_id: string;
  name: string;
  description: string | null;
  target_amount_paise: string | number;
  current_saved_paise: string | number;
  monthly_contribution_paise: string | number;
  target_date: string;
  priority_tier: 1 | 2 | 3;
  is_active: boolean;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface StoredGoalContributionRow {
  id: string;
  goal_id: string;
  user_id: string;
  amount_paise: string | number;
  contribution_date: string;
  notes: string | null;
  idempotency_key: string | null;
  created_at: string;
}

export interface GoalWithProgressDTO {
  id: string;
  name: string;
  description: string | null;
  targetAmountPaise: string;
  currentSavedPaise: string;
  monthlyContributionPaise: string;
  targetDate: string;
  priorityTier: 1 | 2 | 3;
  isActive: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  progressBps: number;
  progressPercent: number;
  shortfallPaise: string;
  status: GoalStatus;
  monthsToComplete: number | null;
  projectedCompletionDate: string | null;
  delayMonths: number | null;
}

export interface GoalAllocationDTO {
  goalId: string;
  allocatedPaise: string;
  desiredPaise: string;
  fundingStatus: FundingStatus;
}

export interface GoalContributionDTO {
  id: string;
  goalId: string;
  amountPaise: string;
  contributionDate: string;
  notes: string | null;
  idempotencyKey: string | null;
  createdAt: string;
}

export interface GoalCommitmentDTO {
  cycleStart: string;
  cycleEnd: string;
  totalMonthlyContributionPaise: string;
  totalShortfallPaise: string;
  paidThisCyclePaise: string;
  remainingUnpaidPaise: string;
  goals: Array<{
    id: string;
    name: string;
    priorityTier: 1 | 2 | 3;
    monthlyContributionPaise: string;
    shortfallPaise: string;
    paidThisCyclePaise: string;
    remainingUnpaidPaise: string;
    targetDate: string;
  }>;
}

export interface ListGoalsResponse {
  goals: GoalWithProgressDTO[];
  allocations: GoalAllocationDTO[];
  commitments: GoalCommitmentDTO;
  summary: {
    totalAllocatedPaise: string;
    totalUnfundedPaise: string;
    availableMonthlySavingsPaise: string;
    asOfDate: string;
  };
}

export interface GoalDetailResponse {
  goal: GoalWithProgressDTO;
  contributions: GoalContributionDTO[];
}

export interface RecordContributionResult {
  contribution: GoalContributionDTO;
  goal: GoalWithProgressDTO;
  replayed: boolean;
}

export interface IGoalCommitmentProvider {
  getScheduledSavingsDomain(
    userId: string,
    token?: string,
    asOfDate?: string,
  ): Promise<GoalCommitmentSummary>;
  getScheduledSavings(
    userId: string,
    token?: string,
    asOfDate?: string,
  ): Promise<GoalCommitmentPaiseSummary>;
}

export interface IGoalPlannerService extends IGoalCommitmentProvider {
  listGoals(
    userId: string,
    query: ValidatedListGoalsQuery,
    token?: string,
  ): Promise<ListGoalsResponse>;
  createGoal(
    userId: string,
    input: ValidatedCreateGoalInput,
    token?: string,
  ): Promise<GoalWithProgressDTO>;
  getGoal(
    userId: string,
    goalId: string,
    token?: string,
  ): Promise<GoalDetailResponse>;
  updateGoal(
    userId: string,
    goalId: string,
    input: ValidatedUpdateGoalInput,
    token?: string,
  ): Promise<GoalWithProgressDTO>;
  softDeleteGoal(
    userId: string,
    goalId: string,
    token?: string,
  ): Promise<{ deleted: true; id: string; deletedAt: string }>;
  recordContribution(
    userId: string,
    goalId: string,
    input: ValidatedRecordContributionInput,
    token?: string,
  ): Promise<RecordContributionResult>;
  listContributions(
    userId: string,
    goalId: string,
    token?: string,
  ): Promise<{ goalId: string; contributions: GoalContributionDTO[] }>;
  /** Internal helper for purchase-simulator: returns active goals as bigint domain inputs. */
  getOwnedGoalsForDomain(userId: string, token?: string): Promise<GoalInput[]>;
}

const PAISE_JSON_KEYS = new Set([
  'target_amount_paise',
  'current_saved_paise',
  'monthly_contribution_paise',
  'amount_paise',
]);

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Quotes PostgREST JSON integer literals for known paise columns (or any bare JSON
 * integer exceeding Number.MAX_SAFE_INTEGER) BEFORE V8 `JSON.parse()` runs inside
 * `@supabase/postgrest-js`, preventing silent IEEE-754 rounding of 64-bit BIGINT values.
 */
export function quoteUnsafePostgrestBigInts(jsonText: string): string {
  if (!jsonText) return jsonText;

  let out = '';
  let i = 0;
  const len = jsonText.length;
  let lastKey: string | null = null;
  let expectingValue = false;

  while (i < len) {
    const ch = jsonText[i]!;

    // Copy JSON strings verbatim, tracking property keys before ':'
    if (ch === '"') {
      const start = i;
      i += 1;
      while (i < len) {
        const c = jsonText[i]!;
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      const token = jsonText.slice(start, i);
      out += token;

      // Peek past whitespace to see if this string is an object key
      let j = i;
      while (j < len && /\s/.test(jsonText[j]!)) j += 1;
      if (j < len && jsonText[j] === ':') {
        try {
          lastKey = JSON.parse(token) as string;
        } catch {
          lastKey = null;
        }
      } else {
        expectingValue = false;
      }
      continue;
    }

    if (ch === ':' || ch === '[' || ch === ',') {
      out += ch;
      if (ch === ',') {
        lastKey = null;
      }
      expectingValue = true;
      i += 1;
      continue;
    }

    if (ch === '}' || ch === ']') {
      out += ch;
      lastKey = null;
      expectingValue = false;
      i += 1;
      continue;
    }

    if (expectingValue && (ch === '-' || (ch >= '0' && ch <= '9'))) {
      const start = i;
      if (jsonText[i] === '-') i += 1;
      while (i < len && jsonText[i]! >= '0' && jsonText[i]! <= '9') i += 1;
      let isFloat = false;
      if (i < len && jsonText[i] === '.') {
        isFloat = true;
        i += 1;
        while (i < len && jsonText[i]! >= '0' && jsonText[i]! <= '9') i += 1;
      }
      if (i < len && (jsonText[i] === 'e' || jsonText[i] === 'E')) {
        isFloat = true;
        i += 1;
        if (i < len && (jsonText[i] === '+' || jsonText[i] === '-')) i += 1;
        while (i < len && jsonText[i]! >= '0' && jsonText[i]! <= '9') i += 1;
      }

      const numToken = jsonText.slice(start, i);
      const isValidInt = !isFloat && /^-?(?:0|[1-9]\d*)$/.test(numToken);
      let shouldQuote = false;
      if (isValidInt) {
        if (lastKey !== null && PAISE_JSON_KEYS.has(lastKey)) {
          shouldQuote = true;
        } else if (numToken.length >= 16) {
          const parsed = BigInt(numToken);
          shouldQuote = parsed > MAX_SAFE_BIGINT || parsed < -MAX_SAFE_BIGINT;
        }
      }

      out += shouldQuote ? `"${numToken}"` : numToken;
      expectingValue = false;
      continue;
    }

    if (!/\s/.test(ch)) {
      expectingValue = false;
    }
    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Wraps fetch passed to `@supabase/supabase-js` so PostgREST JSON BIGINT paise values
 * are preserved as exact base-10 strings prior to `JSON.parse()`.
 */
export function createBigIntSafePostgrestFetch(
  baseFetch: typeof fetch = fetch,
): typeof fetch {
  return async (input, init) => {
    const response = await baseFetch(input, init);
    if (!response.ok || response.status === 204 || response.status === 205) {
      return response;
    }

    const contentType = response.headers.get('content-type') || '';
    if (
      !contentType.includes('application/json') &&
      !contentType.includes('application/vnd.pgrst')
    ) {
      return response;
    }

    const rawText = await response.text();
    if (!rawText) {
      return response;
    }

    const transformed = quoteUnsafePostgrestBigInts(rawText);
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    return new Response(transformed, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

export function mapRowToGoalInput(row: StoredFinancialGoalRow): GoalInput {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    targetAmountPaise: parseStoredPaiseBigInt(row.target_amount_paise, 'target_amount_paise'),
    currentSavedPaise: parseStoredPaiseBigInt(row.current_saved_paise, 'current_saved_paise'),
    monthlyContributionPaise: parseStoredPaiseBigInt(
      row.monthly_contribution_paise,
      'monthly_contribution_paise',
    ),
    targetDate: row.target_date,
    priorityTier: row.priority_tier,
    isActive: row.is_active,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
  };
}

export function mapRowToGoalDTO(
  row: StoredFinancialGoalRow,
  asOfDate: string,
  effectiveMonthlyContributionPaise?: bigint,
): GoalWithProgressDTO {
  const domainGoal = mapRowToGoalInput(row);
  const progress = computeGoalProgress(
    domainGoal,
    asOfDate,
    effectiveMonthlyContributionPaise,
  );

  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    targetAmountPaise: domainGoal.targetAmountPaise.toString(),
    currentSavedPaise: domainGoal.currentSavedPaise.toString(),
    monthlyContributionPaise: domainGoal.monthlyContributionPaise.toString(),
    targetDate: row.target_date,
    priorityTier: row.priority_tier,
    isActive: row.is_active,
    deletedAt: row.deleted_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    progressBps: progress.progressBps,
    progressPercent: progress.progressPercent,
    shortfallPaise: progress.shortfallPaise.toString(),
    status: progress.status,
    monthsToComplete: progress.monthsToComplete,
    projectedCompletionDate: progress.projectedCompletionDate,
    delayMonths: progress.delayMonths,
  };
}

export function mapRowToContributionDTO(
  row: StoredGoalContributionRow,
): GoalContributionDTO {
  return {
    id: row.id,
    goalId: row.goal_id,
    amountPaise: parseStoredPaiseBigInt(row.amount_paise, 'amount_paise').toString(),
    contributionDate: row.contribution_date,
    notes: row.notes ?? null,
    idempotencyKey: row.idempotency_key ?? null,
    createdAt: row.created_at,
  };
}

export function mapCommitmentSummaryToDTO(
  summary: GoalCommitmentSummary,
): GoalCommitmentDTO {
  return {
    cycleStart: summary.cycleStart,
    cycleEnd: summary.cycleEnd,
    totalMonthlyContributionPaise: summary.totalMonthlyContributionPaise.toString(),
    totalShortfallPaise: summary.totalShortfallPaise.toString(),
    paidThisCyclePaise: summary.paidThisCyclePaise.toString(),
    remainingUnpaidPaise: summary.remainingUnpaidPaise.toString(),
    goals: summary.goals.map((g) => ({
      id: g.id,
      name: g.name,
      priorityTier: g.priorityTier,
      monthlyContributionPaise: g.monthlyContributionPaise.toString(),
      shortfallPaise: g.shortfallPaise.toString(),
      paidThisCyclePaise: g.paidThisCyclePaise.toString(),
      remainingUnpaidPaise: g.remainingUnpaidPaise.toString(),
      targetDate: g.targetDate,
    })),
  };
}

function buildGoalsListResponse(
  goalRows: readonly StoredFinancialGoalRow[],
  contribRows: readonly StoredGoalContributionRow[],
  query: ValidatedListGoalsQuery,
): ListGoalsResponse {
  const domainGoals = goalRows.map(mapRowToGoalInput);
  const { cycleStart, cycleEnd } = getISTMonthBoundaries(query.asOfDate);

  const domainContribs: ContributionRecord[] = contribRows.map((c) => ({
    goalId: c.goal_id,
    amountPaise: parseStoredPaiseBigInt(c.amount_paise, 'amount_paise'),
    contributionDate: c.contribution_date,
  }));

  const commitments = computeGoalCommitment({
    goals: domainGoals,
    contributions: domainContribs,
    cycleStart,
    cycleEnd,
  });

  // If no explicit savings pool was passed, evaluate desired schedules cleanly
  const defaultPool = domainGoals.reduce(
    (sum, g) =>
      g.isActive && g.deletedAt === null
        ? sum + max0(g.monthlyContributionPaise)
        : sum,
    0n,
  );
  const availablePool = query.availableMonthlySavingsPaise ?? defaultPool;
  const allocations = runPriorityWaterfall(domainGoals, availablePool, query.asOfDate);

  let totalAllocatedPaise = 0n;
  let totalUnfundedPaise = 0n;
  for (const a of allocations) {
    totalAllocatedPaise += a.allocatedPaise;
    totalUnfundedPaise += max0(a.desiredPaise - a.allocatedPaise);
  }

  return {
    goals: goalRows.map((row, idx) => {
      const domainGoal = domainGoals[idx]!;
      const alloc = allocations[idx]!;
      const isEligible =
        domainGoal.isActive &&
        domainGoal.deletedAt === null &&
        max0(domainGoal.targetAmountPaise - domainGoal.currentSavedPaise) > 0n;
      const effectiveMonthly =
        query.availableMonthlySavingsPaise !== undefined && isEligible
          ? alloc.allocatedPaise
          : undefined;
      return mapRowToGoalDTO(row, query.asOfDate, effectiveMonthly);
    }),
    allocations: allocations.map((a) => ({
      goalId: a.goalId,
      allocatedPaise: a.allocatedPaise.toString(),
      desiredPaise: a.desiredPaise.toString(),
      fundingStatus: a.fundingStatus,
    })),
    commitments: mapCommitmentSummaryToDTO(commitments),
    summary: {
      totalAllocatedPaise: totalAllocatedPaise.toString(),
      totalUnfundedPaise: totalUnfundedPaise.toString(),
      availableMonthlySavingsPaise: availablePool.toString(),
      asOfDate: query.asOfDate,
    },
  };
}

interface SupabaseErrorLike {
  code?: string;
  message?: string;
}

export function mapSupabaseGoalRpcError(error: SupabaseErrorLike, context: string): Error {
  const code = error.code || '';
  const message = error.message || 'Unknown database error';

  if (code === 'P0002' || /not found|access denied/i.test(message)) {
    return new GoalNotFoundError('Financial goal not found');
  }
  if (
    code === '23505' ||
    /already exists with different attributes|Idempotency key already used/i.test(message)
  ) {
    return new GoalConflictError(message);
  }
  if (
    code === '22000' &&
    /deleted goal|inactive goal/i.test(message)
  ) {
    return new GoalConflictError(message);
  }
  if (
    code === '22000' ||
    code === '22001' ||
    code === '22003' ||
    code === '22023' ||
    code === '23514' ||
    code === '42501'
  ) {
    return new GoalValidationError(message);
  }
  return new Error(`Failed to ${context}: ${message}`);
}

const GOAL_SELECT_COLUMNS =
  'id, user_id, name, description, target_amount_paise, current_saved_paise, monthly_contribution_paise, target_date, priority_tier, is_active, deleted_at, created_at, updated_at';

const CONTRIBUTION_SELECT_COLUMNS =
  'id, goal_id, user_id, amount_paise, contribution_date, notes, idempotency_key, created_at';

/**
 * Production implementation backed by RLS-scoped Supabase user client + atomic 0043 RPCs.
 */
export class SupabaseGoalPlannerService implements IGoalPlannerService {
  private readonly inFlightContributions = new Map<
    string,
    {
      goalId: string;
      id?: string;
      amountPaise: bigint;
      contributionDate: string;
      notes: string | null;
      idempotencyKey: string | null;
      promise: Promise<RecordContributionResult>;
    }
  >();

  constructor(
    private readonly config: AppConfig,
    private readonly customClient?: SupabaseClient,
  ) {}

  private getClient(token?: string): SupabaseClient {
    if (this.customClient) {
      return this.customClient;
    }
    if (!this.config.supabaseUrl || !this.config.supabaseAnonKey) {
      throw new Error('Supabase URL and Anon Key must be configured for goal planner operations');
    }
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return createClient(this.config.supabaseUrl, this.config.supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        headers,
        fetch: createBigIntSafePostgrestFetch(),
      },
    });
  }

  async listGoals(
    userId: string,
    query: ValidatedListGoalsQuery,
    token?: string,
  ): Promise<ListGoalsResponse> {
    const client = this.getClient(token);

    let goalsQuery = client
      .from('financial_goals')
      .select(GOAL_SELECT_COLUMNS)
      .eq('user_id', userId)
      .order('priority_tier', { ascending: true })
      .order('target_date', { ascending: true })
      .order('id', { ascending: true });

    if (!query.includeDeleted) {
      goalsQuery = goalsQuery.is('deleted_at', null);
    }

    const { data: goalsData, error: goalsErr } = await goalsQuery;
    if (goalsErr) {
      throw new Error(`Failed to list goals: ${goalsErr.message}`);
    }

    const goalRows = (goalsData || []) as StoredFinancialGoalRow[];
    const { cycleStart, cycleEnd } = getISTMonthBoundaries(query.asOfDate);

    let contribRows: StoredGoalContributionRow[] = [];
    if (goalRows.length > 0) {
      const { data: contribData, error: contribErr } = await client
        .from('goal_contributions')
        .select(CONTRIBUTION_SELECT_COLUMNS)
        .eq('user_id', userId)
        .gte('contribution_date', cycleStart)
        .lte('contribution_date', cycleEnd);

      if (contribErr) {
        throw new Error(`Failed to load cycle contributions: ${contribErr.message}`);
      }
      contribRows = (contribData || []) as StoredGoalContributionRow[];
    }

    return buildGoalsListResponse(goalRows, contribRows, query);
  }

  async createGoal(
    _userId: string,
    input: ValidatedCreateGoalInput,
    token?: string,
  ): Promise<GoalWithProgressDTO> {
    const client = this.getClient(token);
    const goalId = input.id || uuidv7();
    const initialContribId =
      input.initialSavedPaise > 0n
        ? input.initialContributionId || uuidv7()
        : null;

    const { data, error } = await client.rpc('fn_create_financial_goal', {
      p_id: goalId,
      p_name: input.name,
      p_target_amount_paise: input.targetAmountPaise.toString(),
      p_monthly_contribution_paise: input.monthlyContributionPaise.toString(),
      p_target_date: input.targetDate,
      p_priority_tier: input.priorityTier,
      p_description: input.description,
      p_is_active: input.isActive,
      p_initial_saved_paise: input.initialSavedPaise.toString(),
      p_initial_contribution_id: initialContribId,
      p_initial_contribution_date: input.initialSavedPaise > 0n ? input.initialContributionDate : null,
      p_initial_notes: input.initialNotes,
      p_idempotency_key: input.idempotencyKey,
    });

    if (error || !data) {
      throw mapSupabaseGoalRpcError(
        error || { message: 'Empty RPC response' },
        'create financial goal',
      );
    }

    return mapRowToGoalDTO(data as StoredFinancialGoalRow, todayIST());
  }

  async getGoal(
    userId: string,
    goalId: string,
    token?: string,
  ): Promise<GoalDetailResponse> {
    const client = this.getClient(token);
    const { data: goalRow, error: goalErr } = await client
      .from('financial_goals')
      .select(GOAL_SELECT_COLUMNS)
      .eq('id', goalId)
      .eq('user_id', userId)
      .is('deleted_at', null)
      .maybeSingle();

    if (goalErr) {
      throw new Error(`Failed to load goal: ${goalErr.message}`);
    }
    if (!goalRow) {
      throw new GoalNotFoundError('Financial goal not found');
    }

    const { data: contribData, error: contribErr } = await client
      .from('goal_contributions')
      .select(CONTRIBUTION_SELECT_COLUMNS)
      .eq('goal_id', goalId)
      .eq('user_id', userId)
      .order('contribution_date', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });

    if (contribErr) {
      throw new Error(`Failed to load goal contributions: ${contribErr.message}`);
    }

    const contribs = (contribData || []) as StoredGoalContributionRow[];
    return {
      goal: mapRowToGoalDTO(goalRow as StoredFinancialGoalRow, todayIST()),
      contributions: contribs.map(mapRowToContributionDTO),
    };
  }

  async updateGoal(
    userId: string,
    goalId: string,
    input: ValidatedUpdateGoalInput,
    token?: string,
  ): Promise<GoalWithProgressDTO> {
    const client = this.getClient(token);

    const updatePayload: Record<string, unknown> = {};
    if (input.name !== undefined) updatePayload.name = input.name;
    if (input.description !== undefined) updatePayload.description = input.description;
    if (input.targetAmountPaise !== undefined) {
      updatePayload.target_amount_paise = input.targetAmountPaise.toString();
    }
    if (input.monthlyContributionPaise !== undefined) {
      updatePayload.monthly_contribution_paise = input.monthlyContributionPaise.toString();
    }
    if (input.targetDate !== undefined) updatePayload.target_date = input.targetDate;
    if (input.priorityTier !== undefined) updatePayload.priority_tier = input.priorityTier;
    if (input.isActive !== undefined) updatePayload.is_active = input.isActive;

    const { data, error } = await client
      .from('financial_goals')
      .update(updatePayload)
      .eq('id', goalId)
      .eq('user_id', userId)
      .is('deleted_at', null)
      .select(GOAL_SELECT_COLUMNS)
      .maybeSingle();

    if (error) {
      throw mapSupabaseGoalRpcError(error, 'update financial goal');
    }
    if (!data) {
      throw new GoalNotFoundError('Financial goal not found');
    }

    return mapRowToGoalDTO(data as StoredFinancialGoalRow, todayIST());
  }

  async softDeleteGoal(
    userId: string,
    goalId: string,
    token?: string,
  ): Promise<{ deleted: true; id: string; deletedAt: string }> {
    const client = this.getClient(token);
    const deletedAt = new Date().toISOString();

    const { data, error } = await client
      .from('financial_goals')
      .update({ deleted_at: deletedAt, is_active: false })
      .eq('id', goalId)
      .eq('user_id', userId)
      .is('deleted_at', null)
      .select('id, deleted_at')
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to soft-delete goal: ${error.message}`);
    }
    if (!data) {
      throw new GoalNotFoundError('Financial goal not found');
    }

    return {
      deleted: true,
      id: (data as { id: string }).id,
      deletedAt: (data as { deleted_at: string }).deleted_at,
    };
  }

  async recordContribution(
    userId: string,
    goalId: string,
    input: ValidatedRecordContributionInput,
    token?: string,
  ): Promise<RecordContributionResult> {
    const idKey = input.id ? `${userId}:id:${input.id}` : null;
    const idemKey = input.idempotencyKey !== null ? `${userId}:key:${input.idempotencyKey}` : null;

    while (true) {
      const existing =
        (idKey ? this.inFlightContributions.get(idKey) : undefined) ??
        (idemKey ? this.inFlightContributions.get(idemKey) : undefined);

      if (!existing) break;

      const matchedById = idKey !== null && existing.id === input.id;
      const sameAttributes =
        existing.goalId === goalId &&
        existing.amountPaise === input.amountPaise &&
        existing.contributionDate === input.contributionDate &&
        existing.notes === input.notes &&
        (!matchedById || existing.idempotencyKey === input.idempotencyKey);

      if (!sameAttributes) {
        try {
          await existing.promise;
        } catch {
          continue;
        }
        throw new GoalConflictError(
          matchedById
            ? 'A contribution with this ID already exists with different attributes'
            : 'Idempotency key already used with different contribution attributes',
        );
      }

      try {
        const leaderResult = await existing.promise;
        return {
          contribution: leaderResult.contribution,
          goal: leaderResult.goal,
          replayed: true,
        };
      } catch {
        continue;
      }
    }

    const entry: {
      goalId: string;
      id?: string;
      amountPaise: bigint;
      contributionDate: string;
      notes: string | null;
      idempotencyKey: string | null;
      promise: Promise<RecordContributionResult>;
    } = {
      goalId,
      id: input.id,
      amountPaise: input.amountPaise,
      contributionDate: input.contributionDate,
      notes: input.notes,
      idempotencyKey: input.idempotencyKey,
      promise: Promise.resolve(null as unknown as RecordContributionResult),
    };

    const runPromise = this.executeRecordContribution(userId, goalId, input, token).finally(
      () => {
        if (idKey && this.inFlightContributions.get(idKey) === entry) {
          this.inFlightContributions.delete(idKey);
        }
        if (idemKey && this.inFlightContributions.get(idemKey) === entry) {
          this.inFlightContributions.delete(idemKey);
        }
      },
    );
    entry.promise = runPromise;

    if (idKey) this.inFlightContributions.set(idKey, entry);
    if (idemKey) this.inFlightContributions.set(idemKey, entry);

    return runPromise;
  }

  private async executeRecordContribution(
    userId: string,
    goalId: string,
    input: ValidatedRecordContributionInput,
    token?: string,
  ): Promise<RecordContributionResult> {
    const client = this.getClient(token);
    const contribId = input.id || uuidv7();

    // Pre-check whether this ID or idempotencyKey already committed using safely
    // parameterized separate .eq() filters (never interpolate keys into .or()).
    let matchedBeforeRpc = false;
    if (input.id) {
      const { data: existingById, error: byIdErr } = await client
        .from('goal_contributions')
        .select('id')
        .eq('user_id', userId)
        .eq('id', input.id)
        .limit(1);
      if (byIdErr) {
        throw new Error(
          `Failed to verify contribution idempotency by ID: ${byIdErr.message}`,
        );
      }
      matchedBeforeRpc = Array.isArray(existingById) && existingById.length > 0;
    }

    if (!matchedBeforeRpc && input.idempotencyKey !== null) {
      const { data: existingByKey, error: byKeyErr } = await client
        .from('goal_contributions')
        .select('id')
        .eq('user_id', userId)
        .eq('idempotency_key', input.idempotencyKey)
        .limit(1);
      if (byKeyErr) {
        throw new Error(
          `Failed to verify contribution idempotency by key: ${byKeyErr.message}`,
        );
      }
      matchedBeforeRpc = Array.isArray(existingByKey) && existingByKey.length > 0;
    }

    const { data: contribData, error: rpcErr } = await client.rpc(
      'fn_record_goal_contribution',
      {
        p_id: contribId,
        p_goal_id: goalId,
        p_amount_paise: input.amountPaise.toString(),
        p_contribution_date: input.contributionDate,
        p_notes: input.notes,
        p_idempotency_key: input.idempotencyKey,
      },
    );

    if (rpcErr || !contribData) {
      throw mapSupabaseGoalRpcError(
        rpcErr || { message: 'Empty RPC response' },
        'record goal contribution',
      );
    }

    const contribRow = contribData as StoredGoalContributionRow;
    const replayed = matchedBeforeRpc || contribRow.id !== contribId;

    const { data: goalRow, error: goalErr } = await client
      .from('financial_goals')
      .select(GOAL_SELECT_COLUMNS)
      .eq('id', goalId)
      .eq('user_id', userId)
      .maybeSingle();

    if (goalErr) {
      throw new Error(
        `Failed to reload financial goal after contribution: ${goalErr.message}`,
      );
    }
    if (!goalRow) {
      throw new GoalNotFoundError('Financial goal not found');
    }

    return {
      contribution: mapRowToContributionDTO(contribRow),
      goal: mapRowToGoalDTO(goalRow as StoredFinancialGoalRow, todayIST()),
      replayed,
    };
  }

  async listContributions(
    userId: string,
    goalId: string,
    token?: string,
  ): Promise<{ goalId: string; contributions: GoalContributionDTO[] }> {
    const detail = await this.getGoal(userId, goalId, token);
    return {
      goalId: detail.goal.id,
      contributions: detail.contributions,
    };
  }

  async getOwnedGoalsForDomain(userId: string, token?: string): Promise<GoalInput[]> {
    const client = this.getClient(token);
    const { data, error } = await client
      .from('financial_goals')
      .select(GOAL_SELECT_COLUMNS)
      .eq('user_id', userId)
      .is('deleted_at', null)
      .order('priority_tier', { ascending: true })
      .order('target_date', { ascending: true })
      .order('id', { ascending: true });

    if (error) {
      throw new Error(`Failed to load owned goals: ${error.message}`);
    }
    return ((data || []) as StoredFinancialGoalRow[]).map(mapRowToGoalInput);
  }

  async getScheduledSavingsDomain(
    userId: string,
    token?: string,
    asOfDate?: string,
  ): Promise<GoalCommitmentSummary> {
    const refDate = asOfDate ?? todayIST();
    const { cycleStart, cycleEnd } = getISTMonthBoundaries(refDate);
    const client = this.getClient(token);

    const { data: goalsData, error: goalsErr } = await client
      .from('financial_goals')
      .select(GOAL_SELECT_COLUMNS)
      .eq('user_id', userId)
      .is('deleted_at', null);

    if (goalsErr) {
      throw new Error(`Failed to fetch goals for commitment summary: ${goalsErr.message}`);
    }

    const { data: contribData, error: contribErr } = await client
      .from('goal_contributions')
      .select(CONTRIBUTION_SELECT_COLUMNS)
      .eq('user_id', userId)
      .gte('contribution_date', cycleStart)
      .lte('contribution_date', cycleEnd);

    if (contribErr) {
      throw new Error(`Failed to fetch cycle contributions: ${contribErr.message}`);
    }

    const domainGoals = ((goalsData || []) as StoredFinancialGoalRow[]).map(mapRowToGoalInput);
    const domainContribs: ContributionRecord[] = (
      (contribData || []) as StoredGoalContributionRow[]
    ).map((c) => ({
      goalId: c.goal_id,
      amountPaise: parseStoredPaiseBigInt(c.amount_paise, 'amount_paise'),
      contributionDate: c.contribution_date,
    }));

    return computeGoalCommitment({
      goals: domainGoals,
      contributions: domainContribs,
      cycleStart,
      cycleEnd,
    });
  }

  async getScheduledSavings(
    userId: string,
    token?: string,
    asOfDate?: string,
  ): Promise<GoalCommitmentPaiseSummary> {
    const domainSummary = await this.getScheduledSavingsDomain(userId, token, asOfDate);
    return toPaiseGoalCommitmentSummary(domainSummary);
  }
}

/**
 * In-memory implementation faithfully enforcing 0043 schema constraints,
 * ownership isolation, UUID v7 checks, idempotency, overflow, and soft deletion.
 */
export class InMemoryGoalPlannerService implements IGoalPlannerService {
  public goals: StoredFinancialGoalRow[] = [];
  public contributions: StoredGoalContributionRow[] = [];

  async listGoals(
    userId: string,
    query: ValidatedListGoalsQuery,
  ): Promise<ListGoalsResponse> {
    const userGoals = this.goals
      .filter((g) => g.user_id === userId && (query.includeDeleted || g.deleted_at === null))
      .sort((a, b) => {
        if (a.priority_tier !== b.priority_tier) return a.priority_tier - b.priority_tier;
        if (a.target_date !== b.target_date) return a.target_date < b.target_date ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

    const { cycleStart, cycleEnd } = getISTMonthBoundaries(query.asOfDate);
    const cycleContribs = this.contributions.filter(
      (c) =>
        c.user_id === userId &&
        c.contribution_date >= cycleStart &&
        c.contribution_date <= cycleEnd,
    );

    return buildGoalsListResponse(userGoals, cycleContribs, query);
  }

  async createGoal(
    userId: string,
    input: ValidatedCreateGoalInput,
  ): Promise<GoalWithProgressDTO> {
    const goalId = input.id || uuidv7();
    if (!UUID_V7_REGEX.test(goalId)) {
      throw new GoalValidationError('Goal ID must be a valid UUID version 7');
    }
    if (this.goals.some((g) => g.id === goalId)) {
      throw new GoalConflictError('A goal with this ID already exists');
    }

    const now = new Date().toISOString();
    const row: StoredFinancialGoalRow = {
      id: goalId,
      user_id: userId,
      name: input.name,
      description: input.description,
      target_amount_paise: input.targetAmountPaise.toString(),
      current_saved_paise: '0',
      monthly_contribution_paise: input.monthlyContributionPaise.toString(),
      target_date: input.targetDate,
      priority_tier: input.priorityTier,
      is_active: input.isActive,
      deleted_at: null,
      created_at: now,
      updated_at: now,
    };

    // Transactional emulation: insert goal, attempt opening contribution, roll back on error
    this.goals.push(row);
    try {
      if (input.initialSavedPaise > 0n) {
        const contribId = input.initialContributionId || uuidv7();
        await this.recordContribution(userId, goalId, {
          id: contribId,
          amountPaise: input.initialSavedPaise,
          contributionDate: input.initialContributionDate,
          notes: input.initialNotes ?? 'Opening saved balance',
          idempotencyKey: input.idempotencyKey,
        });
      }
    } catch (err) {
      this.goals = this.goals.filter((g) => g.id !== goalId);
      throw err;
    }

    const stored = this.goals.find((g) => g.id === goalId)!;
    return mapRowToGoalDTO(stored, todayIST());
  }

  async getGoal(userId: string, goalId: string): Promise<GoalDetailResponse> {
    const row = this.goals.find(
      (g) => g.id === goalId && g.user_id === userId && g.deleted_at === null,
    );
    if (!row) {
      throw new GoalNotFoundError('Financial goal not found');
    }
    const contribs = this.contributions
      .filter((c) => c.goal_id === goalId && c.user_id === userId)
      .sort((a, b) => {
        if (a.contribution_date !== b.contribution_date) {
          return b.contribution_date.localeCompare(a.contribution_date);
        }
        if (a.created_at !== b.created_at) {
          return b.created_at.localeCompare(a.created_at);
        }
        return b.id.localeCompare(a.id);
      });

    return {
      goal: mapRowToGoalDTO(row, todayIST()),
      contributions: contribs.map(mapRowToContributionDTO),
    };
  }

  async updateGoal(
    userId: string,
    goalId: string,
    input: ValidatedUpdateGoalInput,
  ): Promise<GoalWithProgressDTO> {
    const row = this.goals.find(
      (g) => g.id === goalId && g.user_id === userId && g.deleted_at === null,
    );
    if (!row) {
      throw new GoalNotFoundError('Financial goal not found');
    }

    if (input.name !== undefined) row.name = input.name;
    if (input.description !== undefined) row.description = input.description;
    if (input.targetAmountPaise !== undefined) {
      row.target_amount_paise = input.targetAmountPaise.toString();
    }
    if (input.monthlyContributionPaise !== undefined) {
      row.monthly_contribution_paise = input.monthlyContributionPaise.toString();
    }
    if (input.targetDate !== undefined) row.target_date = input.targetDate;
    if (input.priorityTier !== undefined) row.priority_tier = input.priorityTier;
    if (input.isActive !== undefined) row.is_active = input.isActive;
    row.updated_at = new Date().toISOString();

    return mapRowToGoalDTO(row, todayIST());
  }

  async softDeleteGoal(
    userId: string,
    goalId: string,
  ): Promise<{ deleted: true; id: string; deletedAt: string }> {
    const row = this.goals.find(
      (g) => g.id === goalId && g.user_id === userId && g.deleted_at === null,
    );
    if (!row) {
      throw new GoalNotFoundError('Financial goal not found');
    }
    row.deleted_at = new Date().toISOString();
    row.is_active = false;
    row.updated_at = row.deleted_at;
    return { deleted: true, id: row.id, deletedAt: row.deleted_at };
  }

  async recordContribution(
    userId: string,
    goalId: string,
    input: ValidatedRecordContributionInput,
  ): Promise<RecordContributionResult> {
    const contribId = input.id || uuidv7();
    if (!UUID_V7_REGEX.test(contribId)) {
      throw new GoalValidationError('Contribution ID must be a valid UUID version 7');
    }

    const existingById = this.contributions.find(
      (c) => c.id === contribId && c.user_id === userId,
    );
    if (existingById) {
      const samePayload =
        existingById.goal_id === goalId &&
        parseStoredPaiseBigInt(existingById.amount_paise, 'amount_paise') === input.amountPaise &&
        existingById.contribution_date === input.contributionDate &&
        existingById.notes === input.notes &&
        existingById.idempotency_key === input.idempotencyKey;

      if (samePayload) {
        const goal = this.goals.find((g) => g.id === goalId && g.user_id === userId)!;
        return {
          contribution: mapRowToContributionDTO(existingById),
          goal: mapRowToGoalDTO(goal, todayIST()),
          replayed: true,
        };
      }
      throw new GoalConflictError(
        'A contribution with this ID already exists with different attributes',
      );
    }

    if (input.idempotencyKey !== null) {
      const existingByKey = this.contributions.find(
        (c) => c.user_id === userId && c.idempotency_key === input.idempotencyKey,
      );
      if (existingByKey) {
        const samePayload =
          existingByKey.goal_id === goalId &&
          parseStoredPaiseBigInt(existingByKey.amount_paise, 'amount_paise') === input.amountPaise &&
          existingByKey.contribution_date === input.contributionDate &&
          existingByKey.notes === input.notes;

        if (samePayload) {
          const goal = this.goals.find((g) => g.id === goalId && g.user_id === userId)!;
          return {
            contribution: mapRowToContributionDTO(existingByKey),
            goal: mapRowToGoalDTO(goal, todayIST()),
            replayed: true,
          };
        }
        throw new GoalConflictError(
          'Idempotency key already used with different contribution attributes',
        );
      }
    }

    // Prevent cross-user ID collision
    if (this.contributions.some((c) => c.id === contribId)) {
      throw new GoalConflictError('Contribution ID already exists');
    }

    const goal = this.goals.find((g) => g.id === goalId && g.user_id === userId);
    if (!goal) {
      throw new GoalNotFoundError('Financial goal not found');
    }
    if (goal.deleted_at !== null) {
      throw new GoalConflictError('Cannot record contribution for a deleted goal');
    }
    if (!goal.is_active) {
      throw new GoalConflictError('Cannot record contribution for an inactive goal');
    }

    const currentSaved = parseStoredPaiseBigInt(goal.current_saved_paise, 'current_saved_paise');
    if (input.amountPaise > MAX_POSTGRES_BIGINT - currentSaved) {
      throw new GoalValidationError(
        'Contribution amount causes saved balance to exceed maximum BIGINT limit',
      );
    }

    const now = new Date().toISOString();
    const contribRow: StoredGoalContributionRow = {
      id: contribId,
      goal_id: goalId,
      user_id: userId,
      amount_paise: input.amountPaise.toString(),
      contribution_date: input.contributionDate,
      notes: input.notes,
      idempotency_key: input.idempotencyKey,
      created_at: now,
    };

    this.contributions.push(contribRow);
    goal.current_saved_paise = (currentSaved + input.amountPaise).toString();
    goal.updated_at = now;

    return {
      contribution: mapRowToContributionDTO(contribRow),
      goal: mapRowToGoalDTO(goal, todayIST()),
      replayed: false,
    };
  }

  async listContributions(
    userId: string,
    goalId: string,
  ): Promise<{ goalId: string; contributions: GoalContributionDTO[] }> {
    const detail = await this.getGoal(userId, goalId);
    return {
      goalId: detail.goal.id,
      contributions: detail.contributions,
    };
  }

  async getOwnedGoalsForDomain(userId: string): Promise<GoalInput[]> {
    return this.goals
      .filter((g) => g.user_id === userId && g.deleted_at === null)
      .map(mapRowToGoalInput);
  }

  async getScheduledSavingsDomain(
    userId: string,
    _token?: string,
    asOfDate?: string,
  ): Promise<GoalCommitmentSummary> {
    const refDate = asOfDate ?? todayIST();
    const { cycleStart, cycleEnd } = getISTMonthBoundaries(refDate);

    const domainGoals = this.goals
      .filter((g) => g.user_id === userId && g.deleted_at === null)
      .map(mapRowToGoalInput);

    const domainContribs: ContributionRecord[] = this.contributions
      .filter(
        (c) =>
          c.user_id === userId &&
          c.contribution_date >= cycleStart &&
          c.contribution_date <= cycleEnd,
      )
      .map((c) => ({
        goalId: c.goal_id,
        amountPaise: parseStoredPaiseBigInt(c.amount_paise, 'amount_paise'),
        contributionDate: c.contribution_date,
      }));

    return computeGoalCommitment({
      goals: domainGoals,
      contributions: domainContribs,
      cycleStart,
      cycleEnd,
    });
  }

  async getScheduledSavings(
    userId: string,
    token?: string,
    asOfDate?: string,
  ): Promise<GoalCommitmentPaiseSummary> {
    return toPaiseGoalCommitmentSummary(
      await this.getScheduledSavingsDomain(userId, token, asOfDate),
    );
  }
}
