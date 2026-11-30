import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { v7 as uuidv7 } from 'uuid';
import type { AppConfig } from '../../config/index.js';
import { NotFoundError, ValidationError } from '../categories/category.validation.js';
import type { IBalanceService } from '../balances/balance.service.js';
import type { InMemoryTransactionService } from '../transactions/transaction.service.js';
import { addCalendarDays, getTodayIST } from '../spending-forecast/spending-forecast.engine.js';
import {
  computeBackendCashFlowBaseline,
  computeBackendSafeToSpend,
  type CashFlowBaselineDTO,
  type EmiCommitmentProvider,
  type GoalCommitmentProvider,
  type SafeToSpendApiResponse,
  type SafeToSpendLedgerTx,
} from './safe-to-spend.engine.js';
import type {
  CashFlowCommitmentDTO,
  CashFlowCommitmentKind,
  CommitmentCadence,
  CreateCommitmentInput,
  ListCommitmentsQuery,
  SafeToSpendEvaluateQuery,
  UpdateCommitmentInput,
} from './safe-to-spend.validation.js';

export type { EmiCommitmentProvider, GoalCommitmentProvider };

const EXCLUDED_LINK_RELATIONSHIPS = new Set([
  'transfer_pair',
  'card_settlement',
  'reversal_of',
  'duplicate_of',
]);

const DEFAULT_EMI_PROVIDER: EmiCommitmentProvider = {
  async getActiveObligations() {
    return { totalMonthlyEmiPaise: 0, obligations: [] };
  },
};

const DEFAULT_GOAL_PROVIDER: GoalCommitmentProvider = {
  async getScheduledSavings() {
    return { totalMonthlyContributionPaise: 0, goals: [] };
  },
};

export interface ISafeToSpendService {
  evaluate(userId: string, query: SafeToSpendEvaluateQuery, token?: string): Promise<SafeToSpendApiResponse>;
  getCashFlowBaseline(userId: string, asOfDate?: string, token?: string): Promise<CashFlowBaselineDTO>;
  listCommitments(userId: string, query: ListCommitmentsQuery, token?: string): Promise<CashFlowCommitmentDTO[]>;
  createCommitment(userId: string, input: CreateCommitmentInput, token?: string): Promise<CashFlowCommitmentDTO>;
  updateCommitment(userId: string, id: string, input: UpdateCommitmentInput, token?: string): Promise<CashFlowCommitmentDTO>;
  deleteCommitment(userId: string, id: string, token?: string): Promise<void>;
}

function mapCommitmentRow(row: Record<string, unknown>): CashFlowCommitmentDTO {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    kind: row.kind as CashFlowCommitmentKind,
    label: String(row.label),
    amount_paise: String(row.amount_paise ?? '0'),
    cadence: (row.cadence as CommitmentCadence) || 'monthly',
    due_date: row.due_date ? String(row.due_date) : null,
    due_day_of_month: row.due_day_of_month !== null && row.due_day_of_month !== undefined ? Number(row.due_day_of_month) : null,
    category_id: row.category_id ? String(row.category_id) : null,
    merchant_hint: row.merchant_hint ? String(row.merchant_hint) : null,
    is_active: Boolean(row.is_active),
    notes: row.notes ? String(row.notes) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export class SupabaseSafeToSpendService implements ISafeToSpendService {
  constructor(
    private readonly config: AppConfig,
    private readonly customClient?: SupabaseClient,
    private readonly emiProvider: EmiCommitmentProvider = DEFAULT_EMI_PROVIDER,
    private readonly goalProvider: GoalCommitmentProvider = DEFAULT_GOAL_PROVIDER,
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

  private async fetchLedgerContext(client: SupabaseClient, userId: string, asOfDate: string): Promise<{
    balancesConfigured: boolean;
    availableBalancePaise: bigint;
    transactions: SafeToSpendLedgerTx[];
  }> {
    const lookbackStart = addCalendarDays(asOfDate, -180);

    const [balRes, txRes, linksRes] = await Promise.all([
      client.rpc('fn_account_balances'),
      client
        .from('transactions')
        .select('id, type, amount_paise, transaction_date, category_id, necessity, description, categories(name)')
        .eq('user_id', userId)
        .is('deleted_at', null)
        .gte('transaction_date', lookbackStart)
        .lte('transaction_date', asOfDate)
        .order('transaction_date', { ascending: false })
        .limit(5000),
      client
        .from('transaction_links')
        .select('source_transaction_id, target_transaction_id, relationship')
        .eq('user_id', userId)
        .eq('status', 'confirmed'),
    ]);

    if (balRes.error || !balRes.data) {
      throw new Error(`Failed to load account balances: ${balRes.error?.message || 'Empty response'}`);
    }
    if (txRes.error) {
      throw new Error(`Failed to load transactions: ${txRes.error.message}`);
    }

    const bal = balRes.data as Record<string, unknown>;
    const startingCash = BigInt(String(bal.starting_cash_paise ?? '0'));
    const startingOnline = BigInt(String(bal.starting_online_paise ?? '0'));
    const balancesConfigured = Boolean(bal.balances_configured || startingCash > 0n || startingOnline > 0n);
    const availableBalancePaise = BigInt(String(bal.total_available_paise ?? '0'));

    const transferIds = new Set<string>();
    if (!linksRes.error && linksRes.data) {
      for (const link of linksRes.data) {
        if (EXCLUDED_LINK_RELATIONSHIPS.has(String(link.relationship))) {
          transferIds.add(String(link.source_transaction_id));
          transferIds.add(String(link.target_transaction_id));
        }
      }
    }

    const transactions: SafeToSpendLedgerTx[] = (txRes.data ?? []).map((row) => {
      const catRel = row.categories as { name?: string } | Array<{ name?: string }> | null | undefined;
      const categoryName = Array.isArray(catRel) ? catRel[0]?.name ?? null : catRel?.name ?? null;
      return {
        id: String(row.id),
        type: row.type === 'income' ? 'income' : 'expense',
        amountPaise: BigInt(String(row.amount_paise ?? '0')),
        transactionDate: String(row.transaction_date),
        categoryId: row.category_id ? String(row.category_id) : null,
        categoryName,
        necessity: (row.necessity as SafeToSpendLedgerTx['necessity']) ?? null,
        description: row.description ? String(row.description) : null,
        isInternalTransfer: transferIds.has(String(row.id)),
      };
    });

    return { balancesConfigured, availableBalancePaise, transactions };
  }

  async evaluate(
    userId: string,
    query: SafeToSpendEvaluateQuery,
    token?: string,
  ): Promise<SafeToSpendApiResponse> {
    const client = this.getScopedClient(token);
    const [context, commitments, emiRes, goalRes] = await Promise.all([
      this.fetchLedgerContext(client, userId, query.asOfDate),
      this.listCommitments(userId, { activeOnly: true }, token),
      this.emiProvider.getActiveObligations(userId, token),
      this.goalProvider.getScheduledSavings(userId, token),
    ]);

    return computeBackendSafeToSpend({
      asOfDate: query.asOfDate,
      balancesConfigured: context.balancesConfigured,
      availableBalancePaise: context.availableBalancePaise,
      commitments,
      transactions: context.transactions,
      activeEmis: emiRes.obligations,
      scheduledGoals: goalRes.goals,
      extraIncomePaise: query.extraIncomePaise,
      extraExpensePaise: query.extraExpensePaise,
      bufferOverridePaise: query.bufferOverridePaise,
      excludeCommitmentIds: query.excludeCommitmentIds,
    });
  }

  async getCashFlowBaseline(
    userId: string,
    asOfDate: string = getTodayIST(),
    token?: string,
  ): Promise<CashFlowBaselineDTO> {
    const client = this.getScopedClient(token);
    const [context, commitments] = await Promise.all([
      this.fetchLedgerContext(client, userId, asOfDate),
      this.listCommitments(userId, { kind: 'cash_buffer', activeOnly: true }, token),
    ]);
    const emergencyReservePaise = commitments.reduce((acc, c) => acc + BigInt(c.amount_paise), 0n);
    return computeBackendCashFlowBaseline({
      availableBalancePaise: context.availableBalancePaise,
      emergencyReservePaise,
      transactions: context.transactions,
    });
  }

  private async verifyCategoryOwnership(
    client: SupabaseClient,
    userId: string,
    categoryId: string,
  ): Promise<void> {
    const { data, error } = await client
      .from('categories')
      .select('id')
      .eq('id', categoryId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error || !data) {
      throw new ValidationError('Referenced category_id does not belong to caller');
    }
  }

  async listCommitments(
    userId: string,
    query: ListCommitmentsQuery,
    token?: string,
  ): Promise<CashFlowCommitmentDTO[]> {
    const client = this.getScopedClient(token);
    let q = client
      .from('cash_flow_commitments')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (query.kind) q = q.eq('kind', query.kind);
    if (query.activeOnly) q = q.eq('is_active', true);

    const { data, error } = await q;
    if (error) {
      throw new Error(`Failed to list cash-flow commitments: ${error.message}`);
    }
    return (data ?? []).map((row) => mapCommitmentRow(row as Record<string, unknown>));
  }

  async createCommitment(
    userId: string,
    input: CreateCommitmentInput,
    token?: string,
  ): Promise<CashFlowCommitmentDTO> {
    const client = this.getScopedClient(token);
    if (input.category_id) {
      await this.verifyCategoryOwnership(client, userId, input.category_id);
    }
    const id = input.id || uuidv7();

    const { data, error } = await client
      .from('cash_flow_commitments')
      .insert({
        id,
        user_id: userId,
        kind: input.kind,
        label: input.label,
        amount_paise: input.amount_paise.toString(),
        cadence: input.cadence,
        due_date: input.due_date,
        due_day_of_month: input.due_day_of_month,
        category_id: input.category_id,
        merchant_hint: input.merchant_hint,
        is_active: input.is_active,
        notes: input.notes,
      })
      .select('*')
      .single();

    if (error || !data) {
      if (error?.code === '23503') {
        throw new ValidationError('Referenced category_id does not exist');
      }
      throw new Error(`Failed to create commitment: ${error?.message || 'Empty response'}`);
    }
    return mapCommitmentRow(data as Record<string, unknown>);
  }

  async updateCommitment(
    userId: string,
    id: string,
    input: UpdateCommitmentInput,
    token?: string,
  ): Promise<CashFlowCommitmentDTO> {
    const client = this.getScopedClient(token);
    if (input.category_id) {
      await this.verifyCategoryOwnership(client, userId, input.category_id);
    }
    const patch: Record<string, unknown> = {};
    if (input.label !== undefined) patch.label = input.label;
    if (input.amount_paise !== undefined) patch.amount_paise = input.amount_paise.toString();
    if (input.cadence !== undefined) patch.cadence = input.cadence;
    if (input.due_date !== undefined) patch.due_date = input.due_date;
    if (input.due_day_of_month !== undefined) patch.due_day_of_month = input.due_day_of_month;
    if (input.category_id !== undefined) patch.category_id = input.category_id;
    if (input.merchant_hint !== undefined) patch.merchant_hint = input.merchant_hint;
    if (input.is_active !== undefined) patch.is_active = input.is_active;
    if (input.notes !== undefined) patch.notes = input.notes;

    const { data, error } = await client
      .from('cash_flow_commitments')
      .update(patch)
      .eq('id', id)
      .eq('user_id', userId)
      .select('*')
      .single();

    if (error) {
      if (error.code === 'PGRST116') {
        throw new NotFoundError('Cash-flow commitment not found');
      }
      if (error.code === '23503') {
        throw new ValidationError('Referenced category_id does not exist');
      }
      throw new Error(`Failed to update commitment: ${error.message}`);
    }
    if (!data) {
      throw new NotFoundError('Cash-flow commitment not found');
    }
    return mapCommitmentRow(data as Record<string, unknown>);
  }

  async deleteCommitment(userId: string, id: string, token?: string): Promise<void> {
    const client = this.getScopedClient(token);
    const { data, error } = await client
      .from('cash_flow_commitments')
      .delete()
      .eq('id', id)
      .eq('user_id', userId)
      .select('id')
      .single();

    if (error || !data) {
      throw new NotFoundError('Cash-flow commitment not found');
    }
  }
}

export class InMemorySafeToSpendService implements ISafeToSpendService {
  private readonly records = new Map<string, CashFlowCommitmentDTO>();
  public readonly confirmedTransferIds = new Set<string>();

  constructor(
    private readonly balanceService: IBalanceService,
    private readonly transactionService?: InMemoryTransactionService,
    private readonly emiProvider: EmiCommitmentProvider = DEFAULT_EMI_PROVIDER,
    private readonly goalProvider: GoalCommitmentProvider = DEFAULT_GOAL_PROVIDER,
  ) {}

  async evaluate(
    userId: string,
    query: SafeToSpendEvaluateQuery,
  ): Promise<SafeToSpendApiResponse> {
    const [balances, commitments, emiRes, goalRes] = await Promise.all([
      this.balanceService.getBalances(userId),
      this.listCommitments(userId, { activeOnly: true }),
      this.emiProvider.getActiveObligations(userId),
      this.goalProvider.getScheduledSavings(userId),
    ]);

    const txs: SafeToSpendLedgerTx[] = (this.transactionService?.transactions ?? [])
      .filter((t) => t.user_id === userId && t.deleted_at === null && t.transaction_date <= query.asOfDate)
      .map((t) => ({
        id: t.id,
        type: t.type,
        amountPaise: BigInt(t.amount_paise),
        transactionDate: t.transaction_date,
        categoryId: t.category_id ?? null,
        categoryName: null,
        necessity: t.necessity,
        description: t.description,
        isInternalTransfer: this.confirmedTransferIds.has(t.id),
      }));

    return computeBackendSafeToSpend({
      asOfDate: query.asOfDate,
      balancesConfigured: balances.balances_configured,
      availableBalancePaise: BigInt(balances.total_available_paise),
      commitments,
      transactions: txs,
      activeEmis: emiRes.obligations,
      scheduledGoals: goalRes.goals,
      extraIncomePaise: query.extraIncomePaise,
      extraExpensePaise: query.extraExpensePaise,
      bufferOverridePaise: query.bufferOverridePaise,
      excludeCommitmentIds: query.excludeCommitmentIds,
    });
  }

  async getCashFlowBaseline(userId: string, asOfDate: string = getTodayIST()): Promise<CashFlowBaselineDTO> {
    const [balances, buffers] = await Promise.all([
      this.balanceService.getBalances(userId),
      this.listCommitments(userId, { kind: 'cash_buffer', activeOnly: true }),
    ]);
    const emergencyReservePaise = buffers.reduce((acc, c) => acc + BigInt(c.amount_paise), 0n);
    const txs: SafeToSpendLedgerTx[] = (this.transactionService?.transactions ?? [])
      .filter((t) => t.user_id === userId && t.deleted_at === null && t.transaction_date <= asOfDate)
      .map((t) => ({
        id: t.id,
        type: t.type,
        amountPaise: BigInt(t.amount_paise),
        transactionDate: t.transaction_date,
        categoryId: t.category_id ?? null,
        necessity: t.necessity,
        description: t.description,
        isInternalTransfer: this.confirmedTransferIds.has(t.id),
      }));

    return computeBackendCashFlowBaseline({
      availableBalancePaise: BigInt(balances.total_available_paise),
      emergencyReservePaise,
      transactions: txs,
    });
  }

  async listCommitments(userId: string, query: ListCommitmentsQuery): Promise<CashFlowCommitmentDTO[]> {
    return Array.from(this.records.values())
      .filter((r) => {
        if (r.user_id !== userId) return false;
        if (query.kind && r.kind !== query.kind) return false;
        if (query.activeOnly && !r.is_active) return false;
        return true;
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async createCommitment(userId: string, input: CreateCommitmentInput): Promise<CashFlowCommitmentDTO> {
    const now = new Date().toISOString();
    const dto: CashFlowCommitmentDTO = {
      id: input.id || uuidv7(),
      user_id: userId,
      kind: input.kind,
      label: input.label,
      amount_paise: input.amount_paise.toString(),
      cadence: input.cadence,
      due_date: input.due_date,
      due_day_of_month: input.due_day_of_month,
      category_id: input.category_id,
      merchant_hint: input.merchant_hint,
      is_active: input.is_active,
      notes: input.notes,
      created_at: now,
      updated_at: now,
    };
    this.records.set(dto.id, dto);
    return dto;
  }

  async updateCommitment(
    userId: string,
    id: string,
    input: UpdateCommitmentInput,
  ): Promise<CashFlowCommitmentDTO> {
    const existing = this.records.get(id);
    if (!existing || existing.user_id !== userId) {
      throw new NotFoundError('Cash-flow commitment not found');
    }
    const updated: CashFlowCommitmentDTO = {
      ...existing,
      label: input.label ?? existing.label,
      amount_paise: input.amount_paise !== undefined ? input.amount_paise.toString() : existing.amount_paise,
      cadence: input.cadence ?? existing.cadence,
      due_date: input.due_date !== undefined ? input.due_date : existing.due_date,
      due_day_of_month: input.due_day_of_month !== undefined ? input.due_day_of_month : existing.due_day_of_month,
      category_id: input.category_id !== undefined ? input.category_id : existing.category_id,
      merchant_hint: input.merchant_hint !== undefined ? input.merchant_hint : existing.merchant_hint,
      is_active: input.is_active !== undefined ? input.is_active : existing.is_active,
      notes: input.notes !== undefined ? input.notes : existing.notes,
      updated_at: new Date().toISOString(),
    };
    this.records.set(updated.id, updated);
    return updated;
  }

  async deleteCommitment(userId: string, id: string): Promise<void> {
    const existing = this.records.get(id);
    if (!existing || existing.user_id !== userId) {
      throw new NotFoundError('Cash-flow commitment not found');
    }
    this.records.delete(id);
  }
}
