import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  paiseToDecimal,
  formatPaiseToINR,
  type TransactionDTO,
  type CategoryDTO,
  type TransactionListResponse,
  type CategoryListResponse,
  type TransactionType,
  type AccountBalancesDTO,
  type PaymentMethod,
} from '@arth/contracts';
import type { AppConfig } from '../../config/index.js';
import {
  ValidationError,
  ConflictError,
  NotFoundError,
  type ValidatedCreateTransactionInput,
  type ValidatedUpdateTransactionInput,
  type ValidatedTransactionListQuery,
  type ValidatedCategoryListQuery,
} from './transaction.validation.js';

export interface StoredTransactionRecord {
  id: string;
  user_id: string;
  amount_paise: number;
  type: TransactionType;
  category_id: string | null;
  category_name?: string;
  transaction_date: string;
  payment_method: PaymentMethod;
  necessity: 'essential' | 'optional' | 'luxury' | null;
  description: string | null;
  notes: string | null;
  account_id?: string | null;
  import_batch_id?: string | null;
  statement_reference?: string | null;
  ingestion_source?: 'manual' | 'bank_statement' | 'sms' | 'notification' | 'message_share' | 'message' | 'account_aggregator' | 'mock_bank_api';
  is_simulated?: boolean;
  parser_version?: string | null;
  categorization_model_version?: string | null;
  category_verified?: boolean;
  categorization_method?: 'weak_supervision' | 'anchored_fasttext' | 'user_correction' | 'manual' | 'none';
  category_suggestion_confidence?: number | null;
  category_evidence?: Array<{ source: string; detail: string }>;
  category_was_corrected?: boolean;
  recorded_at?: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface StoredCategoryRecord {
  id: string;
  user_id: string;
  name: string;
  type: TransactionType;
  icon: string | null;
  color: string | null;
  sort_order: number;
  is_default: boolean;
  archived_at: string | null;
}

export interface StoredOutboxRecord {
  id: string;
  user_id: string;
  entity_type: string;
  entity_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  status: 'pending';
  created_at: string;
}

export interface ITransactionService {
  createTransaction(
    userId: string,
    input: ValidatedCreateTransactionInput,
    token?: string
  ): Promise<{ transaction: TransactionDTO; isReplay: boolean }>;

  updateTransaction(
    userId: string,
    id: string,
    input: ValidatedUpdateTransactionInput,
    token?: string
  ): Promise<TransactionDTO>;

  deleteTransaction(
    userId: string,
    id: string,
    token?: string
  ): Promise<{ success: boolean; id: string }>;

  restoreTransaction(
    userId: string,
    id: string,
    token?: string
  ): Promise<TransactionDTO>;

  listTransactions(
    userId: string,
    query: ValidatedTransactionListQuery,
    token?: string
  ): Promise<TransactionListResponse>;

  listCategories(
    userId: string,
    query: ValidatedCategoryListQuery,
    token?: string
  ): Promise<CategoryListResponse>;
}

export type StoredTransactionRow = StoredTransactionRecord & {
  categories?: { name?: string } | Array<{ name?: string }> | null;
};

function mapToTransactionDTO(
  rec: StoredTransactionRow,
  categoryName?: string
): TransactionDTO {
  const paise = rec.amount_paise;
  const resolvedCategoryName =
    categoryName ||
    (Array.isArray(rec.categories) ? rec.categories[0]?.name : rec.categories?.name) ||
    rec.category_name ||
    undefined;

  return {
    id: rec.id,
    amount_paise: paise,
    amount_decimal: paiseToDecimal(paise),
    formatted_inr: formatPaiseToINR(paise),
    type: rec.type,
    category_id: rec.category_id,
    category_name: resolvedCategoryName,
    transaction_date: rec.transaction_date,
    payment_method: rec.payment_method,
    necessity: rec.necessity,
    description: rec.description,
    notes: rec.notes,
    ...(rec.account_id ? { account_id: rec.account_id } : {}),
    ...(rec.import_batch_id ? { import_batch_id: rec.import_batch_id } : {}),
    ...(rec.statement_reference ? { statement_reference: rec.statement_reference } : {}),
    ingestion_source: rec.ingestion_source || 'manual',
    ...(rec.is_simulated !== undefined ? { is_simulated: rec.is_simulated } : {}),
    ...(rec.parser_version ? { parser_version: rec.parser_version } : {}),
    ...(rec.categorization_model_version ? { categorization_model_version: rec.categorization_model_version } : {}),
    category_verified: rec.category_verified ?? false,
    ...(rec.categorization_method ? { categorization_method: rec.categorization_method } : {}),
    ...(rec.category_suggestion_confidence !== undefined ? { category_suggestion_confidence: rec.category_suggestion_confidence } : {}),
    ...(rec.category_evidence ? { category_evidence: rec.category_evidence } : {}),
    category_was_corrected: rec.category_was_corrected ?? false,
    recorded_at: rec.recorded_at || rec.created_at,
    created_at: rec.created_at,
    updated_at: rec.updated_at,
  };
}

const CORE_TX_COLUMNS_WITH_CATEGORY =
  'id, user_id, amount_paise, type, category_id, transaction_date, payment_method, necessity, description, notes, recorded_at, created_at, updated_at, deleted_at, categories(name)';

const EXTENDED_TX_COLUMNS_WITH_CATEGORY =
  'id, user_id, amount_paise, type, category_id, transaction_date, payment_method, necessity, description, notes, account_id, import_batch_id, statement_reference, ingestion_source, parser_version, categorization_model_version, category_verified, categorization_method, category_suggestion_confidence, category_evidence, category_was_corrected, recorded_at, created_at, updated_at, deleted_at, categories(name)';

const LEGACY_EXTENDED_TX_COLUMNS_WITH_CATEGORY =
  'id, user_id, amount_paise, type, category_id, transaction_date, payment_method, necessity, description, notes, account_id, import_batch_id, statement_reference, recorded_at, created_at, updated_at, deleted_at, categories(name)';

const CORE_TX_COLUMNS_NO_CATEGORY =
  'id, user_id, amount_paise, type, category_id, transaction_date, payment_method, necessity, description, notes, recorded_at, created_at, updated_at, deleted_at';

const EXTENDED_TX_COLUMNS_NO_CATEGORY =
  'id, user_id, amount_paise, type, category_id, transaction_date, payment_method, necessity, description, notes, account_id, import_batch_id, statement_reference, ingestion_source, parser_version, categorization_model_version, category_verified, categorization_method, category_suggestion_confidence, category_evidence, category_was_corrected, recorded_at, created_at, updated_at, deleted_at';

const LEGACY_EXTENDED_TX_COLUMNS_NO_CATEGORY =
  'id, user_id, amount_paise, type, category_id, transaction_date, payment_method, necessity, description, notes, account_id, import_batch_id, statement_reference, recorded_at, created_at, updated_at, deleted_at';

/**
 * Production implementation using user-scoped Supabase client carrying the caller's JWT.
 */
export class SupabaseTransactionService implements ITransactionService {
  constructor(private readonly config: AppConfig) {}

  private static schemaHasExtendedColumns: boolean | null = null;
  private static schemaHasProvenanceColumns: boolean | null = null;

  private isMissingColumnError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const errorObj = err as { code?: string; message?: string; details?: string };
    if (errorObj.code === '42703') return true;
    const msg = `${errorObj.message || ''} ${errorObj.details || ''}`.toLowerCase();
    return (
      msg.includes('account_id') ||
      msg.includes('import_batch_id') ||
      msg.includes('statement_reference') ||
      msg.includes('ingestion_source') || msg.includes('parser_version') ||
      msg.includes('categorization_model_version') || msg.includes('category_verified') ||
      msg.includes('categorization_method') || msg.includes('category_suggestion_confidence') ||
      msg.includes('category_evidence') || msg.includes('category_was_corrected') ||
      (msg.includes('column') && msg.includes('does not exist'))
    );
  }

  private getSelectColumns(withCategory = true): string {
    if (SupabaseTransactionService.schemaHasExtendedColumns === false) {
      return withCategory ? CORE_TX_COLUMNS_WITH_CATEGORY : CORE_TX_COLUMNS_NO_CATEGORY;
    }
    if (SupabaseTransactionService.schemaHasProvenanceColumns === false) {
      return withCategory ? LEGACY_EXTENDED_TX_COLUMNS_WITH_CATEGORY : LEGACY_EXTENDED_TX_COLUMNS_NO_CATEGORY;
    }
    return withCategory ? EXTENDED_TX_COLUMNS_WITH_CATEGORY : EXTENDED_TX_COLUMNS_NO_CATEGORY;
  }

  private isMissingProvenanceColumnError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const value = err as { message?: string; details?: string };
    const text = `${value.message || ''} ${value.details || ''}`.toLowerCase();
    return ['ingestion_source', 'parser_version', 'categorization_model_version', 'category_verified', 'categorization_method', 'category_suggestion_confidence', 'category_evidence', 'category_was_corrected'].some((column) => text.includes(column));
  }

  private rememberMissingSchemaColumn(err: unknown): void {
    if (this.isMissingProvenanceColumnError(err)) {
      SupabaseTransactionService.schemaHasProvenanceColumns = false;
    } else {
      SupabaseTransactionService.schemaHasExtendedColumns = false;
    }
  }

  private getScopedClient(token?: string): SupabaseClient {
    if (!this.config.supabaseUrl || !this.config.supabaseAnonKey) {
      throw new Error('Supabase client is not configured on the backend');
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
      global: { headers },
    });
  }

  async createTransaction(
    userId: string,
    input: ValidatedCreateTransactionInput,
    token?: string
  ): Promise<{ transaction: TransactionDTO; isReplay: boolean }> {
    const client = this.getScopedClient(token);

    // 1. Check if transaction with this ID already exists
    let existingQuery = client
      .from('transactions')
      .select(this.getSelectColumns(true))
      .eq('id', input.id)
      .maybeSingle();

    let existingRes = await existingQuery;

    if (existingRes.error && this.isMissingColumnError(existingRes.error)) {
      this.rememberMissingSchemaColumn(existingRes.error);
      existingRes = await client
        .from('transactions')
        .select(this.getSelectColumns(true))
        .eq('id', input.id)
        .maybeSingle();
    }

    const existingErr = existingRes.error;
    const existing = existingRes.data as unknown as StoredTransactionRow | null;

    if (existingErr && existingErr.code !== 'PGRST116') {
      throw new Error(`Database query error: ${existingErr.message}`);
    }

    if (existing) {
      // Rule 4: Soft-deleted transaction cannot be resurrected by replaying creation request
      if (existing.deleted_at) {
        throw new ConflictError(
          'Transaction with this ID was previously deleted and cannot be recreated'
        );
      }

      // Check normalized payload match
      const isMatch =
        Number(existing.amount_paise) === Number(input.amount_paise) &&
        existing.type === input.type &&
        (existing.category_id ?? null) === (input.category_id ?? null) &&
        existing.transaction_date === input.transaction_date &&
        existing.payment_method === input.payment_method &&
        (existing.necessity ?? null) === input.necessity &&
        (existing.description ?? null) === input.description &&
        (existing.notes ?? null) === input.notes &&
        (existing.account_id ?? null) === (input.account_id ?? null) &&
        (existing.import_batch_id ?? null) === (input.import_batch_id ?? null) &&
        (existing.statement_reference ?? null) === (input.statement_reference ?? null);

      if (isMatch) {
        const catName = Array.isArray(existing.categories)
          ? (existing.categories[0] as { name?: string })?.name
          : (existing.categories as { name?: string })?.name;
        return {
          transaction: mapToTransactionDTO(existing as unknown as StoredTransactionRecord, catName),
          isReplay: true,
        };
      }

      // Rule 3: Reuse of same ID with different payload must return 409 Conflict
      throw new ConflictError(
        'A transaction with this ID already exists with different payload attributes'
      );
    }

    // 1b. Check duplicate for statement import by statement reference
    if (input.statement_reference) {
      const refRes = await client
        .from('transactions')
        .select(this.getSelectColumns(true))
        .eq('user_id', userId)
        .eq('statement_reference', input.statement_reference)
        .eq('amount_paise', input.amount_paise.toString())
        .eq('type', input.type)
        .is('deleted_at', null)
        .maybeSingle();

      if (refRes.data) {
        const existingRef = refRes.data as unknown as StoredTransactionRow;
        const catName = Array.isArray(existingRef.categories)
          ? (existingRef.categories[0] as { name?: string })?.name
          : (existingRef.categories as { name?: string })?.name;
        return {
          transaction: mapToTransactionDTO(existingRef as unknown as StoredTransactionRecord, catName),
          isReplay: true,
        };
      }
    }

    // 1c. Ensure import_batch_id exists if specified to prevent foreign key trigger error
    if (input.import_batch_id) {
      const batchCheck = await client
        .from('statement_import_batches')
        .select('id')
        .eq('id', input.import_batch_id)
        .eq('user_id', userId)
        .maybeSingle();

      if (!batchCheck.data) {
        await client
          .from('statement_import_batches')
          .insert({
            id: input.import_batch_id,
            user_id: userId,
            source_name: 'Statement Import',
            source_format: 'pdf',
            parser_id: input.parser_version ? input.parser_version.split(':')[0] : 'generic',
            parser_version: '1',
            status: 'processing',
            detected_count: 1,
            imported_count: 0,
            skipped_count: 0,
          });
      }
    }

    // 2. Validate category belongs to user and matches transaction type (if category_id is provided)
    let categoryName: string | undefined = undefined;
    if (input.category_id) {
      const { data: category, error: catErr } = await client
        .from('categories')
        .select('id, name, type')
        .eq('id', input.category_id)
        .is('archived_at', null)
        .maybeSingle();

      if (catErr || !category) {
        throw new ValidationError(
          'Selected category does not exist or does not belong to the user'
        );
      }

      if (category.type !== input.type) {
        throw new ValidationError(
          `Category '${category.name}' is of type '${category.type}', but transaction is '${input.type}'`
        );
      }
      categoryName = category.name;
    }

    // 3. Insert transaction. Note: RLS verifies user_id = auth.uid()
    const insertPayload: Record<string, unknown> = {
      id: input.id,
      user_id: userId,
      amount_paise: Number(input.amount_paise),
      type: input.type,
      category_id: input.category_id || null,
      transaction_date: input.transaction_date,
      payment_method: input.payment_method,
      necessity: input.necessity,
      description: input.description,
      notes: input.notes,
      recorded_at: input.recorded_at,
    };
    if (input.created_at) {
      insertPayload.created_at = input.created_at;
    }

    if (SupabaseTransactionService.schemaHasExtendedColumns !== false) {
      if (input.account_id !== undefined) insertPayload.account_id = input.account_id || null;
      if (input.import_batch_id !== undefined) insertPayload.import_batch_id = input.import_batch_id || null;
      if (input.statement_reference !== undefined) insertPayload.statement_reference = input.statement_reference || null;
      if (input.ingestion_source !== undefined) insertPayload.ingestion_source = input.ingestion_source;
      if (input.parser_version !== undefined) insertPayload.parser_version = input.parser_version || null;
      if (input.categorization_model_version !== undefined) insertPayload.categorization_model_version = input.categorization_model_version || null;
      if (input.category_verified !== undefined) insertPayload.category_verified = input.category_verified;
      if (input.categorization_method !== undefined) insertPayload.categorization_method = input.categorization_method;
      if (input.category_suggestion_confidence !== undefined) insertPayload.category_suggestion_confidence = input.category_suggestion_confidence;
      if (input.category_evidence !== undefined) insertPayload.category_evidence = input.category_evidence;
      if (input.category_was_corrected !== undefined) insertPayload.category_was_corrected = input.category_was_corrected;
    }

    let insertRes = await client
      .from('transactions')
      .insert(insertPayload)
      .select(this.getSelectColumns(false))
      .single();

    if (insertRes.error && this.isMissingColumnError(insertRes.error)) {
      if (this.isMissingProvenanceColumnError(insertRes.error)) {
        SupabaseTransactionService.schemaHasProvenanceColumns = false;
        delete insertPayload.ingestion_source;
        delete insertPayload.parser_version;
        delete insertPayload.categorization_model_version;
        delete insertPayload.category_verified;
        delete insertPayload.categorization_method;
        delete insertPayload.category_suggestion_confidence;
        delete insertPayload.category_evidence;
        delete insertPayload.category_was_corrected;
      } else {
        SupabaseTransactionService.schemaHasExtendedColumns = false;
        delete insertPayload.account_id;
        delete insertPayload.import_batch_id;
        delete insertPayload.statement_reference;
      }
      insertRes = await client
        .from('transactions')
        .insert(insertPayload)
        .select(this.getSelectColumns(false))
        .single();
    }

    const inserted = insertRes.data as unknown as StoredTransactionRecord | null;
    const insertErr = insertRes.error;

    if (insertErr || !inserted) {
      if (
        insertErr?.code === '22003' ||
        insertErr?.message?.includes('Insufficient') ||
        insertErr?.message?.includes('Starting balances have not been configured')
      ) {
        throw new ValidationError(insertErr.message);
      }
      if (insertErr?.code === '23505') {
        // Concurrent replay detected: another request inserted with this ID
        let concurrentRes = await client
          .from('transactions')
          .select(this.getSelectColumns(true))
          .eq('id', input.id)
          .maybeSingle();

        if (concurrentRes.error && this.isMissingColumnError(concurrentRes.error)) {
          this.rememberMissingSchemaColumn(concurrentRes.error);
          concurrentRes = await client
            .from('transactions')
            .select(this.getSelectColumns(true))
            .eq('id', input.id)
            .maybeSingle();
        }

        const concurrentExisting = concurrentRes.data as unknown as StoredTransactionRow | null;

        if (concurrentExisting) {
          if (concurrentExisting.deleted_at) {
            throw new ConflictError(
              'Transaction with this ID was previously deleted and cannot be recreated'
            );
          }

          const isMatch =
            Number(concurrentExisting.amount_paise) === Number(input.amount_paise) &&
            concurrentExisting.type === input.type &&
            concurrentExisting.category_id === input.category_id &&
            concurrentExisting.transaction_date === input.transaction_date &&
            concurrentExisting.payment_method === input.payment_method &&
            (concurrentExisting.necessity ?? null) === input.necessity &&
            (concurrentExisting.description ?? null) === input.description &&
            (concurrentExisting.notes ?? null) === input.notes &&
            (concurrentExisting.account_id ?? null) === (input.account_id ?? null) &&
            (concurrentExisting.import_batch_id ?? null) === (input.import_batch_id ?? null) &&
            (concurrentExisting.statement_reference ?? null) === (input.statement_reference ?? null);

          if (isMatch) {
            const catName = Array.isArray(concurrentExisting.categories)
              ? (concurrentExisting.categories[0] as { name?: string })?.name
              : (concurrentExisting.categories as { name?: string })?.name;
            return {
              transaction: mapToTransactionDTO(concurrentExisting as unknown as StoredTransactionRecord, catName),
              isReplay: true,
            };
          }

          throw new ConflictError(
            'A transaction with this ID already exists with different payload attributes'
          );
        }
      }
      throw new Error(`Failed to create transaction: ${insertErr?.message || 'Unknown error'}`);
    }

    return {
      transaction: mapToTransactionDTO(inserted as unknown as StoredTransactionRecord, categoryName || 'Uncategorized'),
      isReplay: false,
    };
  }

  async listTransactions(
    userId: string,
    query: ValidatedTransactionListQuery,
    token?: string
  ): Promise<TransactionListResponse> {
    const client = this.getScopedClient(token);

    const executeListQuery = async (columns: string) => {
      let qb = client
        .from('transactions')
        .select(columns, { count: 'exact' })
        .is('deleted_at', null);

      if (query.sort_by === 'date_asc') {
        qb = qb
          .order('transaction_date', { ascending: true })
          .order('recorded_at', { ascending: true })
          .order('created_at', { ascending: true })
          .order('id', { ascending: true });
      } else if (query.sort_by === 'amount_desc') {
        qb = qb
          .order('amount_paise', { ascending: false })
          .order('transaction_date', { ascending: false })
          .order('recorded_at', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false });
      } else if (query.sort_by === 'amount_asc') {
        qb = qb
          .order('amount_paise', { ascending: true })
          .order('transaction_date', { ascending: false })
          .order('recorded_at', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false });
      } else {
        // Default: date_desc (Newest First)
        qb = qb
          .order('transaction_date', { ascending: false })
          .order('recorded_at', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false });
      }

      if (query.type) {
        qb = qb.eq('type', query.type);
      }
      if (query.category_id) {
        if (query.category_id === 'uncategorized') {
          qb = qb.is('category_id', null);
        } else {
          qb = qb.eq('category_id', query.category_id);
        }
      }
      if (query.necessity) {
        if (query.necessity === 'not_classified') {
          qb = qb.is('necessity', null);
        } else {
          qb = qb.eq('necessity', query.necessity);
        }
      }
      if (query.payment_method) {
        qb = qb.eq('payment_method', query.payment_method);
      }
      if (query.start_date) {
        qb = qb.gte('transaction_date', query.start_date);
      }
      if (query.end_date) {
        qb = qb.lte('transaction_date', query.end_date);
      }

      const from = (query.page - 1) * query.page_size;
      const to = from + query.page_size - 1;

      return await qb.range(from, to);
    };

    let { data, count, error } = await executeListQuery(this.getSelectColumns(true));

    if (error && this.isMissingColumnError(error)) {
      this.rememberMissingSchemaColumn(error);
      const retry = await executeListQuery(this.getSelectColumns(true));
      data = retry.data;
      count = retry.count;
      error = retry.error;
    }

    if (error) {
      throw new Error(`Failed to list transactions: ${error.message}`);
    }

    const rows = (data || []) as unknown as StoredTransactionRow[];
    const items = rows.map((row) => {
      const catName = Array.isArray(row.categories)
        ? (row.categories[0] as { name?: string })?.name
        : (row.categories as { name?: string })?.name;
      return mapToTransactionDTO(row, catName);
    });

    const from = (query.page - 1) * query.page_size;
    const totalCount = count ?? items.length;
    const hasMore = from + items.length < totalCount;

    return {
      items,
      page: query.page,
      page_size: query.page_size,
      total_count: totalCount,
      has_more: hasMore,
    };
  }

  async listCategories(
    userId: string,
    query: ValidatedCategoryListQuery,
    token?: string
  ): Promise<CategoryListResponse> {
    const client = this.getScopedClient(token);

    let qb = client
      .from('categories')
      .select('id, name, type, icon, color, sort_order, is_default, archived_at')
      .is('archived_at', null)
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true });

    if (query.type) {
      qb = qb.eq('type', query.type);
    }

    const { data, error } = await qb;

    if (error) {
      throw new Error(`Failed to list categories: ${error.message}`);
    }

    const categories: CategoryDTO[] = (data || []).map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      icon: c.icon,
      color: c.color,
      sort_order: c.sort_order,
      is_default: c.is_default,
      archived_at: c.archived_at ?? null,
    }));

    return { categories };
  }

    async updateTransaction(
    userId: string,
    id: string,
    input: ValidatedUpdateTransactionInput,
    token?: string
  ): Promise<TransactionDTO> {
    const client = this.getScopedClient(token);

    // 1. Fetch existing transaction belonging to caller
    let existingRes = await client
      .from('transactions')
      .select(this.getSelectColumns(true))
      .eq('id', id)
      .maybeSingle();

    if (existingRes.error && this.isMissingColumnError(existingRes.error)) {
      this.rememberMissingSchemaColumn(existingRes.error);
      existingRes = await client
        .from('transactions')
        .select(this.getSelectColumns(true))
        .eq('id', id)
        .maybeSingle();
    }

    const existing = existingRes.data as unknown as StoredTransactionRow | null;
    const fetchErr = existingRes.error;

    if (fetchErr || !existing || existing.deleted_at !== null) {
      throw new NotFoundError('Transaction not found or has been deleted');
    }

    if (input.user_id && input.user_id !== existing.user_id) {
      throw new ValidationError('Cannot change user ownership of a transaction');
    }

    const finalType = input.type ?? (existing.type as TransactionType);
    const finalCategoryId = input.category_id ?? (existing.category_id as string);

    // 2. Validate category if category or type changed
    const { data: category, error: catErr } = await client
      .from('categories')
      .select('id, name, type')
      .eq('id', finalCategoryId)
      .is('archived_at', null)
      .maybeSingle();

    if (catErr || !category) {
      throw new ValidationError('Selected category does not exist or does not belong to the user');
    }

    if (category.type !== finalType) {
      throw new ValidationError(
        `Category '${category.name}' is of type '${category.type}', but transaction is '${finalType}'`
      );
    }

    // 3. Validate necessity against final type
    let finalNecessity: 'essential' | 'optional' | 'luxury' | null;
    if (finalType === 'income') {
      finalNecessity = null;
    } else {
      finalNecessity = input.necessity !== undefined
        ? input.necessity
        : (existing.necessity as 'essential' | 'optional' | 'luxury' | null);
      if (!finalNecessity) {
        throw new ValidationError(
          "Expense transactions require a valid necessity ('essential', 'optional', or 'luxury')"
        );
      }
    }

    // 4. Build update payload
    const updateData: Record<string, unknown> = {
      type: finalType,
      category_id: finalCategoryId,
      necessity: finalNecessity,
      updated_at: new Date().toISOString(),
    };

    if (input.amount_paise !== undefined) {
      updateData.amount_paise = Number(input.amount_paise);
    }
    if (input.transaction_date !== undefined) {
      updateData.transaction_date = input.transaction_date;
    }
    if (input.payment_method !== undefined) {
      updateData.payment_method = input.payment_method;
    }
    if (input.description !== undefined) {
      updateData.description = input.description;
    }
    if (input.notes !== undefined) {
      updateData.notes = input.notes;
    }

    let updateRes = await client
      .from('transactions')
      .update(updateData)
      .eq('id', id)
      .select(this.getSelectColumns(true))
      .single();

    if (updateRes.error && this.isMissingColumnError(updateRes.error)) {
      this.rememberMissingSchemaColumn(updateRes.error);
      updateRes = await client
        .from('transactions')
        .update(updateData)
        .eq('id', id)
        .select(this.getSelectColumns(true))
        .single();
    }

    const updated = updateRes.data as unknown as StoredTransactionRow | null;
    const updateErr = updateRes.error;

    if (updateErr || !updated) {
      if (
        updateErr?.code === '22003' ||
        updateErr?.message?.includes('Insufficient') ||
        updateErr?.message?.includes('Cannot delete')
      ) {
        throw new ValidationError(updateErr.message);
      }
      throw new Error(`Failed to update transaction: ${updateErr?.message || 'Unknown error'}`);
    }

    const catName = Array.isArray(updated.categories)
      ? (updated.categories[0] as { name?: string })?.name
      : (updated.categories as { name?: string })?.name || category.name;
    return mapToTransactionDTO(updated as unknown as StoredTransactionRecord, catName);
  }

  async deleteTransaction(
    userId: string,
    id: string,
    token?: string
  ): Promise<{ success: boolean; id: string }> {
    const client = this.getScopedClient(token);

    // Verify existing active record
    const { data: existing, error: fetchErr } = await client
      .from('transactions')
      .select('id, deleted_at')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !existing || existing.deleted_at !== null) {
      throw new NotFoundError('Transaction not found or already deleted');
    }

    const now = new Date().toISOString();
    const { error: updateErr } = await client
      .from('transactions')
      .update({ deleted_at: now, updated_at: now })
      .eq('id', id);

    if (updateErr) {
      if (
        updateErr.code === '22003' ||
        updateErr.message?.includes('Cannot delete')
      ) {
        throw new ValidationError(updateErr.message);
      }
      throw new Error(`Failed to delete transaction: ${updateErr.message}`);
    }

    return { success: true, id };
  }

  async restoreTransaction(
    userId: string,
    id: string,
    token?: string
  ): Promise<TransactionDTO> {
    const client = this.getScopedClient(token);

    const { data: existing, error: fetchErr } = await client
      .from('transactions')
      .select('id, deleted_at')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !existing) {
      throw new NotFoundError('Transaction not found');
    }

    const now = new Date().toISOString();
    let restoreRes = await client
      .from('transactions')
      .update({ deleted_at: null, updated_at: now })
      .eq('id', id)
      .select(this.getSelectColumns(true))
      .single();

    if (restoreRes.error && this.isMissingColumnError(restoreRes.error)) {
      this.rememberMissingSchemaColumn(restoreRes.error);
      restoreRes = await client
        .from('transactions')
        .update({ deleted_at: null, updated_at: now })
        .eq('id', id)
        .select(this.getSelectColumns(true))
        .single();
    }

    const restored = restoreRes.data as unknown as StoredTransactionRow | null;
    const updateErr = restoreRes.error;

    if (updateErr || !restored) {
      throw new Error(`Failed to restore transaction: ${updateErr?.message || 'Unknown error'}`);
    }

    const catName = Array.isArray(restored.categories)
      ? (restored.categories[0] as { name?: string })?.name
      : (restored.categories as { name?: string })?.name;
    return mapToTransactionDTO(restored as unknown as StoredTransactionRecord, catName);
  }
}

/**
 * In-memory transaction service implementing exact database schema constraints,
 * composite uniqueness, RLS isolation, outbox trigger event generation, and idempotency.
 * Used for deterministic automated unit and integration tests.
 */
export class InMemoryTransactionService implements ITransactionService {
  public transactions: StoredTransactionRecord[] = [];
  public categories: StoredCategoryRecord[] = [];
  public outboxEvents: StoredOutboxRecord[] = [];
  public balanceService?: { getBalances: (userId: string) => Promise<AccountBalancesDTO> };
  private userLocks = new Map<string, Promise<void>>();

  public async withUserLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const prevLock = this.userLocks.get(userId) || Promise.resolve();
    let release: () => void = () => {};
    const currentLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.userLocks.set(userId, currentLock);
    try {
      await prevLock;
      return await fn();
    } finally {
      release();
      if (this.userLocks.get(userId) === currentLock) {
        this.userLocks.delete(userId);
      }
    }
  }

  constructor() {
    this.seedDefaultCategories('test-user-id');
  }

  public seedDefaultCategories(userId: string): void {
    const defaults: Array<Pick<StoredCategoryRecord, 'name' | 'type' | 'sort_order'>> = [
      { name: 'Food & Dining', type: 'expense', sort_order: 1 },
      { name: 'Transport', type: 'expense', sort_order: 2 },
      { name: 'Housing', type: 'expense', sort_order: 3 },
      { name: 'Utilities', type: 'expense', sort_order: 4 },
      { name: 'Healthcare', type: 'expense', sort_order: 5 },
      { name: 'Entertainment', type: 'expense', sort_order: 6 },
      { name: 'Shopping', type: 'expense', sort_order: 7 },
      { name: 'Education', type: 'expense', sort_order: 8 },
      { name: 'Personal Care', type: 'expense', sort_order: 9 },
      { name: 'Travel', type: 'expense', sort_order: 10 },
      { name: 'Other Expense', type: 'expense', sort_order: 11 },
      { name: 'Salary', type: 'income', sort_order: 1 },
      { name: 'Freelance', type: 'income', sort_order: 2 },
      { name: 'Investments', type: 'income', sort_order: 3 },
      { name: 'Other Income', type: 'income', sort_order: 4 },
    ];

    defaults.forEach((def, idx) => {
      // Deterministic UUID for each category unique to userId
      const userPrefix = userId.replace(/-/g, '').slice(0, 8);
      const id = `${userPrefix}-0000-0000-0000-${String(idx + 1).padStart(12, '0')}`;
      if (!this.categories.some((c) => c.user_id === userId && c.name === def.name)) {
        this.categories.push({
          id,
          user_id: userId,
          name: def.name,
          type: def.type,
          icon: null,
          color: null,
          sort_order: def.sort_order,
          is_default: true,
          archived_at: null,
        });
      }
    });
  }

  async createTransaction(
    userId: string,
    input: ValidatedCreateTransactionInput
  ): Promise<{ transaction: TransactionDTO; isReplay: boolean }> {
    return this.withUserLock(userId, async () => {
      // 1. Check existing
      const existing = this.transactions.find((t) => t.id === input.id);
      if (existing) {
        // Ensure RLS isolation: user can only see own transaction
        if (existing.user_id !== userId) {
          throw new ConflictError('A transaction with this ID already exists with different payload attributes');
        }

        if (existing.deleted_at) {
          throw new ConflictError('Transaction with this ID was previously deleted and cannot be recreated');
        }

        const isMatch =
          existing.amount_paise === Number(input.amount_paise) &&
          existing.type === input.type &&
          (existing.category_id ?? null) === (input.category_id ?? null) &&
          existing.transaction_date === input.transaction_date &&
          existing.payment_method === input.payment_method &&
          (existing.necessity ?? null) === input.necessity &&
          (existing.description ?? null) === input.description &&
          (existing.notes ?? null) === input.notes &&
          (existing.account_id ?? null) === (input.account_id ?? null) &&
          (existing.import_batch_id ?? null) === (input.import_batch_id ?? null) &&
          (existing.statement_reference ?? null) === (input.statement_reference ?? null);

        if (isMatch) {
          const cat = existing.category_id ? this.categories.find((c) => c.id === existing.category_id) : undefined;
          return {
            transaction: mapToTransactionDTO(existing, cat?.name),
            isReplay: true,
          };
        }

        throw new ConflictError('A transaction with this ID already exists with different payload attributes');
      }

      // 2. Validate category ownership and type match (when category_id is provided)
      let categoryName: string | undefined = undefined;
      if (input.category_id) {
        const category = this.categories.find(
          (c) => c.id === input.category_id && c.user_id === userId && c.archived_at === null
        );

        if (!category) {
          throw new ValidationError('Selected category does not exist or does not belong to the user');
        }

        if (category.type !== input.type) {
          throw new ValidationError(
            `Category '${category.name}' is of type '${category.type}', but transaction is '${input.type}'`
          );
        }
        categoryName = category.name;
      }

      let nowMs = Date.now();
      let currentBalances: AccountBalancesDTO | null = null;
      if (this.balanceService) {
        currentBalances = await this.balanceService.getBalances(userId);
        if (currentBalances.balances_configured_at && nowMs <= Date.parse(currentBalances.balances_configured_at)) {
          nowMs = Date.parse(currentBalances.balances_configured_at) + 1;
        }
      }
      const now = new Date(nowMs).toISOString();
      const effectiveRecordedAt = input.recorded_at || input.created_at || now;

      if (input.type === 'expense' && currentBalances && !input.account_id) {
        const isPostBaseline = !currentBalances.balances_configured_at || effectiveRecordedAt > currentBalances.balances_configured_at;
        if (isPostBaseline) {
          const avail = input.payment_method === 'cash' ? currentBalances.current_cash_paise : currentBalances.current_online_paise;
          if (Number(input.amount_paise) > avail) {
            throw new ValidationError(
              `Insufficient ${input.payment_method} balance. Available balance is ${avail} paise, but attempted expense is ${input.amount_paise} paise.`
            );
          }
        }
      }

      const newRecord: StoredTransactionRecord = {
        id: input.id,
        user_id: userId,
        amount_paise: Number(input.amount_paise),
        type: input.type,
        category_id: input.category_id ?? null,
        category_name: categoryName || 'Uncategorized',
        transaction_date: input.transaction_date,
        payment_method: input.payment_method,
        necessity: input.necessity,
        description: input.description,
        notes: input.notes,
        account_id: input.account_id || null,
        import_batch_id: input.import_batch_id || null,
        statement_reference: input.statement_reference || null,
        recorded_at: effectiveRecordedAt,
        created_at: input.created_at || now,
        updated_at: now,
        deleted_at: null,
      };

      this.transactions.push(newRecord);

      // Simulate database trigger trg_transactions_outbox
      this.outboxEvents.push({
        id: `outbox-${input.id}`,
        user_id: userId,
        entity_type: 'transaction',
        entity_id: input.id,
        event_type: 'transaction.created',
        payload: { ...newRecord },
        status: 'pending',
        created_at: now,
      });

      return {
        transaction: mapToTransactionDTO(newRecord, categoryName),
        isReplay: false,
      };
    });
  }

  async listTransactions(
    userId: string,
    query: ValidatedTransactionListQuery
  ): Promise<TransactionListResponse> {
    let filtered = this.transactions.filter(
      (t) => t.user_id === userId && t.deleted_at === null
    );

    if (query.type) {
      filtered = filtered.filter((t) => t.type === query.type);
    }
    if (query.category_id) {
      filtered = query.category_id === 'uncategorized'
        ? filtered.filter((t) => !t.category_id)
        : filtered.filter((t) => t.category_id === query.category_id);
    }
    if (query.necessity) {
      filtered = query.necessity === 'not_classified'
        ? filtered.filter((t) => !t.necessity)
        : filtered.filter((t) => t.necessity === query.necessity);
    }
    if (query.payment_method) {
      filtered = filtered.filter((t) => t.payment_method === query.payment_method);
    }
    if (query.start_date) {
      filtered = filtered.filter((t) => t.transaction_date >= query.start_date!);
    }
    if (query.end_date) {
      filtered = filtered.filter((t) => t.transaction_date <= query.end_date!);
    }

    const sortBy = query.sort_by || 'date_desc';
    filtered.sort((a, b) => {
      if (sortBy === 'amount_desc') {
        if (b.amount_paise !== a.amount_paise) {
          return b.amount_paise - a.amount_paise;
        }
      } else if (sortBy === 'amount_asc') {
        if (a.amount_paise !== b.amount_paise) {
          return a.amount_paise - b.amount_paise;
        }
      }

      if (sortBy === 'date_asc') {
        if (a.transaction_date !== b.transaction_date) {
          return a.transaction_date.localeCompare(b.transaction_date);
        }
        const recA = a.recorded_at || a.created_at || '';
        const recB = b.recorded_at || b.created_at || '';
        if (recA !== recB) {
          return recA.localeCompare(recB);
        }
        if (a.created_at !== b.created_at) {
          return a.created_at.localeCompare(b.created_at);
        }
        return a.id.localeCompare(b.id);
      }

      // Default: date_desc (Newest First)
      if (a.transaction_date !== b.transaction_date) {
        return b.transaction_date.localeCompare(a.transaction_date);
      }
      const recA = a.recorded_at || a.created_at || '';
      const recB = b.recorded_at || b.created_at || '';
      if (recA !== recB) {
        return recB.localeCompare(recA);
      }
      if (a.created_at !== b.created_at) {
        return b.created_at.localeCompare(a.created_at);
      }
      return b.id.localeCompare(a.id);
    });

    const totalCount = filtered.length;
    const startIndex = (query.page - 1) * query.page_size;
    const pageItems = filtered.slice(startIndex, startIndex + query.page_size);
    const hasMore = startIndex + pageItems.length < totalCount;

    const items = pageItems.map((rec) => {
      const cat = this.categories.find((c) => c.id === rec.category_id);
      return mapToTransactionDTO(rec, cat?.name);
    });

    return {
      items,
      page: query.page,
      page_size: query.page_size,
      total_count: totalCount,
      has_more: hasMore,
    };
  }

  async listCategories(
    userId: string,
    query: ValidatedCategoryListQuery
  ): Promise<CategoryListResponse> {
    let filtered = this.categories.filter(
      (c) => c.user_id === userId && c.archived_at === null
    );

    if (query.type) {
      filtered = filtered.filter((c) => c.type === query.type);
    }

    filtered.sort((a, b) => {
      if (a.sort_order !== b.sort_order) {
        return a.sort_order - b.sort_order;
      }
      return a.name.localeCompare(b.name);
    });

    const categories: CategoryDTO[] = filtered.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      icon: c.icon,
      color: c.color,
      sort_order: c.sort_order,
      is_default: c.is_default,
      archived_at: c.archived_at ?? null,
    }));

    return { categories };
  }

  async updateTransaction(
    userId: string,
    id: string,
    input: ValidatedUpdateTransactionInput
  ): Promise<TransactionDTO> {
    const existing = this.transactions.find((t) => t.id === id);
    if (!existing || existing.user_id !== userId || existing.deleted_at !== null) {
      throw new NotFoundError('Transaction not found or has been deleted');
    }

    if (input.user_id && input.user_id !== existing.user_id) {
      throw new ValidationError('Cannot change user ownership of a transaction');
    }

    const finalType = input.type ?? existing.type;
    const finalCategoryId = input.category_id !== undefined ? input.category_id : existing.category_id;
    let categoryName: string | undefined = undefined;

    if (finalCategoryId) {
      const category = this.categories.find(
        (c) => c.id === finalCategoryId && c.user_id === userId && c.archived_at === null
      );

      if (!category) {
        throw new ValidationError('Selected category does not exist or does not belong to the user');
      }

      if (category.type !== finalType) {
        throw new ValidationError(
          `Category '${category.name}' is of type '${category.type}', but transaction is '${finalType}'`
        );
      }
      categoryName = category.name;
    }

    let finalNecessity: 'essential' | 'optional' | 'luxury' | null;
    if (finalType === 'income') {
      finalNecessity = null;
    } else {
      finalNecessity = input.necessity !== undefined ? input.necessity : existing.necessity;
    }

    if (finalType === 'expense' && this.balanceService && existing.account_id == null) {
      const currentBalances = await this.balanceService.getBalances(userId);
      const isPostBaseline = !currentBalances.balances_configured_at || (existing.recorded_at || existing.created_at) > currentBalances.balances_configured_at;
      if (isPostBaseline) {
        const finalMethod = input.payment_method ?? existing.payment_method;
        let avail = finalMethod === 'cash' ? currentBalances.current_cash_paise : currentBalances.current_online_paise;
        if (existing.type === 'expense' && existing.payment_method === finalMethod) {
          avail += existing.amount_paise;
        }
        const newAmountPaise = input.amount_paise !== undefined ? Number(input.amount_paise) : existing.amount_paise;
        if (newAmountPaise > avail) {
          throw new ValidationError(
            `Insufficient ${finalMethod} balance. Available balance is ${avail} paise, but attempted expense is ${newAmountPaise} paise.`
          );
        }
      }
    }

    const now = new Date().toISOString();
    if (input.amount_paise !== undefined) existing.amount_paise = Number(input.amount_paise);
    existing.type = finalType;
    existing.category_id = finalCategoryId;
    existing.category_name = categoryName || 'Uncategorized';
    existing.necessity = finalNecessity;
    if (input.transaction_date !== undefined) existing.transaction_date = input.transaction_date;
    if (input.payment_method !== undefined) existing.payment_method = input.payment_method;
    if (input.description !== undefined) existing.description = input.description;
    if (input.notes !== undefined) existing.notes = input.notes;
    existing.updated_at = now;

    this.outboxEvents.push({
      id: `outbox-${id}-${Date.now()}`,
      user_id: userId,
      entity_type: 'transaction',
      entity_id: id,
      event_type: 'transaction.updated',
      payload: { ...existing },
      status: 'pending',
      created_at: now,
    });

    return mapToTransactionDTO(existing, categoryName);
  }

  async deleteTransaction(
    userId: string,
    id: string
  ): Promise<{ success: boolean; id: string }> {
    const existing = this.transactions.find((t) => t.id === id);
    if (!existing || existing.user_id !== userId || existing.deleted_at !== null) {
      throw new NotFoundError('Transaction not found or already deleted');
    }

    if (existing.type === 'income' && this.balanceService && existing.account_id == null) {
      const currentBalances = await this.balanceService.getBalances(userId);
      const isExistingPostBaseline = !currentBalances.balances_configured_at || (existing.recorded_at || existing.created_at) > currentBalances.balances_configured_at;
      if (isExistingPostBaseline) {
        const avail = existing.payment_method === 'cash' ? currentBalances.current_cash_paise : currentBalances.current_online_paise;
        if (avail - existing.amount_paise < 0) {
          throw new ValidationError(`Cannot delete income: remaining ${existing.payment_method} balance would become negative.`);
        }
      }
    }

    const now = new Date().toISOString();
    existing.deleted_at = now;
    existing.updated_at = now;

    this.outboxEvents.push({
      id: `outbox-${id}-${Date.now()}`,
      user_id: userId,
      entity_type: 'transaction',
      entity_id: id,
      event_type: 'transaction.deleted',
      payload: { ...existing },
      status: 'pending',
      created_at: now,
    });

    return { success: true, id };
  }

  async restoreTransaction(
    userId: string,
    id: string
  ): Promise<TransactionDTO> {
    const existing = this.transactions.find((t) => t.id === id);
    if (!existing || existing.user_id !== userId) {
      throw new NotFoundError('Transaction not found');
    }

    if (existing.type === 'expense' && this.balanceService && existing.account_id == null) {
      const currentBalances = await this.balanceService.getBalances(userId);
      const isExistingPostBaseline = !currentBalances.balances_configured_at || (existing.recorded_at || existing.created_at) > currentBalances.balances_configured_at;
      if (isExistingPostBaseline) {
        const avail = existing.payment_method === 'cash' ? currentBalances.current_cash_paise : currentBalances.current_online_paise;
        if (avail - existing.amount_paise < 0) {
          throw new ValidationError(`Cannot restore expense: insufficient ${existing.payment_method} balance.`);
        }
      }
    }

    const now = new Date().toISOString();
    existing.deleted_at = null;
    existing.updated_at = now;

    this.outboxEvents.push({
      id: `outbox-${id}-${Date.now()}`,
      user_id: userId,
      entity_type: 'transaction',
      entity_id: id,
      event_type: 'transaction.restored',
      payload: { ...existing },
      status: 'pending',
      created_at: now,
    });

    const cat = this.categories.find((c) => c.id === existing.category_id);
    return mapToTransactionDTO(existing, cat?.name);
  }
}
