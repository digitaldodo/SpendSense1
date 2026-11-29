/**
 * SpendSense 6-Stage Hybrid Transaction Categorization & Personalization Engine
 *
 * Stage 1: Normalization & Indian Banking / UPI VPA Extraction
 * Stage 2: Explicit User Merchant Rules (highest priority, instant local/synced)
 * Stage 3: Curated Verified Merchant Catalog + Canonical-to-User Mapping
 * Stage 4: Calibrated Portable Global ML Classifier (SPEND_MODEL_V2, temperature-scaled)
 * Stage 5: Personal Bayesian History Adaptation (verified transactions ONLY; never unconfirmed)
 * Stage 6: Confidence Triage & Honest Abstention (Uncategorized — needs review)
 */

import {
  SPEND_MODEL_V2,
  type CategorizationEvidenceDTO,
  type CategorizationMethod,
  type CategoryDTO,
  type MerchantRuleDTO,
  type NecessityClass,
  type PaymentMethod,
  type PortableLinearModelHead,
  type TransactionType,
} from '@arth/contracts';
import { resolveCanonicalCategoryToUserCategory, normalizeCanonicalCategoryKey } from './category-resolver';
import { normalizeNarration, preprocessIndianNarration, suggestCategory } from './pipeline';
import { extractCounterpartyAndPaymentMethod, extractVpaHandle, isLikelyP2POrAggregator, normalizeMerchantKey } from './upi-parser';
import { matchUserMerchantRule, type UserMerchantRule } from './user-merchant-rules';

export interface HybridHistoricalTransaction {
  id?: string;
  transaction_date: string;
  amount_paise: number;
  type: TransactionType | string;
  description?: string | null;
  cleanMerchant?: string;
  category_id?: string | null;
  category_verified?: boolean | null;
  categorization_method?: string | null;
  necessity?: NecessityClass | null;
  deleted_at?: string | null;
}

export interface HybridCategorizationInput {
  narration: string;
  categories: readonly CategoryDTO[];
  type: TransactionType;
  userId?: string;
  cleanMerchant?: string;
  amountPaise?: number;
  paymentMethod?: PaymentMethod;
  merchantRules?: readonly (UserMerchantRule | MerchantRuleDTO)[];
  historicalTransactions?: readonly HybridHistoricalTransaction[];
}

export type CategorizationStatus = 'confirmed' | 'suggested' | 'needs_review' | 'uncategorized';

export interface HybridCategorizationResult {
  categoryId: string | null;
  categoryName: string;
  canonicalCategory: string | null;
  confidence: number;
  status: CategorizationStatus;
  needsConfirmation: boolean;
  layer: 1 | 2 | 3 | 4;
  method: CategorizationMethod | 'uncategorized';
  modelVersion: string;
  evidence: CategorizationEvidenceDTO[];
  merchantKey: string;
  cleanMerchant: string;
  vpaHandle: string | null;
  suggestedNecessity: NecessityClass | null;
  shouldPromptRuleSave: boolean;
}

/** Exact boilerplate tokens synchronized with ml/transaction-categorization/research_benchmark.py */
export const BOILERPLATE_TOKENS = new Set([
  'upi', 'dr', 'cr', 'p2p', 'p2m', 'p2a', 'imps', 'neft', 'rtgs', 'pos', 'ecom',
  'bil', 'bbps', 'nach', 'ach', 'ecs', 'inft', 'payment', 'pay', 'transfer', 'trf',
  'txnid', 'txn', 'amount', 'ref', 'india', 'pvt', 'ltd', 'hdfc', 'hdfcbank', 'icic',
  'icici', 'sbin', 'sbi', 'oksbi', 'okicici', 'okhdfcbank', 'okaxis', 'axisbank', 'yesb',
  'yesbank', 'ybl', 'axl', 'ibl', 'apl', 'paytm', 'gpay', 'phonepe', 'bharatpe',
  'bharat', 'pe', 'merchant', 'enterprises', 'traders', 'terminal', 'checkout',
  'aggregator', 'payu', 'mumbai', 'delhi', 'bangalore', 'bengaluru', 'chennai', 'pune',
  'hyderabad', 'order', 'monthly', 'account', 'to', 'from', 'by', 'of', 'the', 'and',
]);

interface VocabLookup {
  indexByToken: Map<string, number>;
}

const vocabCache = new WeakMap<PortableLinearModelHead, VocabLookup>();

function getVocabLookup(head: PortableLinearModelHead): VocabLookup {
  const cached = vocabCache.get(head);
  if (cached) return cached;
  const indexByToken = new Map<string, number>();
  for (let i = 0; i < head.vocab.length; i++) {
    indexByToken.set(head.vocab[i], i);
  }
  const built = { indexByToken };
  vocabCache.set(head, built);
  return built;
}

export function extractModelTokensAndHits(narration: string): {
  tokens: string[];
  infoWordCount: number;
  vpaHandle: string | null;
} {
  const norm = normalizeNarration(narration);
  const vpaHandle = extractVpaHandle(norm) || extractVpaHandle(narration);
  const rawWords = norm.split(/[\s/._-]+/).filter((w) => Boolean(w) && !/^\d+$/.test(w));

  const informativeWords = rawWords.filter(
    (w) =>
      w.length >= 3 &&
      !BOILERPLATE_TOKENS.has(w) &&
      !/^[a-z]{0,3}\d+[a-z]*$/.test(w) &&
      !w.includes('xxxx'),
  );

  const tokens: string[] = [];
  for (const w of informativeWords) {
    tokens.push(`w:${w}`);
  }
  for (let i = 0; i < informativeWords.length - 1; i++) {
    tokens.push(`b:${informativeWords[i]}_${informativeWords[i + 1]}`);
  }

  if (vpaHandle) {
    const local = vpaHandle.split('@')[0].replace(/\d+/g, '');
    for (const part of local.split(/[._-]+/)) {
      if (part.length >= 3 && !BOILERPLATE_TOKENS.has(part)) {
        tokens.push(`vpa:${part}`);
      }
    }
  }

  for (const w of informativeWords) {
    if (w.length < 4) continue;
    const padded = `<${w}>`;
    for (let i = 0; i <= padded.length - 3; i++) {
      tokens.push(`c3:${padded.slice(i, i + 3)}`);
    }
  }

  return { tokens, infoWordCount: informativeWords.length, vpaHandle };
}

export interface LinearHeadPrediction {
  probabilities: Float64Array;
  topIndex: number;
  topClass: string;
  topProb: number;
  margin: number;
  vocabHits: number;
  wordOrVpaHits: number;
}

export function scorePortableLinearHead(
  head: PortableLinearModelHead,
  narration: string,
  options: { amountInr?: number; type?: TransactionType; paymentMethod?: PaymentMethod } = {},
): LinearHeadPrediction {
  const { tokens, infoWordCount } = extractModelTokensAndHits(narration);
  const { indexByToken } = getVocabLookup(head);
  const dimText = head.vocab.length;
  const nCls = head.classes.length;

  const counts = new Map<string, number>();
  for (const tok of tokens) {
    counts.set(tok, (counts.get(tok) ?? 0) + 1);
  }

  const activeIndices: number[] = [];
  const rawValues: number[] = [];
  let sumSq = 0;
  let vocabHits = 0;
  let wordOrVpaHits = 0;

  for (const [tok, tf] of counts.entries()) {
    const idx = indexByToken.get(tok);
    if (idx === undefined) continue;
    vocabHits += 1;
    if (tok.startsWith('w:') || tok.startsWith('vpa:')) {
      wordOrVpaHits += 1;
    }
    const tfWeight = tok.startsWith('w:') || tok.startsWith('vpa:') || tok.startsWith('b:') ? 1.35 : 0.75;
    const val = tfWeight * (1.0 + Math.log(tf)) * head.idf[idx];
    activeIndices.push(idx);
    rawValues.push(val);
    sumSq += val * val;
  }

  const textNorm = sumSq > 0 ? Math.sqrt(sumSq) : 1.0;
  const amt = Math.max(1.0, options.amountInr ?? 250.0);
  const logAmt = Math.min(1.0, Math.log10(amt) / 5.0);
  const txType = options.type ?? 'expense';
  const method = options.paymentMethod ?? 'online';

  const structVec = [
    logAmt,
    txType === 'income' ? 1.0 : 0.0,
    method === 'upi' ? 1.0 : 0.0,
    method === 'online' ? 1.0 : 0.0,
    method === 'cash' ? 1.0 : 0.0,
    vocabHits === 0 || infoWordCount === 0 ? 1.0 : 0.0,
  ];

  const logits = new Float64Array(nCls);
  for (let c = 0; c < nCls; c++) {
    logits[c] = head.bias[c] ?? 0;
  }

  for (let i = 0; i < activeIndices.length; i++) {
    const normVal = rawValues[i] / textNorm;
    const wRow = head.weights[activeIndices[i]];
    for (let c = 0; c < nCls; c++) {
      logits[c] += normVal * wRow[c];
    }
  }

  for (let s = 0; s < 6; s++) {
    const sVal = structVec[s];
    if (sVal === 0) continue;
    const wRow = head.weights[dimText + s];
    if (!wRow) continue;
    for (let c = 0; c < nCls; c++) {
      logits[c] += sVal * wRow[c];
    }
  }

  const invTemp = 1.0 / Math.max(0.1, head.temperature || 1.0);
  let maxScaled = -Infinity;
  for (let c = 0; c < nCls; c++) {
    logits[c] *= invTemp;
    if (logits[c] > maxScaled) maxScaled = logits[c];
  }

  const probs = new Float64Array(nCls);
  let expSum = 0;
  for (let c = 0; c < nCls; c++) {
    const e = Math.exp(logits[c] - maxScaled);
    probs[c] = e;
    expSum += e;
  }
  for (let c = 0; c < nCls; c++) {
    probs[c] /= expSum || 1;
  }

  let bestIdx = 0;
  let secondProb = 0;
  for (let c = 0; c < nCls; c++) {
    if (probs[c] > probs[bestIdx]) {
      secondProb = probs[bestIdx];
      bestIdx = c;
    } else if (c !== bestIdx && probs[c] > secondProb) {
      secondProb = probs[c];
    }
  }

  return {
    probabilities: probs,
    topIndex: bestIdx,
    topClass: head.classes[bestIdx],
    topProb: probs[bestIdx],
    margin: probs[bestIdx] - secondProb,
    vocabHits,
    wordOrVpaHits,
  };
}

interface VerifiedRuleSpec {
  canonical: string;
  necessity: NecessityClass | null;
  pattern: RegExp;
  txType?: TransactionType;
  label: string;
}

const CURATED_VERIFIED_CATALOG: readonly VerifiedRuleSpec[] = [
  {
    canonical: 'groceries',
    necessity: 'essential',
    label: 'Indian Dairy & Groceries',
    pattern: /\b(?:r\s*s\s*dairy|mother\s*dairy|amul|country\s*delight|bigbasket|blinkit|zepto|instamart|dmart|jiomart|nature'?s?\s*basket|reliance\s*fresh|spencer'?s|star\s*bazaar|more\s*supermarket|24\s*seven|24seven|taza\s*dudh|dudh|sabzi|kirana|ration)\b/i,
  },
  {
    canonical: 'food_dining',
    necessity: 'optional',
    label: 'Restaurant & Food Delivery',
    pattern: /\b(?:swiggy|zomato|dominos|starbucks|third\s*wave\s*coffee|chaayos|chai\s*point|bikanervala|haldirams?|barbeque\s*nation|eatfit|kfc|mcdonalds?|pizza\s*hut|subway|dunkin|behrouz|faasos|burger\s*king|barista|blue\s*tokai)\b/i,
  },
  {
    canonical: 'utilities',
    necessity: 'essential',
    label: 'Indian Utilities & Telecom',
    pattern: /\b(?:bescom|bses|msedcl|tneb|cesc|adani\s*electricity|tata\s*power|igl|indraprastha\s*gas|mahanagar\s*gas|mgl|bwssb|water\s*board|indane\s*lpg|airtel|jio\s*(?:fiber|telecom|prepaid|postpaid|recharge)|jio(?!\s*hotstar|hotstar)|act\s*fibernet|hathway|spectranet|bsnl|vodafone)\b/i,
  },
  {
    canonical: 'transport',
    necessity: 'essential',
    label: 'Urban Transit & Fuel',
    pattern: /\b(?:uber|ola|rapido|namma\s*yatri|dmrc|bmtc|metro|fastag|nhai|park\+|park\s*plus|hpcl|bpcl|iocl|indian\s*oil|shell\s*petrol)\b/i,
  },
  {
    canonical: 'travel',
    necessity: 'optional',
    label: 'Intercity Rail & Aviation',
    pattern: /\b(?:irctc|indigo|interglobe|air\s*india|vistara|akasa|makemytrip|goibibo|yatra|ixigo|airbnb|cleartrip|redbus|easemytrip|taj\s*fort)\b/i,
  },
  {
    canonical: 'healthcare',
    necessity: 'essential',
    label: 'Pharmacy & Diagnostics',
    pattern: /\b(?:apollo|pharmeasy|1mg|netmeds|medplus|lal\s*pathlabs?|metropolis|thyrocare|practo|columbia\s*asia|manipal\s*hospital|fortis|max\s*healthcare|narayana\s*health)\b/i,
  },
  {
    canonical: 'entertainment',
    necessity: 'optional',
    label: 'Streaming & Cinema',
    pattern: /\b(?:netflix|spotify|jio\s*hotstar|jiohotstar|disney\+?\s*hotstar|hotstar|amazon\s*prime|prime\s*video|sonyliv|sony\s*liv|zee5|apple\s*music|bookmyshow|pvr|inox|youtube\s*premium)\b/i,
  },
  {
    canonical: 'shopping',
    necessity: 'optional',
    label: 'Apparel & Retail E-Commerce',
    pattern: /\b(?:amazon|flipkart|myntra|ajio|nykaa|meesho|tata\s*cliq|croma|reliance\s*digital|reliance\s*trends|max\s*fashion|westside|pantaloons|zara|vijay\s*sales|decathlon|ikea|lenskart|titan|tanishq|kalyan\s*jewellers)\b/i,
  },
  {
    canonical: 'education',
    necessity: 'essential',
    label: 'Education & Coaching',
    pattern: /\b(?:coursera|udemy|allen\s*career|aakash|unacademy|byjus|vedantu|physics\s*wallah|upgrad|khan\s*academy)\b/i,
  },
  {
    canonical: 'personal_care',
    necessity: 'optional',
    label: 'Fitness & Grooming Services',
    pattern: /\b(?:urban\s*company|urban\s*clap|cult\.?fit|lakme\s*salon|looks\s*salon|naturals\s*salon|jawed\s*habib|yes\s*madam|yesmadam|kaya\s*clinic|kama\s*ayurveda|forest\s*essentials)\b/i,
  },
  {
    canonical: 'housing_rent',
    necessity: 'essential',
    label: 'Verified Rent & Society Maintenance',
    pattern: /\b(?:nobroker|no\s*broker|mygate|adda\s*maintenance|prestige\s*rwa|makan\s*kiraya|house\s*rent|flat\s*rent|apartment\s*rent|rent\s*payment|property\s*owner|landlord)\b/i,
  },
  {
    canonical: 'emi_loan',
    necessity: 'essential',
    label: 'Verified Lender & EMI',
    pattern: /\b(?:bajaj\s*finance|bajaj\s*finserv|hdb\s*financial|cred\s*club|tata\s*capital|muthoot\s*finance|auto\s*loan\s*emi|home\s*loan)\b/i,
  },
  {
    canonical: 'investments',
    necessity: 'essential',
    label: 'Verified Investment Platform',
    pattern: /\b(?:groww|zerodha|kuvera|upstox|angel\s*one|paytm\s*money)\b/i,
  },
  {
    canonical: 'salary',
    necessity: null,
    txType: 'income',
    label: 'Verified Payroll Credit',
    pattern: /\b(?:monthly\s*salary|salary\s*payroll|payroll\s*(?:oct|nov|dec|jan|feb|mar)|salary\s*credit)\b/i,
  },
  {
    canonical: 'freelance',
    necessity: null,
    txType: 'income',
    label: 'Verified Freelance Payout',
    pattern: /\b(?:freelance\s*(?:payout|payment|income)|consulting\s*(?:fee|payout|invoice)|invoice\s*payout)\b/i,
  },
  {
    canonical: 'other_income',
    necessity: null,
    txType: 'income',
    label: 'Verified Interest / Dividend / Cashback Credit',
    pattern: /\b(?:interest\s*credited|fd\s*interest|savings\s*interest|dividend|cashback\s*credited)\b/i,
  },
  {
    canonical: 'refund',
    necessity: null,
    txType: 'income',
    label: 'Verified Order Refund Credit',
    pattern: /\b(?:credit\s*refund|refund\s*for|chargeback|reversal\s*credit)\b/i,
  },
];

function matchNormalizedMerchantRule(
  input: HybridCategorizationInput,
  parsed: ReturnType<typeof extractCounterpartyAndPaymentMethod>,
): {
  id: string;
  pattern: string;
  categoryId: string;
  categoryName: string;
  necessity: NecessityClass | null;
} | null {
  // Check explicit server-synced / passed rules first (strict transaction type matching & enabled flag)
  if (input.merchantRules && input.merchantRules.length > 0) {
    const rawKey = parsed.merchantKey || normalizeMerchantKey(parsed.rawNarration);
    const fullKey = normalizeMerchantKey(parsed.rawNarration);
    for (const r of input.merchantRules) {
      if ('is_enabled' in r) {
        if (!r.is_enabled || r.transaction_type !== input.type) continue;
        const rk = normalizeMerchantKey(r.merchant_key);
        if (rk.length < 2) continue;
        if (rawKey === rk || (rk.length >= 3 && (rawKey.includes(rk) || fullKey.includes(rk)))) {
          const cat = input.categories.find((c) => c.id === r.category_id && c.type === input.type);
          if (cat) {
            return {
              id: r.id,
              pattern: r.merchant_key,
              categoryId: cat.id,
              categoryName: cat.name,
              necessity: r.necessity ?? null,
            };
          }
        }
      } else {
        const rk = r.patternKey || normalizeMerchantKey(r.pattern);
        if (rk.length < 2) continue;
        if (rawKey === rk || (rk.length >= 3 && (rawKey.includes(rk) || fullKey.includes(rk)))) {
          const cat = input.categories.find(
            (c) => c.type === input.type && (c.id === r.categoryId || c.name.toLowerCase() === r.categoryName.toLowerCase()),
          );
          if (cat) {
            return {
              id: r.id,
              pattern: r.pattern,
              categoryId: cat.id,
              categoryName: cat.name,
              necessity: r.necessity ?? null,
            };
          }
        }
      }
    }
  }

  // Legacy localStorage rule fallback (also verifies category belongs to matching TransactionType!)
  if (input.userId) {
    const localRule = matchUserMerchantRule(input.userId, {
      rawNarration: input.narration,
      cleanMerchant: parsed.cleanName,
      merchantKey: parsed.merchantKey,
    });
    if (localRule) {
      const cat = input.categories.find(
        (c) => c.type === input.type && (c.id === localRule.categoryId || c.name.toLowerCase() === localRule.categoryName.toLowerCase()),
      );
      if (cat) {
        return {
          id: localRule.id,
          pattern: localRule.pattern,
          categoryId: cat.id,
          categoryName: cat.name,
          necessity: localRule.necessity ?? null,
        };
      }
    }
  }

  return null;
}

/**
 * Runs the complete 6-Stage Hybrid Categorization & Bayesian Personalization Engine.
 */
export function categorizeTransactionHybrid(input: HybridCategorizationInput): HybridCategorizationResult {
  // Stage 1: Parse Indian UPI / Banking tokens safely
  const parsed = extractCounterpartyAndPaymentMethod(input.narration || input.cleanMerchant || '', input.type);
  const cleanMerchant = input.cleanMerchant?.trim() || parsed.cleanName;
  const merchantKey = normalizeMerchantKey(cleanMerchant) || parsed.merchantKey;
  const vpaHandle = parsed.vpa || extractVpaHandle(input.narration);

  const baseUnassigned = (confidence = 0, evidence: CategorizationEvidenceDTO[] = [], canonical: string | null = null): HybridCategorizationResult => ({
    categoryId: null,
    categoryName: 'Uncategorized',
    canonicalCategory: canonical,
    confidence,
    status: confidence > 0 ? 'needs_review' : 'uncategorized',
    needsConfirmation: true,
    layer: 4,
    method: 'none',
    modelVersion: SPEND_MODEL_V2.model_version,
    evidence,
    merchantKey,
    cleanMerchant,
    vpaHandle,
    suggestedNecessity: null,
    shouldPromptRuleSave: false,
  });

  if (!input.narration?.trim() && !cleanMerchant) {
    return baseUnassigned();
  }

  // Stage 2: Explicit User Merchant Rules (Priority 1)
  const matchedRule = matchNormalizedMerchantRule(input, { ...parsed, merchantKey });
  if (matchedRule) {
    return {
      categoryId: matchedRule.categoryId,
      categoryName: matchedRule.categoryName,
      canonicalCategory: normalizeCanonicalCategoryKey(matchedRule.categoryName),
      confidence: 1.0,
      status: 'confirmed',
      needsConfirmation: false,
      layer: 1,
      method: 'user_rule',
      modelVersion: SPEND_MODEL_V2.model_version,
      evidence: [
        {
          source: 'User Merchant Rule',
          detail: `Saved personal rule "${matchedRule.pattern}" → ${matchedRule.categoryName}`,
        },
      ],
      merchantKey,
      cleanMerchant,
      vpaHandle,
      suggestedNecessity: matchedRule.necessity,
      shouldPromptRuleSave: false,
    };
  }

  // Stage 4 Precomputation: Calibrated ML Global Prior (score once cleanly for both ML stage & Bayesian Dirichlet prior)
  const amountInr = input.amountPaise && input.amountPaise > 0 ? input.amountPaise / 100 : 250;
  const mlPred = scorePortableLinearHead(SPEND_MODEL_V2, `${cleanMerchant} ${input.narration}`, {
    amountInr,
    type: input.type,
    paymentMethod: input.paymentMethod ?? parsed.paymentMethod,
  });

  // Map ML top class to user's actual CategoryDTO (with strict type safety)
  const resolveMlCategory = (classIndex: number) =>
    resolveCanonicalCategoryToUserCategory(SPEND_MODEL_V2.classes[classIndex], input.categories, input.type);

  // Stage 5 Check First Against Explicit Verified History (Dirichlet Bayesian Posterior)
  // SECURITY / ML INTEGRITY: ONLY use transactions with category_verified !== false & category_id != null!
  if (input.historicalTransactions && input.historicalTransactions.length > 0 && merchantKey.length >= 3) {
    const countsByCategory = new Map<string, number>();
    let totalConfirmedWeight = 0;
    let verifiedCount = 0;

    for (const hist of input.historicalTransactions) {
      if (hist.deleted_at) continue;
      if (hist.type !== input.type || !hist.category_id) continue;
      // CRITICAL GUARD: NEVER learn from unconfirmed ML/weak-rule suggestions!
      if (hist.category_verified === false || hist.categorization_method === 'none') continue;

      const histName = hist.cleanMerchant || (hist.description ? extractCounterpartyAndPaymentMethod(hist.description, input.type).cleanName : '');
      const histKey = normalizeMerchantKey(histName);
      const histVpa = hist.description ? extractVpaHandle(hist.description) : null;
      const sameMerchant =
        (histKey && histKey === merchantKey) ||
        (vpaHandle && histVpa && vpaHandle === histVpa);
      if (!sameMerchant) continue;

      const targetCat = input.categories.find((c) => c.id === hist.category_id && c.type === input.type);
      if (!targetCat) continue;

      const weight = hist.category_verified === true || hist.categorization_method === 'user_correction' || hist.categorization_method === 'manual' ? 1.0 : 0.7;
      countsByCategory.set(targetCat.id, (countsByCategory.get(targetCat.id) ?? 0) + weight);
      totalConfirmedWeight += weight;
      if (hist.category_verified === true) verifiedCount += 1;
    }

    if (totalConfirmedWeight > 0) {
      // If user has conflicting verified history on this exact counterparty without dominance (e.g. 1 vs 1), abstain safely.
      const sortedCounts = [...countsByCategory.values()].sort((a, b) => b - a);
      const hasConflictingHistory = sortedCounts.length >= 2 && sortedCounts[0] < sortedCounts[1] * 1.5;

      // Conjugate Dirichlet prior weight alpha_0 = 0.75 centered on calibrated global ML prior
      // Keeps genuine verified single-observation corrections stronger than uncertain OOV global priors.
      const alpha0 = 0.75;
      const postScores = new Map<string, number>();

      // Seed active categories with global prior mass
      for (const c of input.categories) {
        if (c.type !== input.type) continue;
        const cCanon = normalizeCanonicalCategoryKey(c.name);
        const clsIdx = SPEND_MODEL_V2.classes.indexOf(cCanon);
        const pGlobal = clsIdx >= 0 ? mlPred.probabilities[clsIdx] : 1 / Math.max(1, input.categories.length);
        const obs = countsByCategory.get(c.id) ?? 0;
        const post = (obs + alpha0 * pGlobal) / (totalConfirmedWeight + alpha0);
        postScores.set(c.id, post);
      }

      const ranked = [...postScores.entries()].sort((a, b) => b[1] - a[1]);
      if (ranked.length > 0 && !hasConflictingHistory) {
        const [topCatId, rawPosterior] = ranked[0];
        const secondPosterior = ranked[1]?.[1] ?? 0;
        const obsCount = countsByCategory.get(topCatId) ?? 0;
        const margin = rawPosterior - secondPosterior;

        if (obsCount >= 1.5 && margin >= 0.15) {
          const matchedCat = input.categories.find((c) => c.id === topCatId)!;
          const conf = Math.min(0.95, Math.max(0.84, rawPosterior + 0.15));
          return {
            categoryId: matchedCat.id,
            categoryName: matchedCat.name,
            canonicalCategory: normalizeCanonicalCategoryKey(matchedCat.name),
            confidence: Number(conf.toFixed(3)),
            status: 'confirmed',
            needsConfirmation: false,
            layer: 1,
            method: 'user_correction',
            modelVersion: SPEND_MODEL_V2.model_version,
            evidence: [
              {
                source: 'Personal History Posterior',
                detail: `Confirmed ${Math.round(obsCount)}× by you for ${cleanMerchant} → ${matchedCat.name}`,
              },
            ],
            merchantKey,
            cleanMerchant,
            vpaHandle,
            suggestedNecessity: null,
            shouldPromptRuleSave: verifiedCount >= 2,
          };
        }

        if (obsCount >= 0.9 && verifiedCount >= 1 && margin >= 0.10) {
          const matchedCat = input.categories.find((c) => c.id === topCatId)!;
          const conf = Math.min(0.82, Math.max(0.66, rawPosterior + 0.14));
          return {
            categoryId: matchedCat.id,
            categoryName: matchedCat.name,
            canonicalCategory: normalizeCanonicalCategoryKey(matchedCat.name),
            confidence: Number(conf.toFixed(3)),
            status: 'suggested',
            needsConfirmation: true,
            layer: 1,
            method: 'user_correction',
            modelVersion: SPEND_MODEL_V2.model_version,
            evidence: [
              {
                source: 'Personal History Posterior',
                detail: `Matches your past confirmed transaction with ${cleanMerchant} → ${matchedCat.name}`,
              },
            ],
            merchantKey,
            cleanMerchant,
            vpaHandle,
            suggestedNecessity: null,
            shouldPromptRuleSave: true,
          };
        }
      }
    }
  }

  // Stage 3: High-Precision Verified Indian Merchant Catalog
  const combinedText = preprocessIndianNarration(`${cleanMerchant} ${input.narration}`).toLowerCase();
  for (const spec of CURATED_VERIFIED_CATALOG) {
    if (spec.txType && spec.txType !== input.type) continue;
    if (spec.pattern.test(combinedText)) {
      const resolved = resolveCanonicalCategoryToUserCategory(spec.canonical, input.categories, input.type);
      if (resolved) {
        return {
          categoryId: resolved.category.id,
          categoryName: resolved.category.name,
          canonicalCategory: spec.canonical,
          confidence: resolved.matchQuality === 'fallback' ? 0.91 : 0.95,
          status: 'confirmed',
          needsConfirmation: false,
          layer: 2,
          method: 'verified_merchant',
          modelVersion: SPEND_MODEL_V2.model_version,
          evidence: [
            {
              source: spec.label,
              detail:
                resolved.matchQuality === 'exact'
                  ? `Verified Indian merchant → ${resolved.category.name}`
                  : `Verified ${spec.canonical.replace('_', ' ')} merchant mapped → ${resolved.category.name}`,
            },
          ],
          merchantKey,
          cleanMerchant,
          vpaHandle,
          suggestedNecessity: spec.necessity,
          shouldPromptRuleSave: false,
        };
      }
    }
  }

  // Explicit P2P / Ambiguous Gateway Abstention Guard before trusting ML
  const isAmbiguousP2p = isLikelyP2POrAggregator(input.narration, cleanMerchant);
  const mlResolved = resolveMlCategory(mlPred.topIndex);

  // Stage 4: Calibrated Portable Global ML Classifier
  const meetsOovGate =
    mlPred.vocabHits >= SPEND_MODEL_V2.thresholds.min_vocab_hits &&
    mlPred.wordOrVpaHits >= SPEND_MODEL_V2.thresholds.min_vocab_hits;
  const meetsMargin = mlPred.margin >= SPEND_MODEL_V2.thresholds.min_margin;
  if (!isAmbiguousP2p && meetsOovGate && meetsMargin && mlResolved) {
    if (mlPred.topProb >= SPEND_MODEL_V2.thresholds.auto_assign) {
      return {
        categoryId: mlResolved.category.id,
        categoryName: mlResolved.category.name,
        canonicalCategory: SPEND_MODEL_V2.classes[mlPred.topIndex],
        confidence: Number(mlPred.topProb.toFixed(3)),
        status: 'confirmed',
        needsConfirmation: false,
        layer: 3,
        method: 'hybrid_ml',
        modelVersion: SPEND_MODEL_V2.model_version,
        evidence: [
          {
            source: 'Hybrid ML Classifier',
            detail: `Calibrated text + Indian UPI model (${Math.round(mlPred.topProb * 100)}%) → ${mlResolved.category.name}`,
          },
        ],
        merchantKey,
        cleanMerchant,
        vpaHandle,
        suggestedNecessity: null,
        shouldPromptRuleSave: false,
      };
    }

    if (mlPred.topProb >= SPEND_MODEL_V2.thresholds.suggest_review) {
      return {
        categoryId: mlResolved.category.id,
        categoryName: mlResolved.category.name,
        canonicalCategory: SPEND_MODEL_V2.classes[mlPred.topIndex],
        confidence: Number(mlPred.topProb.toFixed(3)),
        status: 'suggested',
        needsConfirmation: true,
        layer: 3,
        method: 'hybrid_ml',
        modelVersion: SPEND_MODEL_V2.model_version,
        evidence: [
          {
            source: 'Hybrid ML Suggestion (Needs review)',
            detail: `Calibrated probability ${Math.round(mlPred.topProb * 100)}% → ${mlResolved.category.name}`,
          },
        ],
        merchantKey,
        cleanMerchant,
        vpaHandle,
        suggestedNecessity: null,
        shouldPromptRuleSave: false,
      };
    }
  }

  // Fallback check: transparent weak-supervision rule signals (handles sparse short keywords like "food merchant")
  const weakSuggestion = suggestCategory(input.narration, input.categories, input.type);
  if (weakSuggestion && !isAmbiguousP2p) {
    return {
      categoryId: weakSuggestion.category.id,
      categoryName: weakSuggestion.category.name,
      canonicalCategory: normalizeCanonicalCategoryKey(weakSuggestion.category.name),
      confidence: weakSuggestion.confidence,
      status: weakSuggestion.confidence >= 0.72 ? 'suggested' : 'needs_review',
      needsConfirmation: true,
      layer: 3,
      method: 'weak_supervision',
      modelVersion: SPEND_MODEL_V2.model_version,
      evidence: weakSuggestion.evidence.map((e) => ({ source: e.source, detail: e.detail })),
      merchantKey,
      cleanMerchant,
      vpaHandle,
      suggestedNecessity: null,
      shouldPromptRuleSave: false,
    };
  }

  // Stage 6: Honest Abstention (NEVER force a weak guess into a category!)
  return baseUnassigned(
    0,
    isAmbiguousP2p
      ? [{ source: 'Abstained', detail: 'Ambiguous P2P/payment aggregator narration — left Uncategorized for review' }]
      : [],
    mlResolved ? SPEND_MODEL_V2.classes[mlPred.topIndex] : null,
  );
}
