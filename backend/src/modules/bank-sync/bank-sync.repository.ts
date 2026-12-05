import {
  type BankConnectionDTO,
  type BankConnectionStatus,
  type BankConsentStatus,
  type BankExternalAccountDTO,
  type BankReconciliationReviewDTO,
  type BankSyncConnectionHealthDTO,
  type BankSyncJobDTO,
  type BankSyncOperationalStatusDTO,
  type BankSyncProviderId,
  type BankSyncTelemetryDTO,
  type BankWebhookInboxDTO,
  type BankWebhookStatus,
  type CategoryDTO,
  type HybridHistoricalTransaction,
  type MerchantRuleDTO,
} from '@arth/contracts';
import type { Pool, PoolClient } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { type SyncClassificationOutput } from './bank-sync.categorization.js';
import type { NormalizedBankTransaction } from './bank-sync.normalizer.js';
import type {
  CanonicalProviderAccount,
  CanonicalProviderBalance,
} from './bank-sync.provider.js';
import {
  evaluateReconciliationCandidates,
  type CandidateLedgerRow,
} from './bank-sync.reconciliation.js';

export interface ClaimedSyncJob {
  jobId: string;
  userId: string;
  connectionId: string;
  jobType: BankSyncJobDTO['job_type'];
  attemptCount: number;
  maxAttempts: number;
  providerId: BankSyncProviderId;
  providerInstanceId: string;
  environment: 'sandbox' | 'production';
  isSimulated: boolean;
  externalCustomerId: string | null;
  consentId: string | null;
  consentStatus: BankConsentStatus;
  consentScopes: string[];
  consentFromDate: string | null;
  consentToDate: string | null;
  consentExpiresAt: string | null;
  credentialsEnc: string | null;
  connectionStatus: BankConnectionStatus;
  backfillDays: number;
  pollIntervalSeconds: number;
}

export interface ExternalAccountCursorState {
  externalAccountMapId: string;
  financialAccountId: string;
  externalAccountId: string;
  productType: string;
  syncEnabled: boolean;
  cursorToken: string | null;
  syncWatermark: string;
  backfillFromDate: string | null;
  backfillToDate: string | null;
  backfillCompleted: boolean;
}

export interface UserClassificationContext {
  categories: CategoryDTO[];
  merchantRules: MerchantRuleDTO[];
  historicalTransactions: HybridHistoricalTransaction[];
}

export interface CommitPageBatchInput {
  jobId: string;
  workerId: string;
  userId: string;
  connectionId: string;
  providerId: BankSyncProviderId;
  providerInstanceId: string;
  externalAccountMapId: string;
  financialAccountId: string;
  externalAccountId: string;
  financialAccountType: string;
  isSimulated: boolean;
  balance?: CanonicalProviderBalance | null;
  items: Array<{
    tx: NormalizedBankTransaction;
    classification: SyncClassificationOutput;
  }>;
  nextCursorToken: string | null;
  syncWatermark: string;
  backfillFromDate: string;
  backfillToDate: string;
  markBackfillCompleted: boolean;
}

export interface CommitPageBatchResult {
  ingestedCount: number;
  dedupedCount: number;
  pendingStagedCount: number;
  reconciliationFlaggedCount: number;
}

export interface IBankSyncRepository {
  createPendingConnection(input: {
    id: string;
    userId: string;
    providerId: BankSyncProviderId;
    providerInstanceId: string;
    environment: 'sandbox' | 'production';
    isSimulated: boolean;
    externalCustomerId: string;
    consentId: string;
    consentScopes: string[];
    consentFromDate: string;
    consentToDate: string;
    consentExpiresAt: string;
    credentialsEnc: string;
    backfillDays: number;
    pollIntervalSeconds: number;
  }): Promise<BankConnectionDTO>;

  activateConnectionAndMapAccounts(input: {
    userId: string;
    connectionId: string;
    consentStatus: BankConsentStatus;
    consentScopes: string[];
    consentFromDate: string;
    consentToDate: string;
    consentExpiresAt: string;
    credentialsEnc: string;
    providerId: BankSyncProviderId;
    providerInstanceId: string;
    isSimulated: boolean;
    accounts: CanonicalProviderAccount[];
    enqueueInitialBackfill: boolean;
  }): Promise<{
    connection: BankConnectionDTO;
    accounts: BankExternalAccountDTO[];
    initialJob: BankSyncJobDTO | null;
  }>;

  getConnectionForUser(userId: string, connectionId: string): Promise<BankConnectionDTO | null>;
  getConnectionCredentialsEncForUser(
    userId: string,
    connectionId: string,
  ): Promise<{ connection: BankConnectionDTO; credentialsEnc: string | null } | null>;
  listConnectionsForUser(userId: string): Promise<BankConnectionDTO[]>;
  listExternalAccountsForUser(
    userId: string,
    connectionId?: string,
  ): Promise<BankExternalAccountDTO[]>;
  listSyncJobsForUser(userId: string, connectionId?: string): Promise<BankSyncJobDTO[]>;
  listReviewsForUser(userId: string, status?: string): Promise<BankReconciliationReviewDTO[]>;
  resolveReviewForUser(
    userId: string,
    reviewId: string,
    decision: 'CONFIRMED_MATCH' | 'MARKED_DISTINCT' | 'DISMISSED',
  ): Promise<BankReconciliationReviewDTO | null>;
  markConnectionRevokedForUser(
    userId: string,
    connectionId: string,
    reason: string,
  ): Promise<BankConnectionDTO | null>;
  enqueueSyncJobForUser(
    userId: string,
    connectionId: string,
    jobType: BankSyncJobDTO['job_type'],
  ): Promise<BankSyncJobDTO>;

  // Worker least-privilege boundary
  enqueueDuePolls(workerId: string): Promise<number>;
  claimNextJobs(workerId: string, limit: number, leaseMs: number): Promise<ClaimedSyncJob[]>;
  updateClaimedConnectionCredentials(
    jobId: string,
    workerId: string,
    userId: string,
    connectionId: string,
    credentialsEnc: string,
  ): Promise<void>;
  markClaimedConnectionConsentInactive(params: {
    jobId: string;
    workerId: string;
    userId: string;
    connectionId: string;
    consentStatus: 'EXPIRED' | 'REVOKED' | 'ERROR';
    connectionStatus: 'REAUTH_REQUIRED' | 'DISCONNECTED' | 'ERROR';
    errorCode: string;
    errorMessage: string;
  }): Promise<void>;
  getJobAccountCursors(
    jobId: string,
    workerId: string,
    userId: string,
    connectionId: string,
  ): Promise<ExternalAccountCursorState[]>;
  loadUserClassificationContext(
    jobId: string,
    workerId: string,
    userId: string,
  ): Promise<UserClassificationContext>;
  commitAccountPageBatch(input: CommitPageBatchInput): Promise<CommitPageBatchResult>;
  completeJob(input: {
    jobId: string;
    workerId: string;
    userId: string;
    status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'CANCELLED' | 'PENDING';
    pagesFetched: number;
    transactionsIngested: number;
    transactionsDeduped: number;
    pendingStaged: number;
    reconciliationFlagged: number;
    nextSyncAtIso?: string | null;
    retryAfterMs?: number | null;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<boolean>;

  saveWebhookSubscriptionForUser(input: {
    userId: string;
    connectionId: string;
    subscriptionId: string | null;
    webhookSecretEnc: string | null;
    webhookStatus: BankWebhookStatus;
    callbackUrl: string | null;
  }): Promise<void>;

  getWebhookTargetByConsent(
    providerId: BankSyncProviderId,
    consentId: string,
  ): Promise<{ connection: BankConnectionDTO; webhookSecretEnc: string | null } | null>;

  acceptWebhookEvent(input: {
    providerId: BankSyncProviderId;
    connectionId: string;
    userId: string;
    subscriptionId: string | null;
    eventId: string;
    deliveryId: string | null;
    eventType: string;
    schemaVersion: string;
    consentId: string | null;
    externalAccountId: string | null;
    sequenceNo: string | null;
    occurredAtIso: string | null;
    metadata: Record<string, unknown>;
  }): Promise<{
    accepted: boolean;
    duplicate: boolean;
    inboxId: string;
    action: string;
    syncJobId: string | null;
  }>;

  getOperationalStatusForUser(userId: string): Promise<BankSyncOperationalStatusDTO>;
  getSanitizedTelemetry(): Promise<BankSyncTelemetryDTO>;
}

function fmtDate(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

function fmtIso(val: unknown): string | null {
  if (!val) return null;
  return new Date(String(val)).toISOString();
}

function mapConnectionRow(r: Record<string, unknown>): BankConnectionDTO {
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    provider_id: String(r.provider_id) as BankSyncProviderId,
    provider_instance_id: String(r.provider_instance_id),
    environment: String(r.environment) as 'sandbox' | 'production',
    is_simulated: Boolean(r.is_simulated),
    external_customer_id: r.external_customer_id ? String(r.external_customer_id) : null,
    consent_id: r.consent_id ? String(r.consent_id) : null,
    consent_status: String(r.consent_status) as BankConsentStatus,
    consent_scopes: Array.isArray(r.consent_scopes) ? r.consent_scopes.map(String) : [],
    consent_from_date: fmtDate(r.consent_from_date),
    consent_to_date: fmtDate(r.consent_to_date),
    consent_expires_at: fmtIso(r.consent_expires_at),
    connection_status: String(r.connection_status) as BankConnectionStatus,
    backfill_days: Number(r.backfill_days),
    poll_interval_seconds: Number(r.poll_interval_seconds),
    last_synced_at: fmtIso(r.last_synced_at),
    last_attempted_sync_at: fmtIso(r.last_attempted_sync_at),
    next_sync_at: fmtIso(r.next_sync_at),
    last_error_code: r.last_error_code ? String(r.last_error_code) : null,
    last_error_message: r.last_error_message ? String(r.last_error_message) : null,
    last_error_category: r.last_error_category ? String(r.last_error_category) : null,
    webhook_subscription_id: r.webhook_subscription_id ? String(r.webhook_subscription_id) : null,
    webhook_status: r.webhook_status ? (String(r.webhook_status) as BankWebhookStatus) : 'NONE',
    webhook_callback_url: r.webhook_callback_url ? String(r.webhook_callback_url) : null,
    last_webhook_received_at: fmtIso(r.last_webhook_received_at),
    last_webhook_event_id: r.last_webhook_event_id ? String(r.last_webhook_event_id) : null,
    dirty_sync_pending: Boolean(r.dirty_sync_pending ?? false),
    created_at: fmtIso(r.created_at)!,
    updated_at: fmtIso(r.updated_at)!,
  };
}

function mapWebhookInboxRow(r: Record<string, unknown>): BankWebhookInboxDTO {
  return {
    id: String(r.id),
    provider_id: String(r.provider_id) as BankSyncProviderId,
    connection_id: String(r.connection_id),
    event_id: String(r.event_id),
    event_type: String(r.event_type),
    schema_version: String(r.schema_version ?? '1.0'),
    consent_id: r.consent_id ? String(r.consent_id) : null,
    external_account_id: r.external_account_id ? String(r.external_account_id) : null,
    sequence_no:
      r.sequence_no === null || r.sequence_no === undefined ? null : String(r.sequence_no),
    status: String(r.status) as BankWebhookInboxDTO['status'],
    received_at: fmtIso(r.received_at)!,
    processed_at: fmtIso(r.processed_at),
    sync_job_id: r.sync_job_id ? String(r.sync_job_id) : null,
  };
}

function mapExternalAccountRow(r: Record<string, unknown>): BankExternalAccountDTO {
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    connection_id: String(r.connection_id),
    financial_account_id: String(r.financial_account_id),
    provider_id: String(r.provider_id) as BankSyncProviderId,
    provider_instance_id: String(r.provider_instance_id),
    external_account_id: String(r.external_account_id),
    account_number_masked: String(r.account_number_masked),
    ifsc_code: r.ifsc_code ? String(r.ifsc_code) : null,
    institution_name: String(r.institution_name),
    product_type: String(r.product_type),
    balance_semantics: String(r.balance_semantics),
    currency: 'INR',
    sync_enabled: Boolean(r.sync_enabled),
    is_simulated: Boolean(r.is_simulated),
    last_ledger_balance_paise:
      r.last_ledger_balance_paise === null || r.last_ledger_balance_paise === undefined
        ? null
        : String(r.last_ledger_balance_paise),
    last_available_balance_paise:
      r.last_available_balance_paise === null || r.last_available_balance_paise === undefined
        ? null
        : String(r.last_available_balance_paise),
    last_pending_hold_paise:
      r.last_pending_hold_paise === null || r.last_pending_hold_paise === undefined
        ? null
        : String(r.last_pending_hold_paise),
    balance_synced_at: fmtIso(r.balance_synced_at),
  };
}

function mapJobRow(r: Record<string, unknown>): BankSyncJobDTO {
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    connection_id: String(r.connection_id),
    job_type: String(r.job_type) as BankSyncJobDTO['job_type'],
    status: String(r.status) as BankSyncJobDTO['status'],
    attempt_count: Number(r.attempt_count),
    max_attempts: Number(r.max_attempts),
    scheduled_for: fmtIso(r.scheduled_for)!,
    started_at: fmtIso(r.started_at),
    finished_at: fmtIso(r.finished_at),
    pages_fetched: Number(r.pages_fetched),
    transactions_ingested: Number(r.transactions_ingested),
    transactions_deduped: Number(r.transactions_deduped),
    pending_staged: Number(r.pending_staged),
    reconciliation_flagged: Number(r.reconciliation_flagged),
    error_code: r.error_code ? String(r.error_code) : null,
    error_message: r.error_message ? String(r.error_message) : null,
  };
}

function mapReviewRow(r: Record<string, unknown>): BankReconciliationReviewDTO {
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    connection_id: String(r.connection_id),
    external_transaction_record_id: r.external_transaction_record_id
      ? String(r.external_transaction_record_id)
      : null,
    primary_transaction_id: r.primary_transaction_id ? String(r.primary_transaction_id) : null,
    candidate_transaction_ids: Array.isArray(r.candidate_transaction_ids)
      ? r.candidate_transaction_ids.map(String)
      : [],
    review_type: String(r.review_type) as BankReconciliationReviewDTO['review_type'],
    status: String(r.status) as BankReconciliationReviewDTO['status'],
    reason: String(r.reason),
    metadata: (r.metadata ?? {}) as Record<string, unknown>,
    resolved_at: fmtIso(r.resolved_at),
    created_at: fmtIso(r.created_at)!,
  };
}

function mapAccountTypeToSpendSense(
  productType: string,
): 'bank' | 'credit_card' | 'cash' | 'wallet' | 'investment' | 'loan' {
  switch (productType) {
    case 'CREDIT_CARD':
      return 'credit_card';
    case 'LOAN':
      return 'loan';
    case 'INVESTMENT':
      return 'investment';
    default:
      return 'bank';
  }
}

export class PgBankSyncRepository implements IBankSyncRepository {
  constructor(private readonly pool: Pool) {}

  private async withTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private async assertActiveWorkerLease(
    client: PoolClient,
    jobId: string,
    workerId: string,
    userId: string,
  ): Promise<void> {
    const check = await client.query(
      `SELECT 1 FROM public.bank_sync_jobs
       WHERE id = $1 AND user_id = $2 AND status = 'RUNNING'
         AND lease_owner = $3 AND lease_expires_at > now()
       FOR SHARE`,
      [jobId, userId, workerId],
    );
    if ((check.rowCount ?? 0) === 0) {
      throw new Error(`Worker "${workerId}" does not hold an active lease for job ${jobId}.`);
    }
  }

  async createPendingConnection(input: {
    id: string;
    userId: string;
    providerId: BankSyncProviderId;
    providerInstanceId: string;
    environment: 'sandbox' | 'production';
    isSimulated: boolean;
    externalCustomerId: string;
    consentId: string;
    consentScopes: string[];
    consentFromDate: string;
    consentToDate: string;
    consentExpiresAt: string;
    credentialsEnc: string;
    backfillDays: number;
    pollIntervalSeconds: number;
  }): Promise<BankConnectionDTO> {
    const res = await this.pool.query<Record<string, unknown>>(
      `INSERT INTO public.bank_connections (
         id, user_id, provider_id, provider_instance_id, environment, is_simulated,
         external_customer_id, consent_id, consent_status, consent_scopes,
         consent_from_date, consent_to_date, consent_expires_at, credentials_enc,
         connection_status, backfill_days, poll_interval_seconds
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, 'PENDING', $9::text[],
         $10::date, $11::date, $12::timestamptz, $13,
         'PENDING_AUTH', $14, $15
       ) RETURNING *`,
      [
        input.id,
        input.userId,
        input.providerId,
        input.providerInstanceId,
        input.environment,
        input.isSimulated,
        input.externalCustomerId,
        input.consentId,
        input.consentScopes,
        input.consentFromDate,
        input.consentToDate,
        input.consentExpiresAt,
        input.credentialsEnc,
        input.backfillDays,
        input.pollIntervalSeconds,
      ],
    );
    return mapConnectionRow(res.rows[0]);
  }

  async activateConnectionAndMapAccounts(input: {
    userId: string;
    connectionId: string;
    consentStatus: BankConsentStatus;
    consentScopes: string[];
    consentFromDate: string;
    consentToDate: string;
    consentExpiresAt: string;
    credentialsEnc: string;
    providerId: BankSyncProviderId;
    providerInstanceId: string;
    isSimulated: boolean;
    accounts: CanonicalProviderAccount[];
    enqueueInitialBackfill: boolean;
  }): Promise<{
    connection: BankConnectionDTO;
    accounts: BankExternalAccountDTO[];
    initialJob: BankSyncJobDTO | null;
  }> {
    return this.withTx(async (client) => {
      const connRes = await client.query<Record<string, unknown>>(
        `UPDATE public.bank_connections
         SET consent_status = $3,
             consent_scopes = $4::text[],
             consent_from_date = $5::date,
             consent_to_date = $6::date,
             consent_expires_at = $7::timestamptz,
             credentials_enc = $8,
             connection_status = 'ACTIVE',
             next_sync_at = now(),
             last_error_code = NULL,
             last_error_message = NULL
         WHERE id = $1 AND user_id = $2
         RETURNING *`,
        [
          input.connectionId,
          input.userId,
          input.consentStatus,
          input.consentScopes,
          input.consentFromDate,
          input.consentToDate,
          input.consentExpiresAt,
          input.credentialsEnc,
        ],
      );
      if ((connRes.rowCount ?? 0) === 0) {
        throw new Error(`Connection ${input.connectionId} not found for user.`);
      }

      const mappedAccounts: BankExternalAccountDTO[] = [];

      for (const acc of input.accounts) {
        const existingMap = await client.query<Record<string, unknown>>(
          `SELECT * FROM public.bank_external_accounts
           WHERE user_id = $1 AND provider_instance_id = $2 AND external_account_id = $3`,
          [input.userId, input.providerInstanceId, acc.externalAccountId],
        );

        let financialAccountId: string;
        let extMapRow: Record<string, unknown>;

        if ((existingMap.rowCount ?? 0) > 0) {
          extMapRow = existingMap.rows[0];
          financialAccountId = String(extMapRow.financial_account_id);
          await client.query(
            `UPDATE public.bank_external_accounts
             SET connection_id = $2, sync_enabled = TRUE
             WHERE id = $1`,
            [extMapRow.id, input.connectionId],
          );
        } else {
          financialAccountId = uuidv7();
          const accLast4 = acc.accountNumberMasked.replace(/[^0-9]/g, '').slice(-4) || null;
          const accType = mapAccountTypeToSpendSense(acc.productType);
          const displayName = `${acc.productType} ${acc.accountNumberMasked}`.slice(0, 80);

          await client.query(
            `INSERT INTO public.financial_accounts (
               id, user_id, name, institution, account_type, account_number_last4,
               currency, opening_balance_paise, opening_balance_date, is_active,
               is_simulated, sync_provider
             ) VALUES (
               $1, $2, $3, $4, $5, $6,
               'INR', 0, $7::date, TRUE,
               $8, $9
             )`,
            [
              financialAccountId,
              input.userId,
              displayName,
              acc.institutionName.slice(0, 100),
              accType,
              accLast4,
              null,
              input.isSimulated,
              input.providerId,
            ],
          );

          const extMapId = uuidv7();
          const insExt = await client.query<Record<string, unknown>>(
            `INSERT INTO public.bank_external_accounts (
               id, user_id, connection_id, financial_account_id,
               provider_id, provider_instance_id, external_account_id,
               account_number_masked, ifsc_code, institution_name,
               product_type, balance_semantics, currency, sync_enabled, is_simulated
             ) VALUES (
               $1, $2, $3, $4,
               $5, $6, $7,
               $8, $9, $10,
               $11, $12, 'INR', TRUE, $13
             ) RETURNING *`,
            [
              extMapId,
              input.userId,
              input.connectionId,
              financialAccountId,
              input.providerId,
              input.providerInstanceId,
              acc.externalAccountId,
              acc.accountNumberMasked,
              acc.ifscCode,
              acc.institutionName,
              acc.productType,
              acc.balanceSemantics,
              input.isSimulated,
            ],
          );
          extMapRow = insExt.rows[0];
        }

        await client.query(
          `INSERT INTO public.bank_sync_cursors (
             id, user_id, connection_id, external_account_map_id,
             sync_watermark, backfill_from_date, backfill_to_date, backfill_completed
           ) VALUES ($1, $2, $3, $4, '0', $5::date, $6::date, FALSE)
           ON CONFLICT (external_account_map_id) DO NOTHING`,
          [
            uuidv7(),
            input.userId,
            input.connectionId,
            String(extMapRow.id),
            input.consentFromDate,
            input.consentToDate,
          ],
        );

        mappedAccounts.push(mapExternalAccountRow(extMapRow));
      }

      let initialJob: BankSyncJobDTO | null = null;
      if (input.enqueueInitialBackfill) {
        const jobRes = await client.query<Record<string, unknown>>(
          `INSERT INTO public.bank_sync_jobs (
             id, user_id, connection_id, job_type, status, scheduled_for
           ) VALUES ($1, $2, $3, 'INITIAL_BACKFILL', 'PENDING', now())
           RETURNING *`,
          [uuidv7(), input.userId, input.connectionId],
        );
        initialJob = mapJobRow(jobRes.rows[0]);
      }

      return {
        connection: mapConnectionRow(connRes.rows[0]),
        accounts: mappedAccounts,
        initialJob,
      };
    });
  }

  async getConnectionForUser(userId: string, connectionId: string): Promise<BankConnectionDTO | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM public.bank_connections WHERE id = $1 AND user_id = $2',
      [connectionId, userId],
    );
    return (res.rowCount ?? 0) > 0 ? mapConnectionRow(res.rows[0]) : null;
  }

  async getConnectionCredentialsEncForUser(
    userId: string,
    connectionId: string,
  ): Promise<{ connection: BankConnectionDTO; credentialsEnc: string | null } | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM public.bank_connections WHERE id = $1 AND user_id = $2',
      [connectionId, userId],
    );
    if ((res.rowCount ?? 0) === 0) return null;
    const row = res.rows[0];
    return {
      connection: mapConnectionRow(row),
      credentialsEnc: row.credentials_enc ? String(row.credentials_enc) : null,
    };
  }

  async listConnectionsForUser(userId: string): Promise<BankConnectionDTO[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM public.bank_connections WHERE user_id = $1 ORDER BY created_at DESC',
      [userId],
    );
    return res.rows.map(mapConnectionRow);
  }

  async listExternalAccountsForUser(
    userId: string,
    connectionId?: string,
  ): Promise<BankExternalAccountDTO[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      connectionId
        ? 'SELECT * FROM public.bank_external_accounts WHERE user_id = $1 AND connection_id = $2 ORDER BY created_at ASC'
        : 'SELECT * FROM public.bank_external_accounts WHERE user_id = $1 ORDER BY created_at ASC',
      connectionId ? [userId, connectionId] : [userId],
    );
    return res.rows.map(mapExternalAccountRow);
  }

  async listSyncJobsForUser(userId: string, connectionId?: string): Promise<BankSyncJobDTO[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      connectionId
        ? 'SELECT * FROM public.bank_sync_jobs WHERE user_id = $1 AND connection_id = $2 ORDER BY created_at DESC LIMIT 50'
        : 'SELECT * FROM public.bank_sync_jobs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50',
      connectionId ? [userId, connectionId] : [userId],
    );
    return res.rows.map(mapJobRow);
  }

  async listReviewsForUser(userId: string, status?: string): Promise<BankReconciliationReviewDTO[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      status
        ? 'SELECT * FROM public.bank_reconciliation_reviews WHERE user_id = $1 AND status = $2 ORDER BY created_at DESC'
        : 'SELECT * FROM public.bank_reconciliation_reviews WHERE user_id = $1 ORDER BY created_at DESC',
      status ? [userId, status] : [userId],
    );
    return res.rows.map(mapReviewRow);
  }

  async resolveReviewForUser(
    userId: string,
    reviewId: string,
    decision: 'CONFIRMED_MATCH' | 'MARKED_DISTINCT' | 'DISMISSED',
  ): Promise<BankReconciliationReviewDTO | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      `UPDATE public.bank_reconciliation_reviews
       SET status = $3,
           resolved_at = now()
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      [reviewId, userId, decision],
    );
    return (res.rowCount ?? 0) > 0 ? mapReviewRow(res.rows[0]) : null;
  }

  async markConnectionRevokedForUser(
    userId: string,
    connectionId: string,
    reason: string,
  ): Promise<BankConnectionDTO | null> {
    return this.withTx(async (client) => {
      const res = await client.query<Record<string, unknown>>(
        `UPDATE public.bank_connections
         SET consent_status = 'REVOKED',
             connection_status = 'DISCONNECTED',
             credentials_enc = NULL,
             webhook_secret_enc = NULL,
             webhook_status = CASE WHEN webhook_subscription_id IS NOT NULL THEN 'REVOKED' ELSE 'NONE' END,
             dirty_sync_pending = FALSE,
             last_error_code = 'CONNECTION_REVOKED',
             last_error_category = 'CONSENT',
             last_error_message = $3
         WHERE id = $1 AND user_id = $2
         RETURNING *`,
        [connectionId, userId, reason],
      );
      if ((res.rowCount ?? 0) === 0) return null;

      await client.query(
        `UPDATE public.bank_sync_jobs
         SET status = 'CANCELLED',
             finished_at = now(),
             error_code = 'CONNECTION_REVOKED',
             error_message = 'Connection revoked by user.'
         WHERE connection_id = $1 AND user_id = $2 AND status = 'PENDING'`,
        [connectionId, userId],
      );

      return mapConnectionRow(res.rows[0]);
    });
  }

  async enqueueSyncJobForUser(
    userId: string,
    connectionId: string,
    jobType: BankSyncJobDTO['job_type'],
  ): Promise<BankSyncJobDTO> {
    return this.withTx(async (client) => {
      await client.query(
        'SELECT id FROM public.bank_connections WHERE id = $1 AND user_id = $2 FOR UPDATE',
        [connectionId, userId],
      );

      const pendingRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.bank_sync_jobs
         WHERE connection_id = $1 AND user_id = $2 AND status = 'PENDING'
         LIMIT 1
         FOR UPDATE`,
        [connectionId, userId],
      );
      if ((pendingRes.rowCount ?? 0) > 0) {
        const updated = await client.query<Record<string, unknown>>(
          `UPDATE public.bank_sync_jobs
           SET scheduled_for = least(scheduled_for, now()),
               job_type = $2
           WHERE id = $1
           RETURNING *`,
          [String(pendingRes.rows[0].id), jobType],
        );
        return mapJobRow(updated.rows[0]);
      }

      const runningRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.bank_sync_jobs
         WHERE connection_id = $1 AND user_id = $2 AND status = 'RUNNING'
         LIMIT 1
         FOR UPDATE`,
        [connectionId, userId],
      );
      if ((runningRes.rowCount ?? 0) > 0) {
        await client.query(
          `UPDATE public.bank_connections
           SET dirty_sync_pending = TRUE
           WHERE id = $1 AND user_id = $2`,
          [connectionId, userId],
        );
        return mapJobRow(runningRes.rows[0]);
      }

      const res = await client.query<Record<string, unknown>>(
        `INSERT INTO public.bank_sync_jobs (
           id, user_id, connection_id, job_type, status, scheduled_for
         ) VALUES ($1, $2, $3, $4, 'PENDING', now())
         RETURNING *`,
        [uuidv7(), userId, connectionId, jobType],
      );
      return mapJobRow(res.rows[0]);
    });
  }

  async enqueueDuePolls(workerId: string): Promise<number> {
    const res = await this.pool.query<{ cnt: number }>(
      'SELECT public.fn_banksync_enqueue_due_polls($1) AS cnt',
      [workerId],
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async claimNextJobs(workerId: string, limit: number, leaseMs: number): Promise<ClaimedSyncJob[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM public.fn_banksync_claim_next_jobs($1, $2, $3)',
      [workerId, limit, leaseMs],
    );
    return res.rows.map((r) => ({
      jobId: String(r.job_id),
      userId: String(r.user_id),
      connectionId: String(r.connection_id),
      jobType: String(r.job_type) as BankSyncJobDTO['job_type'],
      attemptCount: Number(r.attempt_count),
      maxAttempts: Number(r.max_attempts),
      providerId: String(r.provider_id) as BankSyncProviderId,
      providerInstanceId: String(r.provider_instance_id),
      environment: String(r.environment) as 'sandbox' | 'production',
      isSimulated: Boolean(r.is_simulated),
      externalCustomerId: r.external_customer_id ? String(r.external_customer_id) : null,
      consentId: r.consent_id ? String(r.consent_id) : null,
      consentStatus: String(r.consent_status) as BankConsentStatus,
      consentScopes: Array.isArray(r.consent_scopes) ? r.consent_scopes.map(String) : [],
      consentFromDate: fmtDate(r.consent_from_date),
      consentToDate: fmtDate(r.consent_to_date),
      consentExpiresAt: fmtIso(r.consent_expires_at),
      credentialsEnc: r.credentials_enc ? String(r.credentials_enc) : null,
      connectionStatus: String(r.connection_status) as BankConnectionStatus,
      backfillDays: Number(r.backfill_days),
      pollIntervalSeconds: Number(r.poll_interval_seconds),
    }));
  }

  async updateClaimedConnectionCredentials(
    jobId: string,
    workerId: string,
    userId: string,
    connectionId: string,
    credentialsEnc: string,
  ): Promise<void> {
    await this.withTx(async (client) => {
      await this.assertActiveWorkerLease(client, jobId, workerId, userId);
      await client.query(
        `UPDATE public.bank_connections
         SET credentials_enc = $3
         WHERE id = $1 AND user_id = $2`,
        [connectionId, userId, credentialsEnc],
      );
    });
  }

  async markClaimedConnectionConsentInactive(params: {
    jobId: string;
    workerId: string;
    userId: string;
    connectionId: string;
    consentStatus: 'EXPIRED' | 'REVOKED' | 'ERROR';
    connectionStatus: 'REAUTH_REQUIRED' | 'DISCONNECTED' | 'ERROR';
    errorCode: string;
    errorMessage: string;
  }): Promise<void> {
    await this.withTx(async (client) => {
      await this.assertActiveWorkerLease(client, params.jobId, params.workerId, params.userId);
      await client.query(
        `UPDATE public.bank_connections
         SET consent_status = $3,
             connection_status = $4,
             last_error_code = $5,
             last_error_message = $6
         WHERE id = $1 AND user_id = $2`,
        [
          params.connectionId,
          params.userId,
          params.consentStatus,
          params.connectionStatus,
          params.errorCode,
          params.errorMessage,
        ],
      );
      await client.query(
        `INSERT INTO public.bank_sync_audit_log (
           user_id, connection_id, job_id, worker_id, action, details
         ) VALUES ($1, $2, $3, $4, 'CONSENT_INACTIVE', $5::jsonb)`,
        [
          params.userId,
          params.connectionId,
          params.jobId,
          params.workerId,
          JSON.stringify({
            consent_status: params.consentStatus,
            connection_status: params.connectionStatus,
            error_code: params.errorCode,
          }),
        ],
      );
    });
  }

  async getJobAccountCursors(
    jobId: string,
    workerId: string,
    userId: string,
    connectionId: string,
  ): Promise<ExternalAccountCursorState[]> {
    return this.withTx(async (client) => {
      await this.assertActiveWorkerLease(client, jobId, workerId, userId);
      const res = await client.query<Record<string, unknown>>(
        `SELECT a.id AS external_account_map_id,
                a.financial_account_id,
                a.external_account_id,
                a.product_type,
                a.sync_enabled,
                cur.cursor_token,
                cur.sync_watermark,
                cur.backfill_from_date,
                cur.backfill_to_date,
                cur.backfill_completed
         FROM public.bank_external_accounts a
         LEFT JOIN public.bank_sync_cursors cur ON cur.external_account_map_id = a.id AND cur.user_id = a.user_id
         WHERE a.connection_id = $1 AND a.user_id = $2 AND a.sync_enabled = TRUE
         ORDER BY a.created_at ASC`,
        [connectionId, userId],
      );
      return res.rows.map((r) => ({
        externalAccountMapId: String(r.external_account_map_id),
        financialAccountId: String(r.financial_account_id),
        externalAccountId: String(r.external_account_id),
        productType: String(r.product_type),
        syncEnabled: Boolean(r.sync_enabled),
        cursorToken: r.cursor_token ? String(r.cursor_token) : null,
        syncWatermark: r.sync_watermark ? String(r.sync_watermark) : '0',
        backfillFromDate: fmtDate(r.backfill_from_date),
        backfillToDate: fmtDate(r.backfill_to_date),
        backfillCompleted: Boolean(r.backfill_completed),
      }));
    });
  }

  async loadUserClassificationContext(
    jobId: string,
    workerId: string,
    userId: string,
  ): Promise<UserClassificationContext> {
    return this.withTx(async (client) => {
      await this.assertActiveWorkerLease(client, jobId, workerId, userId);

      const catRes = await client.query<Record<string, unknown>>(
        `SELECT id, user_id, name, type, icon, color, sort_order, is_default, archived_at
         FROM public.categories
         WHERE user_id = $1 AND archived_at IS NULL
         ORDER BY sort_order ASC, name ASC`,
        [userId],
      );

      const ruleRes = await client.query<Record<string, unknown>>(
        `SELECT r.*, c.name AS category_name
         FROM public.merchant_rules r
         JOIN public.categories c ON c.id = r.category_id AND c.user_id = r.user_id
         WHERE r.user_id = $1 AND r.is_enabled = TRUE`,
        [userId],
      );

      const histRes = await client.query<Record<string, unknown>>(
        `SELECT id, transaction_date, amount_paise, type, description, category_id,
                category_verified, categorization_method, necessity, deleted_at
         FROM public.transactions
         WHERE user_id = $1 AND deleted_at IS NULL AND category_verified = TRUE
         ORDER BY transaction_date DESC
         LIMIT 250`,
        [userId],
      );

      return {
        categories: catRes.rows.map((r) => ({
          id: String(r.id),
          user_id: String(r.user_id),
          name: String(r.name),
          type: String(r.type) as 'income' | 'expense',
          icon: r.icon ? String(r.icon) : 'tag',
          color: r.color ? String(r.color) : '#64748B',
          sort_order: Number(r.sort_order ?? 0),
          is_default: Boolean(r.is_default),
          archived_at: fmtIso(r.archived_at),
        })),
        merchantRules: ruleRes.rows.map((r) => ({
          id: String(r.id),
          user_id: String(r.user_id),
          merchant_key: String(r.merchant_key),
          display_name: r.display_name ? String(r.display_name) : null,
          category_id: String(r.category_id),
          category_name: String(r.category_name),
          transaction_type: String(r.transaction_type) as 'income' | 'expense',
          necessity: r.necessity ? (String(r.necessity) as 'essential' | 'optional' | 'luxury') : null,
          is_enabled: Boolean(r.is_enabled),
          apply_to_past: Boolean(r.apply_to_past),
          rule_source: String(r.rule_source || 'user_confirmed') as 'manual' | 'user_confirmed' | 'auto_promoted',
          created_from_transaction_id: r.created_from_transaction_id
            ? String(r.created_from_transaction_id)
            : null,
          created_at: fmtIso(r.created_at)!,
          updated_at: fmtIso(r.updated_at)!,
        })),
        historicalTransactions: histRes.rows.map((r) => ({
          id: String(r.id),
          transaction_date: fmtDate(r.transaction_date)!,
          amount_paise: Number(r.amount_paise),
          type: String(r.type),
          description: r.description ? String(r.description) : null,
          category_id: r.category_id ? String(r.category_id) : null,
          category_verified: Boolean(r.category_verified),
          categorization_method: r.categorization_method ? String(r.categorization_method) : null,
          necessity: r.necessity ? (String(r.necessity) as 'essential' | 'optional' | 'luxury') : null,
          deleted_at: fmtIso(r.deleted_at),
        })),
      };
    });
  }

  async commitAccountPageBatch(input: CommitPageBatchInput): Promise<CommitPageBatchResult> {
    return this.withTx(async (client) => {
      await this.assertActiveWorkerLease(client, input.jobId, input.workerId, input.userId);

      let ingestedCount = 0;
      let dedupedCount = 0;
      let pendingStagedCount = 0;
      let reconciliationFlaggedCount = 0;

      // 1. Update balance snapshot on external + financial account if fetched
      if (input.balance) {
        await client.query(
          `UPDATE public.bank_external_accounts
           SET last_ledger_balance_paise = $3::bigint,
               last_available_balance_paise = $4::bigint,
               last_pending_hold_paise = $5::bigint,
               balance_synced_at = now()
           WHERE id = $1 AND user_id = $2`,
          [
            input.externalAccountMapId,
            input.userId,
            input.balance.ledgerBalancePaise,
            input.balance.availableBalancePaise,
            input.balance.pendingHoldPaise,
          ],
        );

        await client.query(
          `UPDATE public.financial_accounts
           SET current_balance_paise = $3::bigint,
               available_balance_paise = $4::bigint,
               balance_synced_at = now()
           WHERE id = $1 AND user_id = $2`,
          [
            input.financialAccountId,
            input.userId,
            input.balance.ledgerBalancePaise,
            input.balance.availableBalancePaise,
          ],
        );
      }

      // 2. Process normalized items atomically with strict deduplication & user-correction preservation
      for (const { tx, classification } of input.items) {
        const existingExt = await client.query<{
          id: string;
          internal_transaction_id: string | null;
          status: string;
        }>(
          `SELECT id, internal_transaction_id, status
           FROM public.bank_external_transactions
           WHERE user_id = $1 AND provider_instance_id = $2
             AND external_account_id = $3 AND external_transaction_id = $4
           FOR UPDATE`,
          [
            input.userId,
            input.providerInstanceId,
            tx.externalAccountId,
            tx.externalTransactionId,
          ],
        );

        let extRecordId: string;
        let internalTxId: string | null = existingExt.rows[0]?.internal_transaction_id ?? null;

        if ((existingExt.rowCount ?? 0) > 0) {
          extRecordId = existingExt.rows[0].id;
          // Preserve user-corrected categories, notes, and necessity on already-booked rows!
          // If PENDING/FAILED transitioned to BOOKED and has no internal_transaction_id yet, book it now!
          if (!internalTxId && tx.shouldBookIntoLedger) {
            internalTxId = uuidv7();
            await client.query(
              `INSERT INTO public.transactions (
                 id, user_id, amount_paise, type, category_id, transaction_date, payment_method,
                 necessity, description, account_id, statement_reference, ingestion_source,
                 is_simulated, parser_version, categorization_model_version, category_verified,
                 categorization_method, category_suggestion_confidence, category_evidence,
                 category_was_corrected, recorded_at
               ) VALUES (
                 $1, $2, $3::bigint, $4, $5, $6::date, $7,
                 $8, $9, $10, $11, $12,
                 $13, $14, $15, $16,
                 $17, $18, $19::jsonb,
                 FALSE, $20::timestamptz
               )`,
              [
                internalTxId,
                input.userId,
                tx.amountPaise,
                tx.transactionType,
                classification.categoryId,
                tx.transactionDate,
                tx.paymentMethod,
                classification.necessity,
                tx.cleanDescription,
                input.financialAccountId,
                tx.statementReference,
                tx.ingestionSource,
                tx.isSimulated,
                classification.parserVersion,
                classification.categorizationModelVersion,
                classification.categoryVerified,
                classification.categorizationMethod,
                classification.categorySuggestionConfidence,
                JSON.stringify(classification.categoryEvidence),
                tx.recordedAtIso,
              ],
            );
            ingestedCount += 1;
          } else {
            dedupedCount += 1;
          }

          await client.query(
            `UPDATE public.bank_external_transactions
             SET status = $2,
                 internal_transaction_id = COALESCE(internal_transaction_id, $3),
                 booked_at = COALESCE($4::timestamptz, booked_at),
                 last_change_seq = $5::bigint,
                 reference_value = COALESCE($6, reference_value)
             WHERE id = $1`,
            [
              extRecordId,
              tx.status,
              internalTxId,
              tx.bookedAtIso,
              tx.changeSeq,
              tx.statementReference,
            ],
          );

          if (!tx.shouldBookIntoLedger && tx.status === 'PENDING') {
            pendingStagedCount += 1;
          }
          continue;
        }

        // New external_transaction_id: check cross-source duplicates against manual/CSV rows in same account
        let adoptedExistingId: string | null = null;
        let ambiguousDuplicateIds: string[] = [];

        if (tx.shouldBookIntoLedger) {
          const crossRes = await client.query<{ id: string; statement_reference: string | null }>(
            `SELECT t.id, t.statement_reference
             FROM public.transactions t
             WHERE t.user_id = $1
               AND t.account_id = $2
               AND t.deleted_at IS NULL
               AND t.type = $3
               AND t.amount_paise = $4::bigint
               AND abs(t.transaction_date - $5::date) <= 1
               AND NOT EXISTS (
                 SELECT 1 FROM public.bank_external_transactions bet
                 WHERE bet.internal_transaction_id = t.id AND bet.user_id = $1
               )`,
            [
              input.userId,
              input.financialAccountId,
              tx.transactionType,
              tx.amountPaise,
              tx.transactionDate,
            ],
          );

          if ((crossRes.rowCount ?? 0) === 1 && tx.statementReference && crossRes.rows[0].statement_reference === tx.statementReference) {
            adoptedExistingId = crossRes.rows[0].id;
            internalTxId = adoptedExistingId;
            dedupedCount += 1;
          } else if ((crossRes.rowCount ?? 0) > 0) {
            ambiguousDuplicateIds = crossRes.rows.map((r) => r.id);
          }

          if (!internalTxId) {
            internalTxId = uuidv7();
            await client.query(
              `INSERT INTO public.transactions (
                 id, user_id, amount_paise, type, category_id, transaction_date, payment_method,
                 necessity, description, account_id, statement_reference, ingestion_source,
                 is_simulated, parser_version, categorization_model_version, category_verified,
                 categorization_method, category_suggestion_confidence, category_evidence,
                 category_was_corrected, recorded_at
               ) VALUES (
                 $1, $2, $3::bigint, $4, $5, $6::date, $7,
                 $8, $9, $10, $11, $12,
                 $13, $14, $15, $16,
                 $17, $18, $19::jsonb,
                 FALSE, $20::timestamptz
               )`,
              [
                internalTxId,
                input.userId,
                tx.amountPaise,
                tx.transactionType,
                classification.categoryId,
                tx.transactionDate,
                tx.paymentMethod,
                classification.necessity,
                tx.cleanDescription,
                input.financialAccountId,
                tx.statementReference,
                tx.ingestionSource,
                tx.isSimulated,
                classification.parserVersion,
                classification.categorizationModelVersion,
                classification.categoryVerified,
                classification.categorizationMethod,
                classification.categorySuggestionConfidence,
                JSON.stringify(classification.categoryEvidence),
                tx.recordedAtIso,
              ],
            );
            ingestedCount += 1;
          }
        } else {
          pendingStagedCount += 1;
        }

        extRecordId = uuidv7();
        await client.query(
          `INSERT INTO public.bank_external_transactions (
             id, user_id, connection_id, external_account_map_id,
             provider_id, provider_instance_id, external_account_id, external_transaction_id,
             reference_value, internal_transaction_id, status, operation_type, direction,
             amount_paise, value_date, booked_at, reversed_external_transaction_id,
             last_change_seq, raw_metadata, is_simulated
           ) VALUES (
             $1, $2, $3, $4,
             $5, $6, $7, $8,
             $9, $10, $11, $12, $13,
             $14::bigint, $15::date, $16::timestamptz, $17,
             $18::bigint, $19::jsonb, $20
           )`,
          [
            extRecordId,
            input.userId,
            input.connectionId,
            input.externalAccountMapId,
            input.providerId,
            input.providerInstanceId,
            tx.externalAccountId,
            tx.externalTransactionId,
            tx.statementReference,
            internalTxId,
            tx.status,
            tx.operationType,
            tx.direction,
            tx.amountPaise,
            tx.transactionDate,
            tx.bookedAtIso,
            tx.reversedExternalTransactionId,
            tx.changeSeq,
            JSON.stringify({ provider_internal_id: tx.providerInternalId, change_type: tx.changeType }),
            tx.isSimulated,
          ],
        );

        // Stage ambiguous cross-source duplicate for review rather than silently dropping/merging
        if (ambiguousDuplicateIds.length > 0 && internalTxId) {
          await client.query(
            `INSERT INTO public.bank_reconciliation_reviews (
               id, user_id, connection_id, external_transaction_record_id,
               primary_transaction_id, candidate_transaction_ids, review_type, status, reason
             ) VALUES ($1, $2, $3, $4, $5, $6::uuid[], 'AMBIGUOUS_DUPLICATE', 'PENDING_REVIEW', $7)`,
            [
              uuidv7(),
              input.userId,
              input.connectionId,
              extRecordId,
              internalTxId,
              ambiguousDuplicateIds,
              'Synced transaction matched amount/date of manual or imported transaction(s) without matching statement reference.',
            ],
          );
          reconciliationFlaggedCount += 1;
        }

        // Run transfer / refund / reversal reconciliation only when newly booked
        if (internalTxId && !adoptedExistingId && tx.shouldBookIntoLedger) {
          let reversedTargetInternalId: string | null = null;
          if (tx.operationType === 'REVERSAL' && tx.reversedExternalTransactionId) {
            const origExt = await client.query<{ internal_transaction_id: string | null }>(
              `SELECT internal_transaction_id FROM public.bank_external_transactions
               WHERE user_id = $1 AND provider_instance_id = $2
                 AND (raw_metadata->>'provider_internal_id' = $3 OR external_transaction_id = $3)
                 AND internal_transaction_id IS NOT NULL
               LIMIT 1`,
              [input.userId, input.providerInstanceId, tx.reversedExternalTransactionId],
            );
            reversedTargetInternalId = origExt.rows[0]?.internal_transaction_id ?? null;
          }

          const candRes = await client.query<{
            id: string;
            account_id: string | null;
            account_type: string | null;
            type: 'income' | 'expense';
            amount_paise: string;
            transaction_date: string | Date;
            statement_reference: string | null;
            already_linked: boolean;
          }>(
            `SELECT t.id, t.account_id, fa.account_type, t.type,
                    t.amount_paise::text AS amount_paise, t.transaction_date,
                    t.statement_reference,
                    EXISTS (
                      SELECT 1 FROM public.transaction_links l
                      WHERE l.user_id = $1 AND l.status = 'confirmed'
                        AND (l.source_transaction_id = t.id OR l.target_transaction_id = t.id)
                    ) AS already_linked
             FROM public.transactions t
             LEFT JOIN public.financial_accounts fa ON fa.id = t.account_id AND fa.user_id = t.user_id
             WHERE t.user_id = $1 AND t.deleted_at IS NULL AND t.id <> $2
               AND abs(t.transaction_date - $3::date) <= 30
               AND t.type <> $4`,
            [input.userId, internalTxId, tx.transactionDate, tx.transactionType],
          );

          const candidates: CandidateLedgerRow[] = candRes.rows.map((r) => ({
            id: r.id,
            account_id: r.account_id,
            account_type: r.account_type,
            type: r.type,
            amount_paise: r.amount_paise,
            transaction_date: fmtDate(r.transaction_date)!,
            statement_reference: r.statement_reference,
            already_linked: Boolean(r.already_linked),
          }));

          const decision = evaluateReconciliationCandidates({
            newTxId: internalTxId,
            newTxType: tx.transactionType,
            newAccountId: input.financialAccountId,
            newAccountType: mapAccountTypeToSpendSense(input.financialAccountType),
            newAmountPaise: tx.amountPaise,
            newDate: tx.transactionDate,
            newOperationType: tx.operationType,
            reversedTargetInternalId,
            candidates,
          });

          if (decision.kind === 'AUTO_LINK') {
            const linkId = uuidv7();
            const srcId = tx.transactionType === 'expense' ? internalTxId : decision.targetTransactionId;
            const dstId = tx.transactionType === 'expense' ? decision.targetTransactionId : internalTxId;

            await client.query(
              `INSERT INTO public.transaction_links (
                 id, user_id, source_transaction_id, target_transaction_id,
                 relationship, confidence, explanation, status, created_by_user
               ) VALUES ($1, $2, $3, $4, $5, 1.0000, $6, 'confirmed', FALSE)
               ON CONFLICT DO NOTHING`,
              [linkId, input.userId, srcId, dstId, decision.relationship, decision.explanation],
            );

            if (
              (decision.relationship === 'transfer_pair' || decision.relationship === 'card_settlement') &&
              decision.fromAccountId &&
              decision.toAccountId
            ) {
              await client.query(
                `INSERT INTO public.account_movements (
                   id, user_id, from_account_id, to_account_id, amount_paise,
                   movement_date, reference, notes, transaction_link_id
                 ) VALUES ($1, $2, $3, $4, $5::bigint, $6::date, $7, $8, $9)
                 ON CONFLICT DO NOTHING`,
                [
                  uuidv7(),
                  input.userId,
                  decision.fromAccountId,
                  decision.toAccountId,
                  tx.amountPaise,
                  tx.transactionDate,
                  tx.statementReference,
                  decision.explanation,
                  linkId,
                ],
              );
            }
          } else if (decision.kind === 'FLAG_REVIEW') {
            await client.query(
              `INSERT INTO public.bank_reconciliation_reviews (
                 id, user_id, connection_id, external_transaction_record_id,
                 primary_transaction_id, candidate_transaction_ids, review_type, status, reason
               ) VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7, 'PENDING_REVIEW', $8)`,
              [
                uuidv7(),
                input.userId,
                input.connectionId,
                extRecordId,
                internalTxId,
                decision.candidateTransactionIds,
                decision.reviewType,
                decision.reason,
              ],
            );
            reconciliationFlaggedCount += 1;
          }
        }
      }

      // 3. ONLY advance synchronization cursor AFTER durable commit of the entire batch above
      await client.query(
        `UPDATE public.bank_sync_cursors
         SET cursor_token = $3,
             sync_watermark = $4,
             backfill_from_date = COALESCE(backfill_from_date, $5::date),
             backfill_to_date = $6::date,
             backfill_completed = backfill_completed OR $7,
             last_committed_at = now()
         WHERE external_account_map_id = $1 AND user_id = $2`,
        [
          input.externalAccountMapId,
          input.userId,
          input.nextCursorToken,
          input.syncWatermark,
          input.backfillFromDate,
          input.backfillToDate,
          input.markBackfillCompleted,
        ],
      );

      await client.query(
        `INSERT INTO public.bank_sync_audit_log (
           user_id, connection_id, job_id, worker_id, action, details
         ) VALUES ($1, $2, $3, $4, 'PAGE_COMMITTED', $5::jsonb)`,
        [
          input.userId,
          input.connectionId,
          input.jobId,
          input.workerId,
          JSON.stringify({
            external_account_id: input.externalAccountId,
            ingested: ingestedCount,
            deduped: dedupedCount,
            pending_staged: pendingStagedCount,
            reconciliation_flagged: reconciliationFlaggedCount,
            sync_watermark: input.syncWatermark,
          }),
        ],
      );

      return {
        ingestedCount,
        dedupedCount,
        pendingStagedCount,
        reconciliationFlaggedCount,
      };
    });
  }

  async completeJob(input: {
    jobId: string;
    workerId: string;
    userId: string;
    status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'CANCELLED' | 'PENDING';
    pagesFetched: number;
    transactionsIngested: number;
    transactionsDeduped: number;
    pendingStaged: number;
    reconciliationFlagged: number;
    nextSyncAtIso?: string | null;
    retryAfterMs?: number | null;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<boolean> {
    const res = await this.pool.query<{ ok: boolean }>(
      `SELECT public.fn_banksync_complete_job(
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11, $12, $13
       ) AS ok`,
      [
        input.jobId,
        input.workerId,
        input.userId,
        input.status,
        input.pagesFetched,
        input.transactionsIngested,
        input.transactionsDeduped,
        input.pendingStaged,
        input.reconciliationFlagged,
        input.nextSyncAtIso ?? null,
        input.retryAfterMs ?? null,
        input.errorCode ?? null,
        input.errorMessage ?? null,
      ],
    );
    return Boolean(res.rows[0]?.ok);
  }

  async saveWebhookSubscriptionForUser(input: {
    userId: string;
    connectionId: string;
    subscriptionId: string | null;
    webhookSecretEnc: string | null;
    webhookStatus: BankWebhookStatus;
    callbackUrl: string | null;
  }): Promise<void> {
    await this.pool.query(
      `UPDATE public.bank_connections
       SET webhook_subscription_id = $3,
           webhook_secret_enc = $4,
           webhook_status = $5,
           webhook_callback_url = $6
       WHERE id = $1 AND user_id = $2`,
      [
        input.connectionId,
        input.userId,
        input.subscriptionId,
        input.webhookSecretEnc,
        input.webhookStatus,
        input.callbackUrl,
      ],
    );
  }

  async getWebhookTargetByConsent(
    providerId: BankSyncProviderId,
    consentId: string,
  ): Promise<{ connection: BankConnectionDTO; webhookSecretEnc: string | null } | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM public.bank_connections
       WHERE provider_id = $1 AND consent_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [providerId, consentId],
    );
    if ((res.rowCount ?? 0) === 0) return null;
    const row = res.rows[0];
    return {
      connection: mapConnectionRow(row),
      webhookSecretEnc: row.webhook_secret_enc ? String(row.webhook_secret_enc) : null,
    };
  }

  async acceptWebhookEvent(input: {
    providerId: BankSyncProviderId;
    connectionId: string;
    userId: string;
    subscriptionId: string | null;
    eventId: string;
    deliveryId: string | null;
    eventType: string;
    schemaVersion: string;
    consentId: string | null;
    externalAccountId: string | null;
    sequenceNo: string | null;
    occurredAtIso: string | null;
    metadata: Record<string, unknown>;
  }): Promise<{
    accepted: boolean;
    duplicate: boolean;
    inboxId: string;
    action: string;
    syncJobId: string | null;
  }> {
    const res = await this.pool.query<{
      accepted: boolean;
      duplicate: boolean;
      inbox_id: string;
      action: string;
      sync_job_id: string | null;
    }>(
      `SELECT * FROM public.fn_banksync_accept_webhook_event(
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::bigint, $12::timestamptz, $13::jsonb
       )`,
      [
        input.providerId,
        input.connectionId,
        input.userId,
        input.subscriptionId,
        input.eventId,
        input.deliveryId,
        input.eventType,
        input.schemaVersion,
        input.consentId,
        input.externalAccountId,
        input.sequenceNo,
        input.occurredAtIso,
        JSON.stringify(input.metadata ?? {}),
      ],
    );
    const row = res.rows[0];
    return {
      accepted: Boolean(row?.accepted),
      duplicate: Boolean(row?.duplicate),
      inboxId: String(row.inbox_id),
      action: String(row.action),
      syncJobId: row.sync_job_id ? String(row.sync_job_id) : null,
    };
  }

  async getOperationalStatusForUser(userId: string): Promise<BankSyncOperationalStatusDTO> {
    const [connsRes, activeJobsRes, reviewsRes, recentJobsRes, inboxRes] = await Promise.all([
      this.pool.query<Record<string, unknown>>(
        `SELECT * FROM public.bank_connections
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [userId],
      ),
      this.pool.query<{ connection_id: string; status: 'PENDING' | 'RUNNING' }>(
        `SELECT connection_id, status
         FROM public.bank_sync_jobs
         WHERE user_id = $1 AND status IN ('PENDING', 'RUNNING')`,
        [userId],
      ),
      this.pool.query<{ connection_id: string; cnt: string }>(
        `SELECT connection_id, count(*)::text AS cnt
         FROM public.bank_reconciliation_reviews
         WHERE user_id = $1 AND status = 'PENDING_REVIEW'
         GROUP BY connection_id`,
        [userId],
      ),
      this.pool.query<Record<string, unknown>>(
        `SELECT * FROM public.bank_sync_jobs
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 20`,
        [userId],
      ),
      this.pool.query<Record<string, unknown>>(
        `SELECT * FROM public.bank_webhook_inbox
         WHERE user_id = $1
         ORDER BY received_at DESC
         LIMIT 25`,
        [userId],
      ),
    ]);

    const activeMap = new Map<string, 'PENDING' | 'RUNNING'>();
    for (const r of activeJobsRes.rows) {
      const prev = activeMap.get(String(r.connection_id));
      if (prev !== 'RUNNING') {
        activeMap.set(String(r.connection_id), r.status);
      }
    }

    const reviewCountMap = new Map<string, number>();
    for (const r of reviewsRes.rows) {
      reviewCountMap.set(String(r.connection_id), Number(r.cnt));
    }

    const connections: BankSyncConnectionHealthDTO[] = connsRes.rows.map((r) => {
      const c = mapConnectionRow(r);
      return {
        connection_id: c.id,
        provider_id: c.provider_id,
        provider_instance_id: c.provider_instance_id,
        environment: c.environment,
        is_simulated: c.is_simulated,
        connection_status: c.connection_status,
        consent_status: c.consent_status,
        consent_expires_at: c.consent_expires_at,
        webhook_status: c.webhook_status ?? 'NONE',
        webhook_subscription_id: c.webhook_subscription_id ?? null,
        last_webhook_received_at: c.last_webhook_received_at ?? null,
        last_webhook_event_id: c.last_webhook_event_id ?? null,
        last_synced_at: c.last_synced_at,
        last_attempted_sync_at: c.last_attempted_sync_at ?? null,
        next_sync_at: c.next_sync_at,
        dirty_sync_pending: Boolean(c.dirty_sync_pending),
        last_error_code: c.last_error_code,
        last_error_category: c.last_error_category ?? null,
        active_job_status: activeMap.get(c.id) ?? null,
        pending_reconciliation_count: reviewCountMap.get(c.id) ?? 0,
      };
    });

    return {
      connections,
      recent_jobs: recentJobsRes.rows.map(mapJobRow),
      recent_webhook_events: inboxRes.rows.map(mapWebhookInboxRow),
    };
  }

  async getSanitizedTelemetry(): Promise<BankSyncTelemetryDTO> {
    const [connAgg, jobAgg, webhookAgg, revAgg] = await Promise.all([
      this.pool.query<Record<string, string>>(
        `SELECT
           count(*)::text AS total,
           count(*) FILTER (WHERE connection_status = 'ACTIVE')::text AS active,
           count(*) FILTER (WHERE connection_status = 'ERROR')::text AS errored,
           count(*) FILTER (WHERE connection_status = 'REAUTH_REQUIRED')::text AS reauth,
           count(*) FILTER (WHERE webhook_status = 'ACTIVE')::text AS webhooks_active
         FROM public.bank_connections`,
      ),
      this.pool.query<Record<string, string>>(
        `SELECT
           count(*) FILTER (WHERE status = 'PENDING')::text AS pending,
           count(*) FILTER (WHERE status = 'RUNNING')::text AS running,
           count(*) FILTER (WHERE status = 'FAILED' AND created_at >= now() - interval '24 hours')::text AS failed_24h,
           count(*) FILTER (WHERE status IN ('SUCCEEDED', 'PARTIAL') AND created_at >= now() - interval '24 hours')::text AS succeeded_24h
         FROM public.bank_sync_jobs`,
      ),
      this.pool.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
         FROM public.bank_webhook_inbox
         WHERE received_at >= now() - interval '24 hours'`,
      ),
      this.pool.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
         FROM public.bank_reconciliation_reviews
         WHERE status = 'PENDING_REVIEW'`,
      ),
    ]);

    const c = connAgg.rows[0] ?? {};
    const j = jobAgg.rows[0] ?? {};
    return {
      generated_at: new Date().toISOString(),
      connections_total: Number(c.total ?? 0),
      connections_active: Number(c.active ?? 0),
      connections_error: Number(c.errored ?? 0),
      connections_reauth_required: Number(c.reauth ?? 0),
      webhooks_active: Number(c.webhooks_active ?? 0),
      jobs_pending: Number(j.pending ?? 0),
      jobs_running: Number(j.running ?? 0),
      jobs_failed_24h: Number(j.failed_24h ?? 0),
      jobs_succeeded_24h: Number(j.succeeded_24h ?? 0),
      webhook_events_received_24h: Number(webhookAgg.rows[0]?.cnt ?? 0),
      reconciliation_pending_total: Number(revAgg.rows[0]?.cnt ?? 0),
    };
  }
}
