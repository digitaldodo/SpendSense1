/**
 * Canonical Semantic Category Resolver for SpendSense
 *
 * Bridges global ML classes / verified Indian merchant categories (e.g. "groceries",
 * "housing_rent", "emi_loan", "personal_care") onto each user's actual database-backed
 * categories (`CategoryDTO[]`), eliminating false "Uncategorized" drops when a user uses
 * seeded default category names ("Food & Dining", "Housing", "Other Expense", etc.).
 */

import type { CategoryDTO, TransactionType } from '@arth/contracts';

export interface ResolvedUserCategory {
  category: CategoryDTO;
  matchQuality: 'exact' | 'alias' | 'fallback';
  canonicalKey: string;
}

const CANONICAL_SYNONYMS: Record<string, readonly string[]> = {
  groceries: ['groceries', 'grocery', 'supermarket', 'daily essentials', 'food & dining', 'food and dining', 'food'],
  food_dining: ['food & dining', 'food and dining', 'dining', 'restaurants', 'food', 'groceries'],
  utilities: ['utilities', 'utility', 'bills & utilities', 'bills', 'mobile & internet', 'recharge'],
  housing_rent: ['rent', 'housing', 'housing & rent', 'home & rent', 'maintenance'],
  transport: ['transport', 'transportation', 'commute', 'fuel', 'cab & commute'],
  travel: ['travel', 'trips', 'vacation', 'flights & hotels', 'transport'],
  healthcare: ['healthcare', 'medical & healthcare', 'medical', 'health', 'pharmacy'],
  entertainment: ['entertainment', 'movies & streaming', 'streaming', 'subscriptions', 'leisure'],
  shopping: ['shopping', 'retail', 'apparel', 'lifestyle'],
  education: ['education', 'tuition', 'learning', 'courses', 'books'],
  personal_care: ['personal care', 'grooming', 'salon', 'fitness', 'wellness', 'shopping'],
  emi_loan: ['emis & loans', 'emi & loans', 'emi', 'loans', 'loan repayment', 'other expense', 'housing'],
  investments: ['investments', 'investment', 'mutual funds', 'sip', 'savings', 'other income'],
  salary: ['salary', 'payroll', 'wages', 'income'],
  freelance: ['freelance', 'consulting', 'side income', 'other income'],
  other_income: ['other income', 'interest', 'dividend', 'cashback', 'gift'],
  refund: ['refund', 'refunds', 'reimbursement', 'other income'],
  transfer: ['transfers', 'transfer', 'self transfer', 'account transfer'],
};

const ALIAS_TO_CANONICAL: Record<string, string> = {
  groceries: 'groceries',
  grocery: 'groceries',
  'food & dining': 'food_dining',
  'food and dining': 'food_dining',
  food: 'food_dining',
  dining: 'food_dining',
  utilities: 'utilities',
  utility: 'utilities',
  'bills & utilities': 'utilities',
  rent: 'housing_rent',
  housing: 'housing_rent',
  'housing & rent': 'housing_rent',
  transport: 'transport',
  transportation: 'transport',
  travel: 'travel',
  healthcare: 'healthcare',
  'medical & healthcare': 'healthcare',
  medical: 'healthcare',
  entertainment: 'entertainment',
  shopping: 'shopping',
  'luxury & indulgence': 'shopping',
  education: 'education',
  'personal care': 'personal_care',
  'emis & loans': 'emi_loan',
  'emi & loans': 'emi_loan',
  emi: 'emi_loan',
  loans: 'emi_loan',
  investments: 'investments',
  investment: 'investments',
  salary: 'salary',
  freelance: 'freelance',
  'other income': 'other_income',
  refund: 'refund',
  refunds: 'refund',
  transfer: 'transfer',
  transfers: 'transfer',
};

function normName(value: string): string {
  return value.trim().toLocaleLowerCase('en-IN').replace(/\s+/g, ' ');
}

export function normalizeCanonicalCategoryKey(rawLabel: string): string {
  const n = normName(rawLabel);
  if (n in CANONICAL_SYNONYMS) return n;
  return ALIAS_TO_CANONICAL[n] || n.replace(/[\s&]+/g, '_');
}

/**
 * Resolves a canonical category identifier or label against the caller's active categories
 * matching `type`. Returns null rather than mis-bucketing transfers into generic expenses.
 */
export function resolveCanonicalCategoryToUserCategory(
  canonicalOrLabel: string,
  userCategories: readonly CategoryDTO[],
  type: TransactionType,
): ResolvedUserCategory | null {
  const canonicalKey = normalizeCanonicalCategoryKey(canonicalOrLabel);
  const candidates = userCategories.filter((c) => c.type === type && !c.archived_at && !c.is_archived);
  const pool = candidates.length > 0 ? candidates : userCategories.filter((c) => c.type === type);
  if (pool.length === 0) return null;

  const rawNorm = normName(canonicalOrLabel);
  const byExactRaw = pool.find((c) => normName(c.name) === rawNorm);
  if (byExactRaw) {
    return { category: byExactRaw, matchQuality: 'exact', canonicalKey };
  }

  const synonymList = CANONICAL_SYNONYMS[canonicalKey] ?? [rawNorm];
  for (let i = 0; i < synonymList.length; i++) {
    const target = synonymList[i];
    const hit = pool.find((c) => normName(c.name) === target);
    if (hit) {
      return {
        category: hit,
        matchQuality: i === 0 ? 'exact' : i === synonymList.length - 1 ? 'fallback' : 'alias',
        canonicalKey,
      };
    }
  }

  // Soft token containment check (excluding "other expense" / "other income" unless explicit in synonymList)
  for (const target of synonymList) {
    if (target.startsWith('other ')) continue;
    const hit = pool.find((c) => {
      const cname = normName(c.name);
      return !cname.startsWith('other ') && (cname.includes(target) || target.includes(cname));
    });
    if (hit) {
      return { category: hit, matchQuality: 'alias', canonicalKey };
    }
  }

  return null;
}
