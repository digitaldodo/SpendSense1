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
  next_sync_at: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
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
