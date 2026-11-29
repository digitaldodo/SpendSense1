# SpendSense Hybrid Transaction Categorization & Necessity Architecture

## Overview

SpendSense separates **Transaction Category** prediction (`Food & Dining`, `Transport`, `Housing`, `Utilities`, `Healthcare`, `Entertainment`, `Shopping`, `Education`, `Personal Care`, `Travel`, `Salary`, `Freelance`, `Investments`, etc.) from **Necessity Classification** (`essential` | `optional` | `luxury` | `null`), allowing either dimension to abstain independently (`Uncategorized` / `Not classified`) rather than fabricating low-confidence assignments.

## 6-Stage Categorization Pipeline

1. **Stage 1 — Normalization & Indian Banking / UPI Extraction** (`upi-parser.ts`, `IndianCategorizationEngine.kt`):
   - Strips currency symbols, amounts, UTR/RRN references, card masks, and bank disclaimers while preserving merchant names and VPA handles (`@ybl`, `@okaxis`, `@okhdfcbank`, `@okicici`, `@oksbi`, `@paytm`, etc.).
   - Detects ambiguous peer-to-peer (P2P) transfers and generic payment-aggregator checkouts so uncertain items abstain safely.
2. **Stage 2 — User-Specific Personal Merchant Rules** (`user-merchant-rules.ts`, `/api/v1/merchant-rules`):
   - Highest precedence (`confidence = 1.0`, `layer = 1`, `method = 'user_rule'`).
   - Scoped strictly by `user_id` + `transaction_type`, with PostgreSQL Row-Level Security (`merchant_rules` in migrations `0028` and `0041`).
3. **Stage 3 — Verified Indian Merchant Catalog + Canonical-to-User Resolver** (`hybrid-engine.ts`, `category-resolver.ts`):
   - Matches verified Indian merchants (Blinkit, Zepto, DMart, Swiggy, Zomato, BESCOM, MSEDCL, TNEB, IGL, Mahanagar Gas, HPCL/BPCL/IOCL, Apollo, PharmEasy, IRCTC, IndiGo, Bajaj Finance, Groww, etc.).
   - Resolves canonical labels cleanly against each user's actual category taxonomy (for example mapping `groceries` -> `Groceries` when present, or falling back semantically to `Food & Dining` for accounts using `fn_seed_default_categories`, while abstaining rather than bucketing internal transfers into `Other Expense`).
4. **Stage 4 — Calibrated Portable Global ML Classifier** (`SPEND_MODEL_V2` in `@arth/contracts`, `android/app/src/main/assets/spend_model_v2.json`):
   - Word unigrams/bigrams, VPA local tokens, and pruned 3-character subword n-grams (TF-IDF, boilerplate-filtered) combined with 6 structured features (`log10(amount)/5`, `is_income`, `is_upi`, `is_online`, `is_cash`, `is_oov`).
   - L2-regularized multinomial logistic regression with held-out temperature scaling (`T = 0.3491`).
   - OOV gate requires `vocabHits >= 2`, `wordOrVpaHits >= 1`, probability margin `p1 - p2 >= 0.10`, and calibrated probability thresholds (`auto_assign = 0.78`, `suggest_review = 0.58`).
5. **Stage 5 — Bayesian Confirmed-History Personalization**:
   - Uses a Dirichlet conjugate posterior over verified historical transactions sharing the normalized merchant key or VPA handle (`alpha_0 = 2.0` centered on the Stage 4 global prior):
     `P_user(c | m) = (n_{m,c} + alpha_0 * P_global(c)) / (N_m + alpha_0)`.
   - Unconfirmed rows (`category_verified === false` or `categorization_method === 'none'`) are excluded to prevent model self-reinforcement.
6. **Stage 6 — Calibrated Abstention & Review**:
   - Outputs `confirmed`, `suggested`, `needs_review`, or `uncategorized` (`category_id: null`).

## Independent Necessity Classification

`necessity-classifier.ts` evaluates:
- Strict rule: income transactions always receive `necessity = null`.
- User merchant rule override (`user_rule`).
- User-confirmed historical necessity majority (`user_confirmed_history`, excluding unverified rows).
- Independent merchant + Hinglish context rules (tiffin/mess vs gift hamper vs luxury stays) plus relative amount-scale escalation against user historical median expenses (`>= 8x` median & high ticket).
- Recurrence signals (`rent`/`emi`/`utility` -> `essential`, `subscription` -> `optional`).
- Calibrated independent necessity ML head (`necessity_model` in `SPEND_MODEL_V2`, trained with zero category labels).
- Weak category prior fallback only when no stronger independent signal fired (`StatementImport.tsx` prioritizes `necResult.necessity` over coarse category defaults).
