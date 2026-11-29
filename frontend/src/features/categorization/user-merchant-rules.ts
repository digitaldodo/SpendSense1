/**
 * User Merchant Rules Engine (Layer 1 of SpendSense Layered Categorization)
 * Allows users to define, manage, and automatically learn rules mapping merchant patterns
 * to specific categories and necessity tiers. Stored locally per user with immediate effect.
 */

import type { CategoryDTO, MerchantRuleDTO, NecessityClass, TransactionType } from '@arth/contracts';
import {
  deleteMerchantRuleRemote,
  fetchMerchantRules,
  updateMerchantRule,
  upsertMerchantRule,
} from '@/lib/api-client';
import { normalizeMerchantKey } from './upi-parser';

export interface UserMerchantRule {
  id: string;
  userId: string;
  pattern: string; // The merchant pattern (e.g. "R S DAIRY", "HARSHIT YADAV")
  patternKey: string; // Normalized key for fast matching
  cleanName: string; // Human display name
  categoryId: string; // Assigned category ID
  categoryName: string; // Category display name
  transactionType?: TransactionType;
  necessity?: NecessityClass | null; // Optional necessity tier
  isEnabled?: boolean;
  confidence: number; // Rule confidence (1.0 for user rules)
  createdAt: string; // ISO 8601
  updatedAt: string;
  useCount: number;
}

const STORAGE_PREFIX = 'spendsense_merchant_rules_v1:';

function getStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId || 'anonymous'}`;
}

/**
 * Retrieves all saved merchant rules for a user.
 */
export function getUserMerchantRules(userId: string): UserMerchantRule[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(getStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Saves or updates a user merchant rule. Immediate in-memory and local persistence.
 */
export function saveUserMerchantRule(
  userId: string,
  ruleInput: {
    id?: string;
    pattern: string;
    cleanName?: string;
    categoryId: string;
    categoryName: string;
    transactionType?: TransactionType;
    necessity?: NecessityClass | null;
    isEnabled?: boolean;
  }
): UserMerchantRule {
  const pattern = (ruleInput.pattern || '').trim();
  const patternKey = normalizeMerchantKey(pattern);
  const cleanName = (ruleInput.cleanName || pattern).trim();

  const rules = getUserMerchantRules(userId);
  const now = new Date().toISOString();

  // Check if a rule for this patternKey already exists
  const existingIndex = rules.findIndex((r) => r.patternKey === patternKey);

  let savedRule: UserMerchantRule;

  if (existingIndex >= 0) {
    savedRule = {
      ...rules[existingIndex],
      id: ruleInput.id ?? rules[existingIndex].id,
      pattern,
      cleanName,
      categoryId: ruleInput.categoryId,
      categoryName: ruleInput.categoryName,
      transactionType: ruleInput.transactionType ?? rules[existingIndex].transactionType,
      necessity: ruleInput.necessity !== undefined ? ruleInput.necessity : rules[existingIndex].necessity ?? null,
      isEnabled: ruleInput.isEnabled !== undefined ? ruleInput.isEnabled : rules[existingIndex].isEnabled ?? true,
      updatedAt: now,
      useCount: (rules[existingIndex].useCount || 0) + 1,
    };
    rules[existingIndex] = savedRule;
  } else {
    savedRule = {
      id: ruleInput.id ?? `rule_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      userId,
      pattern,
      patternKey,
      cleanName,
      categoryId: ruleInput.categoryId,
      categoryName: ruleInput.categoryName,
      transactionType: ruleInput.transactionType,
      necessity: ruleInput.necessity ?? null,
      isEnabled: ruleInput.isEnabled ?? true,
      confidence: 1.0,
      createdAt: now,
      updatedAt: now,
      useCount: 1,
    };
    rules.unshift(savedRule);
  }

  // Persist up to 1000 rules
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(getStorageKey(userId), JSON.stringify(rules.slice(0, 1000)));
    } catch {
      // Storage quota or private mode handled gracefully
    }
  }

  return savedRule;
}

/**
 * Deletes a user merchant rule by ID.
 */
export function deleteUserMerchantRule(userId: string, ruleId: string): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    const rules = getUserMerchantRules(userId);
    const filtered = rules.filter((r) => r.id !== ruleId);
    if (filtered.length !== rules.length) {
      window.localStorage.setItem(getStorageKey(userId), JSON.stringify(filtered));
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Finds a matching rule for a given narration, clean merchant, or merchant key.
 */
export function matchUserMerchantRule(
  userId: string,
  input: {
    rawNarration?: string;
    cleanMerchant?: string;
    merchantKey?: string;
  }
): UserMerchantRule | null {
  const rules = getUserMerchantRules(userId);
  if (!rules || rules.length === 0) return null;

  const keyToMatch = input.merchantKey || normalizeMerchantKey(input.cleanMerchant || input.rawNarration || '');
  if (!keyToMatch) return null;

  const activeRules = rules.filter((r) => r.isEnabled !== false);
  // 1. Exact match on normalized patternKey
  const exact = activeRules.find((r) => r.patternKey === keyToMatch);
  if (exact) return exact;

  // 2. Substring match (e.g. pattern "r s dairy" matches "upi r s dairy payment")
  const substring = activeRules.find((r) => {
    if (!r.patternKey || r.patternKey.length < 3) return false;
    return keyToMatch.includes(r.patternKey) || (input.rawNarration && normalizeMerchantKey(input.rawNarration).includes(r.patternKey));
  });

  return substring || null;
}

function dtoToLocalRule(dto: MerchantRuleDTO, categories: readonly CategoryDTO[] = []): UserMerchantRule {
  const cat = categories.find((c) => c.id === dto.category_id);
  return {
    id: dto.id,
    userId: dto.user_id,
    pattern: dto.display_name || dto.merchant_key,
    patternKey: dto.merchant_key,
    cleanName: dto.display_name || dto.merchant_key,
    categoryId: dto.category_id,
    categoryName: dto.category_name || cat?.name || 'Uncategorized',
    transactionType: dto.transaction_type,
    necessity: dto.necessity,
    isEnabled: dto.is_enabled,
    confidence: 1.0,
    createdAt: dto.created_at,
    updatedAt: dto.updated_at,
    useCount: 1,
  };
}

/**
 * Hydrates local merchant rules from authenticated backend storage for cross-device continuity.
 */
export async function syncMerchantRulesFromServer(
  userId: string,
  categories: readonly CategoryDTO[] = [],
): Promise<UserMerchantRule[]> {
  if (!userId || typeof window === 'undefined') return getUserMerchantRules(userId);
  try {
    const res = await fetchMerchantRules();
    const serverRules = (res.rules ?? []).map((r) => dtoToLocalRule(r, categories));
    const localOnly = getUserMerchantRules(userId).filter(
      (lr) => !serverRules.some((sr) => sr.patternKey === lr.patternKey && (sr.transactionType ?? 'expense') === (lr.transactionType ?? 'expense')),
    );
    const merged = [...serverRules, ...localOnly].slice(0, 1000);
    window.localStorage?.setItem(getStorageKey(userId), JSON.stringify(merged));
    return merged;
  } catch {
    return getUserMerchantRules(userId);
  }
}

export async function saveAndSyncMerchantRule(
  userId: string,
  ruleInput: {
    pattern: string;
    cleanName?: string;
    categoryId: string;
    categoryName: string;
    transactionType: TransactionType;
    necessity?: NecessityClass | null;
    createdFromTransactionId?: string | null;
  },
): Promise<UserMerchantRule> {
  const local = saveUserMerchantRule(userId, ruleInput);
  try {
    const { rule } = await upsertMerchantRule({
      merchant_key: local.patternKey,
      display_name: local.cleanName,
      category_id: ruleInput.categoryId,
      transaction_type: ruleInput.transactionType,
      necessity: ruleInput.transactionType === 'expense' ? (ruleInput.necessity ?? null) : null,
      is_enabled: true,
      rule_source: 'user_confirmed',
      created_from_transaction_id: ruleInput.createdFromTransactionId ?? null,
    });
    return saveUserMerchantRule(userId, {
      id: rule.id,
      pattern: rule.display_name || rule.merchant_key,
      cleanName: rule.display_name || rule.merchant_key,
      categoryId: rule.category_id,
      categoryName: rule.category_name || ruleInput.categoryName,
      transactionType: rule.transaction_type,
      necessity: rule.necessity,
      isEnabled: rule.is_enabled,
    });
  } catch {
    // Offline-first resilience: keep locally saved rule even if backend sync waits
    return local;
  }
}

export async function toggleUserMerchantRule(
  userId: string,
  rule: UserMerchantRule,
  nextEnabled: boolean,
): Promise<UserMerchantRule[]> {
  saveUserMerchantRule(userId, {
    id: rule.id,
    pattern: rule.pattern,
    cleanName: rule.cleanName,
    categoryId: rule.categoryId,
    categoryName: rule.categoryName,
    transactionType: rule.transactionType,
    necessity: rule.necessity,
    isEnabled: nextEnabled,
  });
  try {
    await updateMerchantRule(rule.id, { is_enabled: nextEnabled });
  } catch {
    // Local preference already applied immediately
  }
  return getUserMerchantRules(userId);
}

export async function deleteAndSyncMerchantRule(userId: string, ruleId: string): Promise<UserMerchantRule[]> {
  deleteUserMerchantRule(userId, ruleId);
  try {
    await deleteMerchantRuleRemote(ruleId);
  } catch {
    // Offline delete kept locally
  }
  return getUserMerchantRules(userId);
}
