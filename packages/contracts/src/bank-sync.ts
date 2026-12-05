export type BankSyncProviderId = 'banksim';

export type BankConnectionEnvironment = 'sandbox' | 'production';
export type BankConsentStatus = 'PENDING' | 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'ERROR';
export type BankConnectionStatus =
  | 'PENDING_AUTH'
  | 'ACTIVE'
  | 'PAUSED'
  | 'DISCONNECTED'
  | 'REAUTH_REQUIRED'
  | 'ERROR';

export type BankWebhookStatus = 'NONE' | 'ACTIVE' | 'PAUSED' | 'REVOKED' | 'FAILED';

export interface BankConnectionDTO {
  id: string;
  user_id: string;
  provider_id: BankSyncProviderId;
  provider_instance_id: string;
  environment: BankConnectionEnvironment;
  is_simulated: boolean;
  external_customer_id: string | null;
  consent_id: string | null;
  consent_status: BankConsentStatus;
  consent_scopes: string[];
  consent_from_date: string | null;
  consent_to_date: string | null;
  consent_expires_at: string | null;
  connection_status: BankConnectionStatus;
  backfill_days: number;
  poll_interval_seconds: number;
  last_synced_at: string | null;
  last_attempted_sync_at?: string | null;
  next_sync_at: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  last_error_category?: string | null;
  webhook_subscription_id?: string | null;
  webhook_status?: BankWebhookStatus;
  webhook_callback_url?: string | null;
  last_webhook_received_at?: string | null;
  last_webhook_event_id?: string | null;
  dirty_sync_pending?: boolean;
  created_at: string;
  updated_at: string;
}

export interface BankExternalAccountDTO {
  id: string;
  user_id: string;
  connection_id: string;
  financial_account_id: string;
  provider_id: BankSyncProviderId;
  provider_instance_id: string;
  external_account_id: string;
  account_number_masked: string;
  ifsc_code: string | null;
  institution_name: string;
  product_type: string;
  balance_semantics: string;
  currency: 'INR';
  sync_enabled: boolean;
  is_simulated: boolean;
  last_ledger_balance_paise: string | null;
  last_available_balance_paise: string | null;
  last_pending_hold_paise: string | null;
  balance_synced_at: string | null;
}

export interface BankSyncJobDTO {
  id: string;
  user_id: string;
  connection_id: string;
  job_type: 'INITIAL_BACKFILL' | 'INCREMENTAL_POLL' | 'WEBHOOK_TRIGGERED' | 'MANUAL_SYNC';
  status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'CANCELLED';
  attempt_count: number;
  max_attempts: number;
  scheduled_for: string;
  started_at: string | null;
  finished_at: string | null;
  pages_fetched: number;
  transactions_ingested: number;
  transactions_deduped: number;
  pending_staged: number;
  reconciliation_flagged: number;
  error_code: string | null;
  error_message: string | null;
}

export interface BankReconciliationReviewDTO {
  id: string;
  user_id: string;
  connection_id: string;
  external_transaction_record_id: string | null;
  primary_transaction_id: string | null;
  candidate_transaction_ids: string[];
  review_type: 'AMBIGUOUS_TRANSFER' | 'AMBIGUOUS_REFUND' | 'UNMATCHED_REVERSAL' | 'AMBIGUOUS_DUPLICATE';
  status: 'PENDING_REVIEW' | 'CONFIRMED_MATCH' | 'MARKED_DISTINCT' | 'DISMISSED';
  reason: string;
  metadata: Record<string, unknown>;
  resolved_at: string | null;
  created_at: string;
}

export interface BankWebhookInboxDTO {
  id: string;
  provider_id: BankSyncProviderId;
  connection_id: string;
  event_id: string;
  event_type: string;
  schema_version: string;
  consent_id: string | null;
  external_account_id: string | null;
  sequence_no: string | null;
  status: 'RECEIVED' | 'DISPATCHED' | 'IGNORED' | 'FAILED';
  received_at: string;
  processed_at: string | null;
  sync_job_id: string | null;
}

export interface BankSyncConnectionHealthDTO {
  connection_id: string;
  provider_id: BankSyncProviderId;
  provider_instance_id: string;
  environment: BankConnectionEnvironment;
  is_simulated: boolean;
  connection_status: BankConnectionStatus;
  consent_status: BankConsentStatus;
  consent_expires_at: string | null;
  webhook_status: BankWebhookStatus;
  webhook_subscription_id: string | null;
  last_webhook_received_at: string | null;
  last_webhook_event_id: string | null;
  last_synced_at: string | null;
  last_attempted_sync_at: string | null;
  next_sync_at: string | null;
  dirty_sync_pending: boolean;
  last_error_code: string | null;
  last_error_category: string | null;
  active_job_status: 'PENDING' | 'RUNNING' | null;
  pending_reconciliation_count: number;
}

export interface BankSyncOperationalStatusDTO {
  connections: BankSyncConnectionHealthDTO[];
  recent_jobs: BankSyncJobDTO[];
  recent_webhook_events: BankWebhookInboxDTO[];
}

export interface BankSyncTelemetryDTO {
  generated_at: string;
  connections_total: number;
  connections_active: number;
  connections_error: number;
  connections_reauth_required: number;
  webhooks_active: number;
  jobs_pending: number;
  jobs_running: number;
  jobs_failed_24h: number;
  jobs_succeeded_24h: number;
  webhook_events_received_24h: number;
  reconciliation_pending_total: number;
}
