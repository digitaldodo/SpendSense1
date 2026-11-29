export { findCategoryCorrection, merchantFingerprint, normalizeNarration, recordCategoryCorrection, suggestCategory } from './pipeline';
export type { CategorySuggestion, CategorizationEvidence } from './pipeline';
export { categorizeTransactionHybrid, scorePortableLinearHead, extractModelTokensAndHits } from './hybrid-engine';
export type { HybridCategorizationInput, HybridCategorizationResult, HybridHistoricalTransaction, CategorizationStatus } from './hybrid-engine';
export { resolveCanonicalCategoryToUserCategory, normalizeCanonicalCategoryKey } from './category-resolver';
export { categorizeTransactionWithLayers } from './layered-categorization';
export type { LayeredCategorizationResult, LayeredCategorizationOptions } from './layered-categorization';
export { classifyNecessity } from './necessity-classifier';
export type { NecessityClassificationResult, HistoricalTransactionRecord } from './necessity-classifier';
export {
  getUserMerchantRules,
  saveUserMerchantRule,
  deleteUserMerchantRule,
  matchUserMerchantRule,
  syncMerchantRulesFromServer,
  saveAndSyncMerchantRule,
  toggleUserMerchantRule,
  deleteAndSyncMerchantRule,
} from './user-merchant-rules';
export type { UserMerchantRule } from './user-merchant-rules';
export { extractCounterpartyAndPaymentMethod, extractVpaHandle, normalizeMerchantKey, toCleanTitleCase } from './upi-parser';
