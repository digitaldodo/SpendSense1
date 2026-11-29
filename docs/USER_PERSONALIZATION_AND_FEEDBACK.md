# User Personalization, Merchant Rules & Feedback Design

## Core Principles

1. **Private by Default**: Every user's corrections and saved rules are strictly isolated by `user_id` and enforced by PostgreSQL RLS (`public.merchant_rules` in migrations `0028` and `0041`). No individual user's narrations or corrections are pooled across accounts.
2. **Never Train on Unconfirmed Suggestions**: Stage 5 (Dirichlet Bayesian history adaptation) filters out transactions with `category_verified === false` or `categorization_method === 'none'`. Only explicit user confirmations and corrections shift personal posteriors.
3. **Zero Forced Predictions**: Uncertain P2P transfers and generic payment aggregators remain `Uncategorized — needs review` (`category_id: null`) and `Not classified` (`necessity: null`) on ledger records and dashboard charts.

## Persistence Architecture

- **Supabase PostgreSQL (`public.merchant_rules`)**:
  - Stores normalized `(user_id, merchant_key, transaction_type)` unique constraints with optional `display_name`, `necessity`, `is_enabled`, and `rule_source` (`manual` | `user_confirmed` | `auto_promoted`), plus composite ownership FK `(category_id, user_id, transaction_type)` preventing mismatched types or cross-tenant references.
- **Fastify API (`/api/v1/merchant-rules`) & Next.js BFF (`/api/backend/merchant-rules`)**:
  - Authenticated CRUD routes (`GET`, `POST` idempotent upsert, `PATCH` enable/edit, `DELETE`) backed by scoped Supabase JWT clients.
- **Offline-First Client Sync (`user-merchant-rules.ts`)**:
  - Reads and writes to `localStorage` immediately so categorization works offline without latency, then synchronizes asynchronously with `/api/backend/merchant-rules` when connected.

## User Feedback Workflows

- **Transaction Ledger Inline Edit (`TransactionLedger.tsx`)**:
  - Includes an explicit opt-in checkbox (`"Use this choice for future transactions from this merchant?"`) without blocking or modal nags.
  - Persists `category_verified: true`, `categorization_method: 'user_correction'`, and optionally upserts the cross-device rule with transaction type and necessity.
- **Quick Add (`QuickAddModal.tsx`)**:
  - Surfaces calibrated Stage 1–5 suggestions with human-readable evidence reasons and optional `"Remember"` rule saving.
- **Categories & Rules Settings (`CategoryManager.tsx`)**:
  - Exposes a collapsible **Personal Merchant Rules** section where users can inspect saved rules, toggle them between Enabled and Disabled, or delete them.
