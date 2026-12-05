import type { TransactionType } from './categories.js';

export type PaymentMethod = 'online' | 'cash' | 'upi';
export type NecessityClass = 'essential' | 'optional' | 'luxury';
export type TransactionIngestionSource = 'manual' | 'bank_statement' | 'sms' | 'notification' | 'message_share' | 'message' | 'account_aggregator' | 'mock_bank_api';
export type CategorizationMethod =
  | 'weak_supervision'
  | 'anchored_fasttext'
  | 'hybrid_ml'
  | 'verified_merchant'
  | 'user_rule'
  | 'user_correction'
  | 'manual'
  | 'none';
export interface CategorizationEvidenceDTO { source: string; detail: string; }

export interface CreateTransactionRequest {
  id: string; // Client-generated UUID v7
  amount: string; // Exact decimal string in INR (e.g. "250.00", "150.5")
  type: TransactionType;
  category_id?: string | null; // Optional category UUID belonging to caller and matching type; null if uncategorized
  transaction_date: string; // YYYY-MM-DD
  payment_method: PaymentMethod;
  necessity?: NecessityClass | null; // Optional for expense (unclassified if null/absent); strictly null/absent if 'income'
  description?: string | null;
  notes?: string | null;
  account_id?: string | null;
  import_batch_id?: string | null;
  statement_reference?: string | null;
  ingestion_source?: TransactionIngestionSource;
  is_simulated?: boolean;
  parser_version?: string | null;
  categorization_model_version?: string | null;
  category_verified?: boolean;
  categorization_method?: CategorizationMethod;
  category_suggestion_confidence?: number | null;
  category_evidence?: CategorizationEvidenceDTO[];
  category_was_corrected?: boolean;
  recorded_at?: string; // Client local recording timestamp (ISO 8601) preserved across offline sync
  created_at?: string; // Client recording timestamp (ISO 8601) preserved across offline sync
}

export interface TransactionDTO {
  id: string;
  amount_paise: number;
  amount_decimal: string;
  formatted_inr: string;
  type: TransactionType;
  category_id?: string | null;
  category_name?: string;
  transaction_date: string; // YYYY-MM-DD
  payment_method: PaymentMethod;
  necessity: NecessityClass | null;
  description: string | null;
  notes: string | null;
  account_id?: string | null;
  import_batch_id?: string | null;
  statement_reference?: string | null;
  ingestion_source?: TransactionIngestionSource;
  is_simulated?: boolean;
  parser_version?: string | null;
  categorization_model_version?: string | null;
  category_verified?: boolean;
  categorization_method?: CategorizationMethod;
  category_suggestion_confidence?: number | null;
  category_evidence?: CategorizationEvidenceDTO[];
  category_was_corrected?: boolean;
  recorded_at: string; // Immutable local creation timestamp used for balance baseline snapshot boundary
  created_at: string; // Server upload/insertion timestamp
  updated_at: string;
}

export interface CreateTransactionResponse {
  transaction: TransactionDTO;
  idempotent_replay?: boolean;
}

export interface UpdateTransactionRequest {
  amount?: string; // Exact decimal string in INR (e.g. "250.00", "150.5")
  type?: TransactionType;
  category_id?: string | null; // Category UUID belonging to caller and matching type, or null for Uncategorized
  transaction_date?: string; // YYYY-MM-DD
  payment_method?: PaymentMethod;
  necessity?: NecessityClass | null; // Required if type is 'expense'; strictly null/absent if 'income'
  description?: string | null;
  notes?: string | null;
  categorization_model_version?: string | null;
  category_verified?: boolean;
  categorization_method?: CategorizationMethod;
  category_suggestion_confidence?: number | null;
  category_evidence?: CategorizationEvidenceDTO[];
  category_was_corrected?: boolean;
  recorded_at?: string; // Client local recording timestamp (ISO 8601) preserved across offline sync
  created_at?: string; // Client recording timestamp (ISO 8601) preserved across offline sync
}

export interface UpdateTransactionResponse {
  transaction: TransactionDTO;
}

export interface DeleteTransactionResponse {
  success: boolean;
  message: string;
  id: string;
}

export interface RestoreTransactionResponse {
  transaction: TransactionDTO;
}

export interface TransactionListQuery {
  page?: number;
  page_size?: number;
  type?: TransactionType;
  category_id?: string;
  necessity?: NecessityClass | 'not_classified';
  payment_method?: PaymentMethod;
  start_date?: string; // YYYY-MM-DD
  end_date?: string; // YYYY-MM-DD
  sort_by?: 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc';
}

export interface TransactionListResponse {
  items: TransactionDTO[];
  page: number;
  page_size: number;
  total_count: number;
  has_more: boolean;
}
