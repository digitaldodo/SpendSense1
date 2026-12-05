# BankSim (`@arth/bank-simulator`) — Architecture Specification

- **Status:** Task 01 Foundation (feature branch `feature/bank-simulator`)
- **Workspace:** `bank-simulator/` (`@arth/bank-simulator`, HTTP port `3003`)
- **Owner / Integration Context:** SpendSense / legacy `arth-monorepo`

---

## 1. Purpose & Problem Statement

BankSim is a **standalone, consent-driven banking simulation service** embedded as an isolated workspace inside `SpendSense1`. Its purpose is to demonstrate autonomous Account-Aggregator-style financial data acquisition (account discovery, incremental posting feeds, periodic statements, and push webhooks) end to end without requiring live Indian FIU licenses, private bank APIs, or real customer banking credentials.

By modeling real-world banking invariants—append-only postings, monotonic cursors, signed revocable consents, durable webhook delivery, exact integer-paise `INR` arithmetic, and `Asia/Kolkata` business dates—BankSim lets SpendSense exercise realistic bank-sync ingestion, multi-account transfer reconciliation, and cross-source deduplication safely in development and CI.

---

## 2. Isolation Boundaries & Non-Negotiable Requirements

Every engineer and coding agent working on BankSim must uphold these **15 non-negotiable invariants**:

1. **Exact Integer-Paise Financial Arithmetic:** Store and compute every monetary value strictly in integer paise (`1 INR = 100 paise`) using PostgreSQL `BIGINT` and TypeScript `bigint` (matching `@arth/contracts` `money.ts`). Floating-point numbers are strictly forbidden for balances, postings, limits, or totals.
2. **`INR` Currency Only:** All synthetic accounts, ledger postings, and statements operate strictly in `'INR'` (`CHAR(3)` check constraints in PostgreSQL and config validation).
3. **`Asia/Kolkata` Financial Calendar Semantics:** Instantaneous timestamps are stored in UTC (`TIMESTAMPTZ`), while banking value dates, billing periods, and daily statement cutoffs resolve deterministically in `Asia/Kolkata` (`IST`, `UTC+05:30`).
4. **Persistent Banking Records:** Core accounts, postings, balances, consents, simulation checkpoints, and webhook outbox records live in BankSim's own PostgreSQL database—not volatile in-memory maps for production simulation flows.
5. **Append-Only Financial Posting History:** Historical ledger entries are immutable. Refunds, chargebacks, and disputed entries must be appended as offsetting credit/debit postings referencing the prior posting ID—never via `DELETE` or in-place `UPDATE` of amount/direction.
6. **Consent-Scoped Data Access:** Every downstream read endpoint (`/accounts`, `/transactions`, `/statements`, webhook subscriptions) requires a valid, unrevoked, unexpired consent artefact authorizing that customer, account set, date window, and scope (`ACCOUNTS_READ`, `TRANSACTIONS_READ`, `STATEMENTS_READ`, `WEBHOOKS_SUBSCRIBE`).
7. **Deterministic Simulation:** Scenario generation uses explicit string seeds and deterministic PRNG rules so any transaction stream (salary credits, UPI merchant debits, utility mandates, credit card settlements, reversals) is 100% reproducible for tests and demos.
8. **Durable Webhook Delivery:** State transitions (`posting.created`, `statement.ready`, `consent.revoked`) enqueue persistent rows into BankSim's own outbox table inside the same PostgreSQL transaction as the banking write, dispatched asynchronously with HMAC-SHA256 signatures (`X-BankSim-Signature`), exponential backoff, lease recovery, and dead-letter visibility.
9. **Cursor-Based Incremental Polling:** Transaction feed endpoints return opaque monotonic cursors ordered deterministically by `(posted_sequence, posting_id)` so SpendSense workers never drop or duplicate boundary transactions during paginated syncs.
10. **Cross-Source Transaction Deduplication:** BankSim emits stable upstream banking identifiers (`posting_id`, `utr_reference`, `external_account_id`) designed to feed SpendSense's 4-tier reconciliation (`statement_reference` match, `transaction_id`, FNV-1a `computeSourceFingerprint`, fuzzy fallback) and `account_id` + `statement_reference` uniqueness without overwriting user-curated categories or necessities.
11. **Complete Separation of Simulated and Real Financial Data:** BankSim connects exclusively via `BANKSIM_DATABASE_URL` (`pg.Pool`), reads only `BANKSIM_*` secrets, rejects `supabase.co` / `supabase.com` hostnames in config validation, and exposes its own independent HTTP/auth boundary.
12. **No Real Banking Credentials:** Never store or transmit real bank account numbers, IFSC credentials, NPCI production keys, live PAN/Aadhaar numbers, or real customer PII.
13. **No Production Database Migrations or Deployments:** Never add migrations under `supabase/migrations/`, modify `vercel.json` / `render.yaml` production targets, or deploy BankSim against production SpendSense hosts during feature development.
14. **No Fabricated Success Responses:** BankSim fails closed. `GET /ready` returns `503 Service Unavailable` when `BANKSIM_DATABASE_URL` is absent or `SELECT 1` fails. Never return synthetic `200 OK` payloads when downstream storage, consent validation, or webhook delivery fails.
15. **Exclusive Development on `feature/bank-simulator`:** Never commit to, merge into, push to, or rewrite `main`.

---

## 3. High-Level System Architecture

```mermaid
flowchart LR
  subgraph BankSim["BankSim Standalone Service (:3003)"]
    API["Fastify 5 REST API\n(Health, Consent, Accounts, Txns,\nStatements, Simulation, Webhooks)"]
    Worker["BankSim Webhook Outbox Dispatcher\n(HMAC-SHA256 + Lease Recovery)"]
    DB[("Isolated BankSim PostgreSQL\n0001+ Migrations (BIGINT Paise,\nAppend-Only Postings, Outbox)")]
  end

  subgraph SpendSense["SpendSense Consumer (@arth/*) — Future Integration Phase"]
    Connector["SpendSense Connector Module\n(packages/financial-modules/account-aggregator\n+ backend ingestion routes)"]
    Reconcile["Deduplication & Reconciliation\n(statement_reference / FNV-1a / account_id)"]
    Cat["SpendSense Hybrid ML + Necessity\n(SPEND_MODEL_V2 stays strictly client/backend side)"]
    SupaPG[("SpendSense Supabase PostgreSQL\n(RLS Enforced, ingestion_source='account_aggregator')")]
  end

  API <-->|"BANKSIM_DATABASE_URL (pg.Pool)"| DB
  Worker <-->|"Poll Pending Deliveries"| DB
  Connector -->|"Consent-Scoped Bearer Token\nCursor Polling GET /transactions"| API
  Worker -.->|"HTTPS POST + X-BankSim-Signature"| Connector
  Connector --> Reconcile --> Cat --> SupaPG
```

### Architectural Separation Principles

- **BankSim is the upstream institution boundary:** It knows synthetic customers, balances, accounts, UTR references, raw Indian UPI/NEFT/IMPS narrations, and consent grants. It intentionally performs **zero** SpendSense expense categorization or necessity labeling.
- **SpendSense stays authoritative over user personal finance state:** SpendSense's BFF/backend validates incoming events, executes deduplication against manual/OCR-imported entries, links internal cross-account transfers (`transaction_links`), and runs SpendSense's own hybrid categorization & necessity engines.

---

## 3A. Task 02–04 Authorization, Consent & Change-Feed Cursor Architecture

### OAuth2 / PKCE Read-Only Consent Flow

1. **Client Provisioning (`/api/banksim/v1/simulator/clients`):** Registered consumers (such as `spendsense-sandbox`) are provisioned under guarded simulator controls with `scryptSync` secret hashes, allowlisted `redirect_uris`, and database-enforced `can_initiate_payments = FALSE` plus `allowed_scopes <@ ['accounts:read', 'balances:read', 'transactions:read', 'statements:read']`.
2. **Consent Request (`POST /v1/consents`):** Authenticated client supplies `customer_id`, `account_ids`, `scopes`, `[data_from_date, data_to_date]`, `expires_in_seconds`, and PKCE `S256` `code_challenge`. BankSim verifies every `account_id` belongs to `customer_id` (`ACCOUNT_OWNERSHIP_VIOLATION` otherwise) and issues `PENDING_AUTHORIZATION`.
3. **Customer Approval (`POST /v1/consents/:consentId/authorize`):** Synthetic customer confirms approval (optionally narrowing accounts), transitioning `PENDING_AUTHORIZATION -> ACTIVE` and minting a 120s single-use authorization code bound to `redirect_uri`, `state`, and `code_challenge`.
4. **Short-Lived `jose` JWT + Rotating Refresh Token (`POST /v1/oauth/token`):** Exchanges PKCE `code_verifier` (`S256`) for a `15m` (`900s`) `HS256` JWT (`iss: 'spendsense-banksim-sandbox'`, `aud: 'banksim-external-v1'`) and a rotating single-use refresh token. Replaying a consumed authorization code or rotated refresh token immediately revokes the refresh token family.
5. **Live Consent & Scope Enforcement (`/v1/accounts*`):** Every request checks JWT signature/claims **and** live PostgreSQL `consents` status (`ACTIVE`, unrevoked, unexpired), scope membership, account membership, and `[data_from_date, data_to_date]` bounds. `DELETE /v1/consents/:consentId` takes effect instantaneously.

### Monotonic Change-Feed Cursor (`transaction_change_feed`)

Instead of paginating on `transaction_date` or `created_at` timestamps (which drop same-millisecond concurrent inserts, late backdated arrivals, and later `PENDING -> BOOKED` or `BOOKED -> REVERSED` state updates), PostgreSQL trigger `trg_bank_transactions_emit_change_feed` appends an immutable row to `transaction_change_feed(change_seq)` on every `INSERT` and `UPDATE OF status`. External polling (`GET /v1/accounts/:accountId/transactions`) reads sequentially by `change_seq > cursor` and returns `{ items, next_cursor, has_more, sync_watermark }`.

### API Security & Sandbox Boundary

- **Rate Limiting & Payload Bounds:** `/v1/*` enforces sliding-window rate limiting (`429 RATE_LIMIT_EXCEEDED` + `Retry-After` / `X-RateLimit-*`) and `64 KiB` JSON `bodyLimit`.
- **Sanitized Logging & Explicit Sandbox Identity:** Pino redacts authorization headers, client secrets, refresh tokens, and PKCE verifiers; every response emits `X-Request-Id`, `X-BankSim-Environment: sandbox`, and `X-BankSim-Simulated-Data: true`.
- Full API reference and examples: [`./BANK_SIMULATOR_API.md`](./BANK_SIMULATOR_API.md) (live OpenAPI 3.1 JSON served at `GET /v1/openapi.json`).

---

## 4. Workspace Structure (`bank-simulator/`)

```text
bank-simulator/
├── AGENTS.md                  # Nested feature governance preserving root ANTIGRAVITY.md/team rules
├── README.md                  # Service quickstart & isolation boundaries
├── .env.example               # Placeholder-only env template (port 3003, isolated DB/secrets)
├── package.json               # @arth/bank-simulator workspace scripts & dependencies
├── tsconfig.json              # Strict TypeScript ES2022 / NodeNext config
├── migrations/
│   └── 0001_init_banksim_meta.sql   # Isolated append-only schema tracking ledger
├── tests/
│   ├── config.test.ts         # Env validation, port 3003, Supabase host rejection checks
│   └── health.test.ts         # Fastify .inject() tests for /, /health, /ready (200 & 503) & redaction
└── src/
    ├── app.ts                 # Fastify 5 application factory with CORS, health, readiness, pool cleanup
    ├── server.ts              # Process entrypoint with SIGINT/SIGTERM graceful shutdown
    ├── config/index.ts        # Fail-fast env validation (BANKSIM_* only, Asia/Kolkata, INR)
    ├── database/
    │   ├── pool.ts            # pg.Pool factory + honest SELECT 1 check + URI credential redaction
    │   └── migrate.ts         # Ordered SQL migration file resolver
    └── modules/               # Modular bounded domains
        ├── index.ts
        ├── customers/         # Synthetic customers CRUD
        ├── accounts/          # Accounts, product semantics, balance reconciliation
        ├── transactions/      # Double-entry ledger, holds, reversals & cursor change feed
        ├── statements/        # Reconciled INR JSON/CSV statements & statement.available publisher
        ├── simulation/        # Seeded PRNG, personas, scenarios & virtual clock
        ├── consent/           # Consent artefacts, OAuth2/PKCE & short-lived HS256 JWTs
        └── webhooks/          # Transactional outbox, HMAC-SHA256 signing, SSRF checks & lease worker
```

---

## 5. SpendSense Codebase Integration Points & Verified Risks

Exploratory analysis of `SpendSense1` identified concrete integration touchpoints and pre-existing technical debt that subsequent BankSim tasks must account for before connecting SpendSense consumers:

| Area | Verified Repository Fact | Integration Implication / Risk for BankSim |
|---|---|---|
| **Ingestion Provenance Enum** | `supabase/migrations/0036_*` already permits `ingestion_source = 'account_aggregator'` in `public.transactions` and `@arth/contracts/src/transactions.ts`. | BankSim-synced transactions can map cleanly to `ingestion_source: 'account_aggregator'` without needing new enum values in SpendSense. |
| **Account & Batch Schema (`0028`–`0031`)** | `financial_accounts` (`account_type IN ('bank','credit_card',...)`), `statement_import_batches`, `transaction_links` (`transfer_pair`, `card_settlement`), and `account_movements` already exist in Supabase. | BankSim accounts map cleanly onto `financial_accounts`; cross-account settlements use `confirm_transaction_reconciliation` RPC (`0031`). |
| **Account Aggregator Scaffold** | `packages/financial-modules/src/modules/account-aggregator/` exists with disabled feature flag `financialModuleFlags.accountAggregator = false` (`shared/feature-flags.ts`). | SpendSense's future BankSim client connector fits naturally behind this hexagonal port once approved for integration. |
| **CRITICAL DB Regression (`0038` / `0039`)** | Migrations `0038` & `0039` dropped `AND account_id IS NULL` from `fn_account_balances()` and `fn_validate_transaction_balance()`, and downgraded trigger execution to `SECURITY INVOKER` without `FOR UPDATE`. | **High Risk:** Until SpendSense restores `account_id IS NULL` scoping via a new migration (`0042+`), inserting account-linked BankSim transactions directly into `public.transactions` would pollute consolidated Cash/Online liquidity pools! |
| **CRITICAL Analytics Regression (`0037` / `0041`)** | `fn_dashboard_summary()` in `0037` & `0041` omitted `0031`'s `NOT EXISTS (... transaction_links WHERE status='confirmed' ...)` exclusion. | **High Risk:** Confirmed bank-to-bank or card settlement pairs would double-count in SpendSense dashboard totals unless `0042+` restores the link filter. |
| **Unregistered Financial/Tax Routes** | `backend/src/modules/tax/tax.routes.ts` (containing `/api/v1/financial/{accounts,transaction-links,import-batches}`) is NOT registered in `backend/src/app.ts`. | SpendSense backend account/reconciliation endpoints currently return `404` on Fastify; BankSim consumer wiring in `@arth/backend` must respect `team/development-workflow.md` (`tax.routes.ts` split). |
| **Broken Transaction BFF Fallback** | `frontend/src/app/api/backend/transactions/route.ts:105,164` reads `body.amount_paise` instead of parsing `body.amount`. | Server-to-server ingestion workers calling SpendSense should target Fastify `/api/v1/*` directly (or dedicated validated ingestion handlers), never relying on the broken Next.js fallback. |
| **Cross-Source Deduplication** | `frontend/src/features/imports/historical-reconciliation.ts` implements 4-tier matching (`statement_reference`, `id`, FNV-1a `computeSourceFingerprint`, fuzzy aliases). | BankSim must supply stable `utr_reference` / `posting_id` strings so manual/OCR imports and autonomous BankSim polling deduplicate 1-to-1 cleanly. |
| **Pre-Existing Local Check Baseline** | `pnpm test:backend` currently fails `1/250` (`backend/tests/database-schema-audit.test.ts:65` LF vs Windows CRLF on `0028`); `pnpm lint` fails `1` error (`DashboardSegmentTransactions.tsx:46`). | Always run `pnpm test:banksim`, `pnpm build:banksim`, and `@arth/bank-simulator` `typecheck` independently, and report pre-existing SpendSense failures separately. |
| **CI / Production Deploy Safety** | `render.yaml` (`branch: main`), `.github/workflows/supabase-config.yml` (`branches: [main]`), and `android-release.yml` (`branches: [main]`) only deploy/trigger on `main`. `vercel.json` builds only `@arth/contracts` and `@arth/frontend`. | Developing BankSim on `feature/bank-simulator` inside `bank-simulator/` triggers zero production deployments on Render, Supabase, or Android Releases. |
