import type { TransactionType } from './categories.js';
import type { NecessityClass } from './transactions.js';

export type MerchantRuleSource = 'manual' | 'user_confirmed' | 'auto_promoted';

export interface MerchantRuleDTO {
  id: string;
  user_id: string;
  merchant_key: string;
  display_name: string | null;
  category_id: string;
  category_name?: string | null;
  transaction_type: TransactionType;
  necessity: NecessityClass | null;
  is_enabled: boolean;
  rule_source: MerchantRuleSource;
  apply_to_past: boolean;
  created_from_transaction_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface UpsertMerchantRuleRequest {
  id?: string;
  merchant_key: string;
  display_name?: string | null;
  category_id: string;
  transaction_type: TransactionType;
  necessity?: NecessityClass | null;
  is_enabled?: boolean;
  rule_source?: MerchantRuleSource;
  apply_to_past?: boolean;
  created_from_transaction_id?: string | null;
}

export interface UpdateMerchantRuleRequest {
  merchant_key?: string;
  display_name?: string | null;
  category_id?: string;
  transaction_type?: TransactionType;
  necessity?: NecessityClass | null;
  is_enabled?: boolean;
}

export interface MerchantRuleListResponse {
  rules: MerchantRuleDTO[];
}

export interface MerchantRuleResponse {
  rule: MerchantRuleDTO;
}

export interface DeleteMerchantRuleResponse {
  success: boolean;
  id: string;
}
