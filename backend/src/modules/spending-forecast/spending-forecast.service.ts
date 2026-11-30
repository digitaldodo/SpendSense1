import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AppConfig } from '../../config/index.js';
import type { InMemoryTransactionService } from '../transactions/transaction.service.js';
import { ValidationError } from '../categories/category.validation.js';
import {
  addCalendarDays,
  computeBackendSpendingForecast,
  getTodayIST,
  isValidCalendarDate,
  MAX_FORECAST_HORIZON_DAYS,
  type ForecastInputTransaction,
} from './spending-forecast.engine.js';

export interface SpendingForecastApiResponse {
  readonly status: 'ready' | 'unavailable';
  readonly reason?: 'unsupported_input';
  readonly message?: string;
  readonly asOfDate?: string;
  readonly horizonDays?: number;
  readonly necessityFilter?: 'essential' | 'all_expense';
  readonly observedDaysCount?: number;
  readonly activeSpendDaysCount?: number;
  readonly excludedTransferCount?: number;
  readonly historicalDailyMedianPaise?: string;
  readonly historicalDailyMeanPaise?: string;
  readonly dailyMadPaise?: string;
  readonly totalPredictedPaise?: string;
  readonly totalLowerPaise?: string;
  readonly totalUpperPaise?: string;
  readonly points?: ReadonlyArray<{
    readonly date: string;
    readonly dayOfWeek: number;
    readonly predictedAmountPaise: string;
    readonly lowerBoundPaise: string;
    readonly upperBoundPaise: string;
  }>;
  readonly assumptions?: readonly string[];
  readonly explanation?: {
    readonly summary: string;
    readonly evidence: readonly string[];
  };
}

export interface SpendingForecastQuery {
  readonly horizonDays: number;
  readonly asOfDate: string;
  readonly necessityFilter: 'essential' | 'all_expense';
}

export function validateSpendingForecastQuery(query: Record<string, unknown>): SpendingForecastQuery {
  const rawHorizon = query.horizon_days ?? 30;
  const horizonDays = Number(rawHorizon);
  if (!Number.isInteger(horizonDays) || horizonDays < 1 || horizonDays > MAX_FORECAST_HORIZON_DAYS) {
    throw new ValidationError(`horizon_days must be an integer between 1 and ${MAX_FORECAST_HORIZON_DAYS}`);
  }

  const rawAsOf = query.as_of;
  const asOfDate = rawAsOf === undefined || rawAsOf === '' ? getTodayIST() : String(rawAsOf).trim();
  if (!isValidCalendarDate(asOfDate)) {
    throw new ValidationError('as_of must be a valid YYYY-MM-DD calendar date');
  }

  const rawNecessity = query.necessity ?? 'essential';
  if (rawNecessity !== 'essential' && rawNecessity !== 'all_expense') {
    throw new ValidationError("necessity must be 'essential' or 'all_expense'");
  }

  return {
    horizonDays,
    asOfDate,
    necessityFilter: rawNecessity,
  };
}

export interface ISpendingForecastService {
  getForecast(
    userId: string,
    query: SpendingForecastQuery,
    token?: string,
  ): Promise<SpendingForecastApiResponse>;
}

const EXCLUDED_LINK_RELATIONSHIPS = new Set([
  'transfer_pair',
  'card_settlement',
  'reversal_of',
  'duplicate_of',
]);

function serializeForecastComputeResult(
  result: ReturnType<typeof computeBackendSpendingForecast>,
): SpendingForecastApiResponse {
  if (result.status === 'unavailable') {
    return result;
  }
  return {
    status: 'ready',
    asOfDate: result.asOfDate,
    horizonDays: result.horizonDays,
    necessityFilter: result.necessityFilter,
    observedDaysCount: result.observedDaysCount,
    activeSpendDaysCount: result.activeSpendDaysCount,
    excludedTransferCount: result.excludedTransferCount,
    historicalDailyMedianPaise: result.historicalDailyMedianPaise.toString(),
    historicalDailyMeanPaise: result.historicalDailyMeanPaise.toString(),
    dailyMadPaise: result.dailyMadPaise.toString(),
    totalPredictedPaise: result.totalPredictedPaise.toString(),
    totalLowerPaise: result.totalLowerPaise.toString(),
    totalUpperPaise: result.totalUpperPaise.toString(),
    points: result.points,
    assumptions: result.assumptions,
    explanation: result.explanation,
  };
}

export class SupabaseSpendingForecastService implements ISpendingForecastService {
  constructor(
    private readonly config: AppConfig,
    private readonly customClient?: SupabaseClient,
  ) {}

  private getScopedClient(token?: string): SupabaseClient {
    if (this.customClient) return this.customClient;
    if (!this.config.supabaseUrl || !this.config.supabaseAnonKey) {
      throw new Error('Supabase client is not configured');
    }
    return createClient(this.config.supabaseUrl, this.config.supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    });
  }

  async getForecast(
    userId: string,
    query: SpendingForecastQuery,
    token?: string,
  ): Promise<SpendingForecastApiResponse> {
    const client = this.getScopedClient(token);
    const lookbackStart = addCalendarDays(query.asOfDate, -180);

    const [txRes, linksRes] = await Promise.all([
      client
        .from('transactions')
        .select('id, transaction_date, amount_paise, type, necessity')
        .eq('user_id', userId)
        .is('deleted_at', null)
        .eq('type', 'expense')
        .gte('transaction_date', lookbackStart)
        .lte('transaction_date', query.asOfDate)
        .order('transaction_date', { ascending: true })
        .limit(5000),
      client
        .from('transaction_links')
        .select('source_transaction_id, target_transaction_id, relationship')
        .eq('user_id', userId)
        .eq('status', 'confirmed'),
    ]);

    if (txRes.error) {
      throw new Error(`Failed to query transactions for forecast: ${txRes.error.message}`);
    }

    const transferTxIds = new Set<string>();
    if (!linksRes.error && linksRes.data) {
      for (const link of linksRes.data) {
        if (EXCLUDED_LINK_RELATIONSHIPS.has(String(link.relationship))) {
          transferTxIds.add(String(link.source_transaction_id));
          transferTxIds.add(String(link.target_transaction_id));
        }
      }
    }

    const transactions: ForecastInputTransaction[] = (txRes.data ?? []).map((row) => ({
      id: String(row.id),
      transactionDate: String(row.transaction_date),
      amountPaise: BigInt(row.amount_paise ?? 0),
      type: row.type === 'income' ? 'income' : 'expense',
      necessity: (row.necessity as ForecastInputTransaction['necessity']) ?? null,
      isInternalTransfer: transferTxIds.has(String(row.id)),
    }));

    return serializeForecastComputeResult(
      computeBackendSpendingForecast({
        asOfDate: query.asOfDate,
        horizonDays: query.horizonDays,
        necessityFilter: query.necessityFilter,
        transactions,
      }),
    );
  }
}

export class InMemorySpendingForecastService implements ISpendingForecastService {
  public readonly confirmedTransferIds = new Set<string>();

  constructor(private readonly transactionService?: InMemoryTransactionService) {}

  async getForecast(
    userId: string,
    query: SpendingForecastQuery,
  ): Promise<SpendingForecastApiResponse> {
    const txs: ForecastInputTransaction[] = (this.transactionService?.transactions ?? [])
      .filter((t) => t.user_id === userId && t.deleted_at === null)
      .map((t) => ({
        id: t.id,
        transactionDate: t.transaction_date,
        amountPaise: BigInt(t.amount_paise),
        type: t.type,
        necessity: t.necessity,
        isInternalTransfer: this.confirmedTransferIds.has(t.id),
      }));

    return serializeForecastComputeResult(
      computeBackendSpendingForecast({
        asOfDate: query.asOfDate,
        horizonDays: query.horizonDays,
        necessityFilter: query.necessityFilter,
        transactions: txs,
      }),
    );
  }
}
