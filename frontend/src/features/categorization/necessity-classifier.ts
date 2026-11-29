/**
 * SpendSense Dedicated Three-Level Necessity Classifier
 *
 * Implements strict 3-tier classification:
 * - 'essential': Unavoidable living expenses (rent, utilities, basic groceries, healthcare, EMIs/loans, insurance, tuition).
 * - 'optional': Quality-of-life discretionary spending (dining out, streaming, shopping, hobbies, travel, fitness memberships).
 * - 'luxury': Premium, indulgent, high-end discretionary spending (fine dining, luxury apparel, luxury travel/hotels, expensive gadgets).
 * - null: Unclassified / missing value (NOT a fourth tier!). Income transactions strictly receive null.
 *
 * Follows the 6-step decision hierarchy:
 * 1. Explicit user rule (highest priority) -> confidence 1.0
 * 2. User-confirmed previous classification for this merchant -> confidence 0.95
 * 3. Highly reliable merchant category mapping -> confidence 0.85
 * 4. Recurrence-aware prediction -> confidence 0.80
 * 5. Generic category-based heuristic -> confidence 0.65
 * 6. Unclassified (null) -> when confidence < 0.60
 */

import { SPEND_MODEL_V2, type MerchantRuleDTO, type NecessityClass, type PaymentMethod, type TransactionType } from '@arth/contracts';
export type { NecessityClass };
import { matchUserMerchantRule } from './user-merchant-rules';
import { preprocessIndianNarration } from './pipeline';
import { extractVpaHandle, isLikelyP2POrAggregator, normalizeMerchantKey } from './upi-parser';
import { scorePortableLinearHead } from './hybrid-engine';
import type { RecurringPatternResult } from './recurring-detector';

export interface NecessityClassificationResult {
  necessity: NecessityClass | null;
  confidence: number;
  source:
    | 'user_rule'
    | 'user_confirmed_history'
    | 'verified_merchant'
    | 'recurrence_prediction'
    | 'ml_model'
    | 'category_heuristic'
    | 'unclassified';
  reason: string;
}

export interface HistoricalTransactionRecord {
  transaction_date: string;
  amount_paise: number;
  type: string;
  description: string | null;
  cleanMerchant?: string;
  necessity?: NecessityClass | null;
  category_name?: string | null;
  category_verified?: boolean | null;
  deleted_at?: string | null;
}

interface CuratedMerchantNecessity {
  pattern: RegExp;
  necessity: NecessityClass;
  reason: string;
}

const VERIFIED_NECESSITY_RULES: CuratedMerchantNecessity[] = [
  // Luxury: Fine Dining, Luxury Upgrades, Indulgent Retreats & Bespoke Experiences (evaluated BEFORE everyday categories)
  {
    pattern: /\b(?:wasabi|omakase|champagne\s*brunch|single\s*malt|vintage\s*wine|business\s*class|first\s*class\s*(?:flight|upgrade|ticket)|lounge\s*(?:access\s*)?upgrade|anti[-\s]?aging\b.*\b(?:clinic|treatment|serum)|derma\s*clinic\s*luxury|botox|golf\s*(?:club|retreat|resort)|golf\b.*\bretreat|private\s*retreat|executive\b.*\bgolf|f1\s*paddock|vip\s*hospitality|italian\s*marble|chandelier|luxury\s*spa|chauffeur\s*(?:mercedes|bmw|audi)|bespoke\s*suit|tanishq|malabar\s*gold|kalyan\s*jewellers|joyalukkas|gucci|louis\s*vuitton|prada|rolex|sabyasachi|taj\s*(?:hotel|exotica|fort|mahal|palace|resort)|oberoi|marriott|leela|fine\s*dining|concierge|yacht)\b/i,
    necessity: 'luxury',
    reason: 'High-end indulgence and premium discretionary luxury',
  },
  // Daily Worker / Student Mess & Tiffin -> Essential
  {
    pattern: /\b(?:tiffin\s*mess|monthly\s*lunch\s*subscription|tiffin\s*service|dabba|mess\s*bill)\b/i,
    necessity: 'essential',
    reason: 'Regular daily meal / tiffin subsistence plan',
  },
  // Optional overrides for discretionary leisure rides, hobby skilling, supplements & decorative items (BEFORE coarse merchant/commute rules)
  {
    pattern: /\b(?:gift\s*hamper|chocolates?\b.*?\bdry\s*fruits|luxury\s*hamper|gigabit\s*plan\s*upgrade|gaming\s*plan\s*upgrade|multivitamin|whey\s*protein|protein\s*supplement|wellness\s*supplement|hobby\s*certificate|guitar\s*course|photography\s*course|decorative\s*lamp|accent\s*chair|scented\s*candle)\b/i,
    necessity: 'optional',
    reason: 'Discretionary upgrade, gifting, hobby, supplement, or decor item',
  },
  {
    pattern: /\b(?:uber|ola|rapido|cab|ride)\b.*\b(?:weekend|mall|party|club|movie|pub|date|late\s*night)\b|\b(?:weekend|late\s*night|mall)\b.*\b(?:uber|ola|rapido|cab|ride)\b/i,
    necessity: 'optional',
    reason: 'Discretionary weekend or leisure cab ride',
  },
  // Essential consumer goods even on retail platforms or neighborhood services (BEFORE generic Amazon/Flipkart optional rule)
  {
    pattern: /\b(?:infant\s*diapers|baby\s*formula|baby\s*essentials|school\s*textbook|textbook|stationery\s*store|prescription\s*(?:eye\s*)?glasses|eyeglasses|optical\s*lens|local\s*barber|haircut\s*grooming)\b/i,
    necessity: 'essential',
    reason: 'Essential infant care, academic textbook, optical, or basic grooming need',
  },
  // Essential: Groceries, Milk, Daily staples
  {
    pattern: /\b(?:r\s*s\s*dairy|dairy|milk|amul|mother\s*dairy|country\s*delight|bigbasket|blinkit|zepto|instamart|dmart|jiomart|spencer'?s|more\s*supermarket|supermarket|kirana|vegetables?|fruits?)\b/i,
    necessity: 'essential',
    reason: 'Basic groceries and daily nutritional staples',
  },
  // Essential: Healthcare, Pharmacy, Medical
  {
    pattern: /\b(?:apollo\s*pharmacy|apollo|1mg|tata\s*1mg|pharmeasy|netmeds|medplus|dr\s*lal|lal\s*pathlabs?|metropolis|diagnostic|hospital|clinic|pharmacy|dental|dentist)\b/i,
    necessity: 'essential',
    reason: 'Healthcare, medications, and clinical diagnostics',
  },
  // Essential: Utilities, Electricity, Water, Gas, Telecom
  {
    pattern: /\b(?:bescom|bses|tneb|msedcl|tata\s*power|adani\s*electricity|electricity\s*bill|water\s*board|gas\s*bill|indraprastha\s*gas|igl|mahanagar\s*gas|mgl|airtel|jio(?!\s*hotstar|hotstar)|vodafone|vi\s*bill|bsnl|act\s*fibernet|broadband|recharge)\b/i,
    necessity: 'essential',
    reason: 'Essential household utilities and telecommunications',
  },
  // Essential: Transport, Daily Commute, Fuel
  {
    pattern: /\b(?:uber|ola|rapido|irctc|metro|fastag|toll|petrol|fuel|hpcl|bpcl|iocl|indian\s*oil|shell\s*petrol)\b/i,
    necessity: 'essential',
    reason: 'Transportation and daily commute obligations',
  },
  // Essential: Rent, Housing Maintenance
  {
    pattern: /\b(?:house\s*rent|rent\s*payment|flat\s*maintenance|society\s*maintenance|landlord)\b/i,
    necessity: 'essential',
    reason: 'Housing shelter and society maintenance',
  },
  // Essential: EMIs, Loans, Insurance
  {
    pattern: /\b(?:loan\s*emi|ecs\s*emi|nach\s*emi|emi\s*(?:repayment|payment|installment)|home\s*loan|car\s*loan|personal\s*loan|bajaj\s*finance|hdfc\s*bank\s*loan|icici\s*loan|sbi\s*loan|insurance|lic|hdfc\s*life|icici\s*pru|star\s*health)\b/i,
    necessity: 'essential',
    reason: 'Financial debt service and insurance protection',
  },
  // Essential: Education & Schooling
  {
    pattern: /\b(?:school\s*fee|college\s*fee|tuition|exam\s*fee|university|udemy|coursera)\b/i,
    necessity: 'essential',
    reason: 'Formal education and vital career skilling',
  },

  // Optional: Everyday Dining, Cafes, Quick Service Restaurants (NOT luxury!)
  {
    pattern: /\b(?:zomato|swiggy|starbucks|mcdonalds?|dominos?|pizza\s*hut|kfc|burger\s*king|subway|haldirams?|barbeque\s*nation|cafe|coffee|restaurant|bikanervala|chaayos|chai\s*point)\b/i,
    necessity: 'optional',
    reason: 'Everyday dining and discretionary food delivery',
  },
  // Optional: Entertainment, Streaming & Digital Services (NOT luxury!)
  {
    pattern: /\b(?:netflix|spotify|hotstar|disney|amazon\s*prime|prime\s*video|sony\s*liv|zee5|bookmyshow|pvr|inox|cinema|theatre|gaming|steam|playstation|youtube\s*premium|apple\.com\/bill)\b/i,
    necessity: 'optional',
    reason: 'Discretionary entertainment and media subscriptions',
  },
  // Optional: E-Commerce, Apparel & Discretionary Retail
  {
    pattern: /\b(?:amazon|flipkart|myntra|meesho|nykaa|ajio|tata\s*cliq|croma|reliance\s*digital|vijay\s*sales|decathlon|ikea|zara|h&m)\b/i,
    necessity: 'optional',
    reason: 'Discretionary retail shopping and lifestyle goods',
  },
];

/**
 * Classifies the necessity of a transaction according to the authoritative 6-step hierarchy.
 */
export function classifyNecessity(params: {
  narration?: string;
  cleanMerchant?: string;
  categoryName?: string | null;
  type?: TransactionType;
  userId?: string;
  recurringPattern?: RecurringPatternResult | null;
  historicalTransactions?: readonly HistoricalTransactionRecord[];
  merchantRules?: readonly MerchantRuleDTO[];
  amountPaise?: number;
  paymentMethod?: PaymentMethod;
}): NecessityClassificationResult {
  const {
    narration,
    cleanMerchant,
    categoryName,
    type = 'expense',
    userId,
    recurringPattern,
    historicalTransactions,
    merchantRules,
    amountPaise,
    paymentMethod,
  } = params;

  // RULE 0: Income transactions strictly have NO necessity (null)
  if (type === 'income') {
    return {
      necessity: null,
      confidence: 1.0,
      source: 'unclassified',
      reason: 'Income transactions do not have necessity classification',
    };
  }

  const textToAnalyze = preprocessIndianNarration(`${cleanMerchant || ''} ${narration || ''}`).trim();
  const merchantKey = normalizeMerchantKey(cleanMerchant || narration || '');
  const vpaHandle = extractVpaHandle(narration || '');

  // -------------------------------------------------------------
  // TIER 1: Explicit User Rule (Highest Priority -> 1.0)
  // -------------------------------------------------------------
  if (merchantRules && merchantRules.length > 0 && merchantKey) {
    const matchedRemote = merchantRules.find((r) => {
      if (!r.is_enabled || r.transaction_type !== 'expense' || !r.necessity) return false;
      const rk = normalizeMerchantKey(r.merchant_key);
      return merchantKey === rk || (rk.length >= 3 && merchantKey.includes(rk));
    });
    if (matchedRemote?.necessity) {
      return {
        necessity: matchedRemote.necessity,
        confidence: 1.0,
        source: 'user_rule',
        reason: `Matched synced personal rule "${matchedRemote.merchant_key}" → ${matchedRemote.necessity}`,
      };
    }
  }

  if (userId) {
    const userRule = matchUserMerchantRule(userId, {
      rawNarration: narration,
      cleanMerchant,
      merchantKey,
    });
    if (userRule && userRule.necessity) {
      return {
        necessity: userRule.necessity,
        confidence: 1.0,
        source: 'user_rule',
        reason: `Matched user custom merchant rule: "${userRule.pattern}" -> ${userRule.necessity}`,
      };
    }
  }

  // Compute user baseline median expense for independent amount-scale awareness
  let historicalMedianPaise = 0;
  if (historicalTransactions && historicalTransactions.length >= 5) {
    const expAmounts = historicalTransactions
      .filter((t) => !t.deleted_at && t.type === 'expense' && Number(t.amount_paise) > 0)
      .map((t) => Number(t.amount_paise))
      .sort((a, b) => a - b);
    if (expAmounts.length >= 5) {
      historicalMedianPaise = expAmounts[Math.floor(expAmounts.length / 2)];
    }
  }

  // -------------------------------------------------------------
  // TIER 2: User-Confirmed Previous Classification (Bayesian Majority, excludes unverified!)
  // -------------------------------------------------------------
  if (historicalTransactions && historicalTransactions.length && (merchantKey || vpaHandle)) {
    const counts = new Map<NecessityClass, number>();
    for (const past of historicalTransactions) {
      if (past.deleted_at || past.type !== 'expense' || !past.necessity) continue;
      if (past.category_verified === false) continue;
      const pastKey = normalizeMerchantKey(past.cleanMerchant || past.description || '');
      const pastVpa = past.description ? extractVpaHandle(past.description) : null;
      if ((pastKey && pastKey === merchantKey) || (vpaHandle && pastVpa && pastVpa === vpaHandle)) {
        counts.set(past.necessity, (counts.get(past.necessity) ?? 0) + 1);
      }
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    if (ranked.length > 0 && (ranked.length === 1 || ranked[0][1] > ranked[1][1])) {
      return {
        necessity: ranked[0][0],
        confidence: 0.95,
        source: 'user_confirmed_history',
        reason: `Matches your previous confirmed classification for ${cleanMerchant || merchantKey}`,
      };
    }
  }

  // -------------------------------------------------------------
  // TIER 3: Independent Verified Merchant & Hinglish Context Rules (with amount-scale escalation)
  // -------------------------------------------------------------
  for (const rule of VERIFIED_NECESSITY_RULES) {
    if (rule.pattern.test(textToAnalyze)) {
      let nec = rule.necessity;
      let reason = rule.reason;
      if (
        nec === 'optional' &&
        typeof amountPaise === 'number' &&
        amountPaise >= 2_500_000 &&
        historicalMedianPaise > 0 &&
        amountPaise >= historicalMedianPaise * 8
      ) {
        nec = 'luxury';
        reason = `${rule.reason} (escalated to Luxury due to >=8× user median amount)`;
      }
      return {
        necessity: nec,
        confidence: 0.85,
        source: 'verified_merchant',
        reason,
      };
    }
  }

  // -------------------------------------------------------------
  // TIER 4: Recurrence-Aware Prediction (Confidence 0.80)
  // -------------------------------------------------------------
  if (recurringPattern && recurringPattern.is_recurring && recurringPattern.necessity_prediction) {
    return {
      necessity: recurringPattern.necessity_prediction,
      confidence: 0.80,
      source: 'recurrence_prediction',
      reason: `Recurring ${recurringPattern.recurrence_type} payment pattern (${recurringPattern.recurrence_interval})`,
    };
  }

  // -------------------------------------------------------------
  // TIER 4.5: Independent Calibrated Necessity ML Model (text + log(amount) + payment method, ZERO category leakage)
  // -------------------------------------------------------------
  if (!isLikelyP2POrAggregator(narration || '', cleanMerchant || '') && textToAnalyze.length > 0) {
    const necModel = SPEND_MODEL_V2.necessity_model;
    const pred = scorePortableLinearHead(necModel, textToAnalyze, {
      amountInr: amountPaise && amountPaise > 0 ? amountPaise / 100 : undefined,
      type: 'expense',
      paymentMethod,
    });
    if (
      pred.vocabHits >= 2 &&
      pred.wordOrVpaHits >= 1 &&
      pred.topProb >= necModel.threshold &&
      pred.margin >= necModel.min_margin &&
      (pred.topClass === 'essential' || pred.topClass === 'optional' || pred.topClass === 'luxury')
    ) {
      return {
        necessity: pred.topClass,
        confidence: Number(pred.topProb.toFixed(3)),
        source: 'ml_model',
        reason: `Calibrated independent necessity model (${Math.round(pred.topProb * 100)}%) from merchant, context & amount scale`,
      };
    }
  }

  // -------------------------------------------------------------
  // TIER 5: Generic Category-Based Heuristic (Fallback only -> Confidence 0.65)
  // -------------------------------------------------------------
  if (categoryName) {
    const catLower = categoryName.toLowerCase();
    if (
      catLower.includes('grocer') ||
      catLower.includes('utilit') ||
      catLower.includes('health') ||
      catLower.includes('rent') ||
      catLower.includes('emi') ||
      catLower.includes('loan') ||
      catLower.includes('insurance') ||
      catLower.includes('transport') ||
      catLower.includes('commute') ||
      catLower.includes('education') ||
      catLower.includes('bill')
    ) {
      return {
        necessity: 'essential',
        confidence: 0.65,
        source: 'category_heuristic',
        reason: `Standard essential category heuristic (${categoryName})`,
      };
    }

    if (
      catLower.includes('dining') ||
      catLower.includes('food') ||
      catLower.includes('entertainment') ||
      catLower.includes('shopping') ||
      catLower.includes('personal') ||
      catLower.includes('fitness') ||
      catLower.includes('hobby') ||
      catLower.includes('travel')
    ) {
      return {
        necessity: 'optional',
        confidence: 0.65,
        source: 'category_heuristic',
        reason: `Standard optional category heuristic (${categoryName})`,
      };
    }

    if (catLower.includes('luxury') || catLower.includes('indulgence') || catLower.includes('jewel')) {
      return {
        necessity: 'luxury',
        confidence: 0.65,
        source: 'category_heuristic',
        reason: `Standard luxury category heuristic (${categoryName})`,
      };
    }
  }

  // -------------------------------------------------------------
  // TIER 6: Unclassified (null)
  // -------------------------------------------------------------
  return {
    necessity: null,
    confidence: 0.0,
    source: 'unclassified',
    reason: 'Uncertain necessity classification; awaiting user assignment',
  };
}
