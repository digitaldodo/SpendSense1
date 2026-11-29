/**
 * SpendSense Layered Categorization Engine
 *
 * Implements the 6-stage categorization pipeline:
 * - Stage 1 & 2: User-Specific Merchant Rules & Normalization (highest priority, immediate effect)
 * - Stage 3: Verified Merchant Identity / Curated Indian Fintech Heuristics + Semantic Mapping
 * - Stage 4: Calibrated Portable Global ML Classifier (spend_model_v2) + Weak Supervision
 * - Stage 5: Personal Bayesian History Adaptation (verified transactions only)
 * - Stage 6: Uncertainty Handling / Safe Fallback to Uncategorized (category_id: null)
 *
 * Uncategorized is a valid, first-class state. Missing category never blocks entry or import.
 */

import type { CategorizationMethod, CategoryDTO, MerchantRuleDTO, NecessityClass, PaymentMethod, TransactionType } from '@arth/contracts';
import type { UserMerchantRule } from './user-merchant-rules';
import {
  categorizeTransactionHybrid,
  type CategorizationStatus,
  type HybridHistoricalTransaction,
} from './hybrid-engine';

export interface LayeredCategorizationResult {
  categoryId: string | null;
  categoryName: string;
  necessity?: NecessityClass | null;
  confidence: number;
  layer: 1 | 2 | 3 | 4;
  method: CategorizationMethod | 'uncategorized';
  evidence: Array<{ source: string; detail: string }>;
  status?: CategorizationStatus;
  canonicalCategory?: string | null;
  modelVersion?: string;
  needsConfirmation?: boolean;
  shouldPromptRuleSave?: boolean;
  merchantKey?: string;
  cleanMerchant?: string;
}

export interface LayeredCategorizationOptions {
  amountPaise?: number;
  paymentMethod?: PaymentMethod;
  historicalTransactions?: readonly HybridHistoricalTransaction[];
  merchantRules?: readonly (UserMerchantRule | MerchantRuleDTO)[];
}

/**
 * Executes the upgraded 6-stage layered categorization pipeline for an incoming transaction narration.
 */
export function categorizeTransactionWithLayers(
  narration: string,
  categories: readonly CategoryDTO[],
  type: TransactionType,
  userId?: string,
  cleanMerchant?: string,
  options?: LayeredCategorizationOptions,
): LayeredCategorizationResult {
  const hybrid = categorizeTransactionHybrid({
    narration,
    categories,
    type,
    userId,
    cleanMerchant,
    amountPaise: options?.amountPaise,
    paymentMethod: options?.paymentMethod,
    historicalTransactions: options?.historicalTransactions,
    merchantRules: options?.merchantRules,
  });

  return {
    categoryId: hybrid.categoryId,
    categoryName: hybrid.categoryName,
    necessity: hybrid.suggestedNecessity,
    confidence: hybrid.confidence,
    layer: hybrid.layer,
    method: hybrid.categoryId === null ? 'uncategorized' : hybrid.method,
    evidence: hybrid.evidence,
    status: hybrid.status,
    canonicalCategory: hybrid.canonicalCategory,
    modelVersion: hybrid.modelVersion,
    needsConfirmation: hybrid.needsConfirmation,
    shouldPromptRuleSave: hybrid.shouldPromptRuleSave,
    merchantKey: hybrid.merchantKey,
    cleanMerchant: hybrid.cleanMerchant,
  };
}
