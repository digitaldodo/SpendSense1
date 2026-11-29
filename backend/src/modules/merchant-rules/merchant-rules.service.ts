import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { v7 as uuidv7 } from 'uuid';
import type {
  MerchantRuleDTO,
  MerchantRuleListResponse,
  MerchantRuleSource,
  NecessityClass,
  TransactionType,
  UpdateMerchantRuleRequest,
  UpsertMerchantRuleRequest,
} from '@arth/contracts';
import type { AppConfig } from '../../config/index.js';
import type { InMemoryCategoryService } from '../categories/category.service.js';
import { ValidationError, NotFoundError } from '../categories/category.validation.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeMerchantRuleKey(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s@._-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

export function validateUpsertMerchantRule(body: unknown): UpsertMerchantRuleRequest {
  if (!body || typeof body !== 'object') throw new ValidationError('Invalid merchant rule payload');
  const p = body as Record<string, unknown>;
  const merchantKey = normalizeMerchantRuleKey(p.merchant_key);
  if (!merchantKey || merchantKey.length < 2) {
    throw new ValidationError('merchant_key must contain at least 2 characters');
  }
  const categoryId = typeof p.category_id === 'string' ? p.category_id.trim().toLowerCase() : '';
  if (!UUID_REGEX.test(categoryId)) {
    throw new ValidationError('category_id must be a valid UUID');
  }
  const txType = p.transaction_type;
  if (txType !== 'income' && txType !== 'expense') {
    throw new ValidationError("transaction_type must be 'income' or 'expense'");
  }
  let necessity: NecessityClass | null = null;
  if (p.necessity !== undefined && p.necessity !== null && p.necessity !== '') {
    if (txType === 'income') {
      throw new ValidationError('Income merchant rules cannot specify necessity');
    }
    if (p.necessity !== 'essential' && p.necessity !== 'optional' && p.necessity !== 'luxury') {
      throw new ValidationError('Invalid necessity value');
    }
    necessity = p.necessity;
  }
  const source: MerchantRuleSource =
    p.rule_source === 'manual' || p.rule_source === 'user_confirmed' || p.rule_source === 'auto_promoted'
      ? p.rule_source
      : 'user_confirmed';

  const displayName =
    typeof p.display_name === 'string' && p.display_name.trim().length > 0
      ? p.display_name.trim().slice(0, 160)
      : null;

  return {
    id: typeof p.id === 'string' && UUID_REGEX.test(p.id) ? p.id.toLowerCase() : undefined,
    merchant_key: merchantKey,
    display_name: displayName,
    category_id: categoryId,
    transaction_type: txType,
    necessity,
    is_enabled: p.is_enabled === undefined ? true : Boolean(p.is_enabled),
    rule_source: source,
    apply_to_past: Boolean(p.apply_to_past),
    created_from_transaction_id:
      typeof p.created_from_transaction_id === 'string' && UUID_REGEX.test(p.created_from_transaction_id)
        ? p.created_from_transaction_id.toLowerCase()
        : null,
  };
}

export function validateUpdateMerchantRule(body: unknown): UpdateMerchantRuleRequest {
  if (!body || typeof body !== 'object') throw new ValidationError('Invalid update payload');
  const p = body as Record<string, unknown>;
  const out: UpdateMerchantRuleRequest = {};
  if (p.merchant_key !== undefined) {
    const key = normalizeMerchantRuleKey(p.merchant_key);
    if (key.length < 2) throw new ValidationError('merchant_key must contain at least 2 characters');
    out.merchant_key = key;
  }
  if (p.display_name !== undefined) {
    out.display_name =
      typeof p.display_name === 'string' && p.display_name.trim().length > 0
        ? p.display_name.trim().slice(0, 160)
        : null;
  }
  if (p.category_id !== undefined) {
    if (typeof p.category_id !== 'string' || !UUID_REGEX.test(p.category_id)) {
      throw new ValidationError('category_id must be a valid UUID');
    }
    out.category_id = p.category_id.toLowerCase();
  }
  if (p.necessity !== undefined) {
    if (p.necessity === null || p.necessity === '') {
      out.necessity = null;
    } else if (p.necessity === 'essential' || p.necessity === 'optional' || p.necessity === 'luxury') {
      out.necessity = p.necessity;
    } else {
      throw new ValidationError('Invalid necessity value');
    }
  }
  if (p.is_enabled !== undefined) {
    out.is_enabled = Boolean(p.is_enabled);
  }
  return out;
}

export interface IMerchantRulesService {
  listRules(userId: string, token?: string): Promise<MerchantRuleListResponse>;
  upsertRule(userId: string, input: UpsertMerchantRuleRequest, token?: string): Promise<MerchantRuleDTO>;
  updateRule(userId: string, ruleId: string, input: UpdateMerchantRuleRequest, token?: string): Promise<MerchantRuleDTO>;
  deleteRule(userId: string, ruleId: string, token?: string): Promise<void>;
}

function mapRowToDto(row: Record<string, unknown>, categoryName?: string | null): MerchantRuleDTO {
  const catRel = row.categories as { name?: string } | null | undefined;
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    merchant_key: String(row.merchant_key),
    display_name: (row.display_name as string) ?? null,
    category_id: String(row.category_id),
    category_name: categoryName ?? catRel?.name ?? null,
    transaction_type: row.transaction_type as TransactionType,
    necessity: (row.necessity as NecessityClass) ?? null,
    is_enabled: Boolean(row.is_enabled),
    rule_source: (row.rule_source as MerchantRuleSource) || 'user_confirmed',
    apply_to_past: Boolean(row.apply_to_past),
    created_from_transaction_id: (row.created_from_transaction_id as string) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export class SupabaseMerchantRulesService implements IMerchantRulesService {
  constructor(
    private readonly config: AppConfig,
    private readonly customClient?: SupabaseClient,
  ) {}

  private getScopedClient(token?: string): SupabaseClient {
    if (this.customClient) return this.customClient;
    if (!this.config.supabaseUrl || !this.config.supabaseAnonKey) {
      throw new Error('Supabase client is not configured');
    }
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    return createClient(this.config.supabaseUrl, this.config.supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers },
    });
  }

  async listRules(userId: string, token?: string): Promise<MerchantRuleListResponse> {
    const client = this.getScopedClient(token);
    const { data, error } = await client
      .from('merchant_rules')
      .select('id, user_id, merchant_key, display_name, category_id, transaction_type, necessity, is_enabled, rule_source, apply_to_past, created_from_transaction_id, created_at, updated_at, categories(name)')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false });

    if (error) throw new Error(`Failed to list merchant rules: ${error.message}`);
    return {
      rules: (data ?? []).map((r) => mapRowToDto(r as Record<string, unknown>)),
    };
  }

  async upsertRule(userId: string, input: UpsertMerchantRuleRequest, token?: string): Promise<MerchantRuleDTO> {
    const client = this.getScopedClient(token);
    const id = input.id || uuidv7();
    const { data, error } = await client
      .from('merchant_rules')
      .upsert(
        {
          id,
          user_id: userId,
          merchant_key: input.merchant_key,
          display_name: input.display_name ?? null,
          category_id: input.category_id,
          transaction_type: input.transaction_type,
          necessity: input.necessity ?? null,
          is_enabled: input.is_enabled ?? true,
          rule_source: input.rule_source ?? 'user_confirmed',
          apply_to_past: input.apply_to_past ?? false,
          created_from_transaction_id: input.created_from_transaction_id ?? null,
        },
        { onConflict: 'user_id,merchant_key,transaction_type' },
      )
      .select('id, user_id, merchant_key, display_name, category_id, transaction_type, necessity, is_enabled, rule_source, apply_to_past, created_from_transaction_id, created_at, updated_at, categories(name)')
      .single();

    if (error || !data) {
      if (error?.code === '23503') {
        throw new ValidationError('Referenced category does not belong to user or match transaction type');
      }
      throw new Error(`Failed to save merchant rule: ${error?.message || 'Empty response'}`);
    }
    return mapRowToDto(data as Record<string, unknown>);
  }

  async updateRule(userId: string, ruleId: string, input: UpdateMerchantRuleRequest, token?: string): Promise<MerchantRuleDTO> {
    const client = this.getScopedClient(token);
    const patch: Record<string, unknown> = {};
    if (input.merchant_key !== undefined) patch.merchant_key = input.merchant_key;
    if (input.display_name !== undefined) patch.display_name = input.display_name;
    if (input.category_id !== undefined) patch.category_id = input.category_id;
    if (input.necessity !== undefined) patch.necessity = input.necessity;
    if (input.is_enabled !== undefined) patch.is_enabled = input.is_enabled;

    const { data, error } = await client
      .from('merchant_rules')
      .update(patch)
      .eq('id', ruleId)
      .eq('user_id', userId)
      .select('id, user_id, merchant_key, display_name, category_id, transaction_type, necessity, is_enabled, rule_source, apply_to_past, created_from_transaction_id, created_at, updated_at, categories(name)')
      .single();

    if (error) {
      if (error.code === '23503') {
        throw new ValidationError('Referenced category does not belong to user or match transaction type');
      }
      if (error.code === 'PGRST116') {
        throw new NotFoundError('Merchant rule not found');
      }
      throw new Error(`Failed to update merchant rule: ${error.message}`);
    }
    if (!data) {
      throw new NotFoundError('Merchant rule not found');
    }
    return mapRowToDto(data as Record<string, unknown>);
  }

  async deleteRule(userId: string, ruleId: string, token?: string): Promise<void> {
    const client = this.getScopedClient(token);
    const { data, error } = await client
      .from('merchant_rules')
      .delete()
      .eq('id', ruleId)
      .eq('user_id', userId)
      .select('id')
      .single();

    if (error || !data) {
      throw new NotFoundError('Merchant rule not found');
    }
  }
}

export class InMemoryMerchantRulesService implements IMerchantRulesService {
  private readonly records = new Map<string, MerchantRuleDTO>();

  constructor(private readonly categoryService?: InMemoryCategoryService) {}

  private async resolveCategoryName(userId: string, categoryId: string, txType: TransactionType): Promise<string | null> {
    if (!this.categoryService) return null;
    const list = await this.categoryService.listCategories(userId, { type: txType, include_archived: false });
    const match = list.categories.find((c) => c.id === categoryId && c.type === txType);
    if (!match) throw new ValidationError('Referenced category does not belong to caller or match transaction type');
    return match.name;
  }

  async listRules(userId: string): Promise<MerchantRuleListResponse> {
    const rules = Array.from(this.records.values())
      .filter((r) => r.user_id === userId)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return { rules };
  }

  async upsertRule(userId: string, input: UpsertMerchantRuleRequest): Promise<MerchantRuleDTO> {
    const categoryName = await this.resolveCategoryName(userId, input.category_id, input.transaction_type);
    const existing = Array.from(this.records.values()).find(
      (r) => r.user_id === userId && r.merchant_key === input.merchant_key && r.transaction_type === input.transaction_type,
    );
    const now = new Date().toISOString();
    const dto: MerchantRuleDTO = {
      id: existing?.id ?? input.id ?? uuidv7(),
      user_id: userId,
      merchant_key: input.merchant_key,
      display_name: input.display_name ?? existing?.display_name ?? null,
      category_id: input.category_id,
      category_name: categoryName,
      transaction_type: input.transaction_type,
      necessity: input.necessity ?? null,
      is_enabled: input.is_enabled ?? true,
      rule_source: input.rule_source ?? 'user_confirmed',
      apply_to_past: input.apply_to_past ?? false,
      created_from_transaction_id: input.created_from_transaction_id ?? null,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    this.records.set(dto.id, dto);
    return dto;
  }

  async updateRule(userId: string, ruleId: string, input: UpdateMerchantRuleRequest): Promise<MerchantRuleDTO> {
    const existing = this.records.get(ruleId);
    if (!existing || existing.user_id !== userId) {
      throw new NotFoundError('Merchant rule not found');
    }
    const nextCategoryId = input.category_id ?? existing.category_id;
    let nextCategoryName = existing.category_name ?? null;
    if (input.category_id) {
      nextCategoryName = await this.resolveCategoryName(userId, nextCategoryId, existing.transaction_type);
    }
    if (existing.transaction_type === 'income' && input.necessity !== undefined && input.necessity !== null) {
      throw new ValidationError('Income merchant rules cannot specify necessity');
    }
    const updated: MerchantRuleDTO = {
      ...existing,
      merchant_key: input.merchant_key ?? existing.merchant_key,
      display_name: input.display_name !== undefined ? input.display_name : existing.display_name,
      category_id: nextCategoryId,
      category_name: nextCategoryName,
      necessity: input.necessity !== undefined ? input.necessity : existing.necessity,
      is_enabled: input.is_enabled !== undefined ? input.is_enabled : existing.is_enabled,
      updated_at: new Date().toISOString(),
    };
    this.records.set(updated.id, updated);
    return updated;
  }

  async deleteRule(userId: string, ruleId: string): Promise<void> {
    const existing = this.records.get(ruleId);
    if (!existing || existing.user_id !== userId) {
      throw new NotFoundError('Merchant rule not found');
    }
    this.records.delete(ruleId);
  }
}
