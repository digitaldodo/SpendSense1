/**
 * SpendSense 6-Stage Hybrid Transaction Categorization & Personalization Engine
 *
 * Delegates pure portable logic (Indian UPI/VPA extraction, verified catalog,
 * calibrated SPEND_MODEL_V2, Bayesian history posterior) to @arth/contracts while
 * preserving browser localStorage user-rule lookup cleanly.
 */

import {
  BOILERPLATE_TOKENS,
  categorizeTransactionHybrid as categorizePure,
  extractModelTokensAndHits,
  scorePortableLinearHead,
  type CategorizationStatus,
  type HybridCategorizationInput,
  type HybridCategorizationResult,
  type HybridHistoricalTransaction,
  type LinearHeadPrediction,
} from '@arth/contracts';
import { matchUserMerchantRule } from './user-merchant-rules';

export {
  BOILERPLATE_TOKENS,
  extractModelTokensAndHits,
  scorePortableLinearHead,
  type CategorizationStatus,
  type HybridCategorizationInput,
  type HybridCategorizationResult,
  type HybridHistoricalTransaction,
  type LinearHeadPrediction,
};

export function categorizeTransactionHybrid(
  input: HybridCategorizationInput,
): HybridCategorizationResult {
  return categorizePure({
    ...input,
    localRuleMatcher:
      input.localRuleMatcher ??
      ((ctx) => matchUserMerchantRule(ctx.userId, ctx)),
  });
}
