import {
  categorizeTransactionHybrid,
  type CategorizationEvidenceDTO,
  type CategorizationMethod,
  type CategoryDTO,
  type HybridHistoricalTransaction,
  type MerchantRuleDTO,
  type NecessityClass,
} from '@arth/contracts';
import type { NormalizedBankTransaction } from './bank-sync.normalizer.js';

export interface SyncClassificationOutput {
  categoryId: string | null;
  necessity: NecessityClass | null;
  categorizationMethod: CategorizationMethod;
  categorySuggestionConfidence: number | null;
  categoryVerified: boolean;
  categorizationModelVersion: string | null;
  categoryEvidence: CategorizationEvidenceDTO[];
  parserVersion: string;
}

/**
 * Classifies normalized bank transactions using the shared portable 6-stage engine
 * from @arth/contracts without duplicating ML logic or fabricating confidence scores.
 * Honest abstention leaves category_id = null, method = 'none', confidence = null.
 */
export function classifySyncedTransaction(params: {
  tx: NormalizedBankTransaction;
  categories: readonly CategoryDTO[];
  merchantRules: readonly MerchantRuleDTO[];
  historicalTransactions: readonly HybridHistoricalTransaction[];
}): SyncClassificationOutput {
  const { tx } = params;

  if (params.categories.length === 0) {
    return {
      categoryId: null,
      necessity: null,
      categorizationMethod: 'none',
      categorySuggestionConfidence: null,
      categoryVerified: false,
      categorizationModelVersion: null,
      categoryEvidence: [],
      parserVersion: 'banksync-normalizer-v1',
    };
  }

  const res = categorizeTransactionHybrid({
    narration: tx.cleanDescription,
    categories: params.categories,
    type: tx.transactionType,
    amountPaise: tx.amountPaiseNum,
    paymentMethod: tx.paymentMethod,
    merchantRules: params.merchantRules,
    historicalTransactions: params.historicalTransactions,
  });

  if (!res.categoryId || res.method === 'uncategorized' || res.method === 'none') {
    return {
      categoryId: null,
      necessity: null,
      categorizationMethod: 'none',
      categorySuggestionConfidence: null,
      categoryVerified: false,
      categorizationModelVersion: res.modelVersion ?? null,
      categoryEvidence: res.evidence,
      parserVersion: 'banksync-normalizer-v1',
    };
  }

  const necessity: NecessityClass | null =
    tx.transactionType === 'expense' ? (res.suggestedNecessity ?? null) : null;

  return {
    categoryId: res.categoryId,
    necessity,
    categorizationMethod: res.method,
    categorySuggestionConfidence:
      Number.isFinite(res.confidence) && res.confidence > 0 ? res.confidence : null,
    categoryVerified: res.status === 'confirmed' && res.layer <= 2,
    categorizationModelVersion: res.modelVersion ?? null,
    categoryEvidence: res.evidence,
    parserVersion: 'banksync-normalizer-v1',
  };
}
