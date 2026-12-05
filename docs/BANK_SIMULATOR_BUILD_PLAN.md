# BankSim — Phased Implementation Build Plan

- **Branch:** `feature/bank-simulator` (exclusive feature development branch; never push or merge to `main` without owner PR review)
- **Service:** `bank-simulator/` (`@arth/bank-simulator`, default port `3003`)
- **Architecture Reference:** [`./BANK_SIMULATOR_ARCHITECTURE.md`](./BANK_SIMULATOR_ARCHITECTURE.md)

---

## Phase Overview

| Task / Phase | Goal | Core Deliverables | Exit Criteria |
|---|---|---|---|
| **Task 01 (Current)** | Feature Branch & Architectural Foundation | `feature/bank-simulator` branch, isolated `bank-simulator/` pnpm workspace, Fastify `/`/`/health`/`/ready`, fail-fast config validation, graceful shutdown, `0001` migration meta, architecture & build plan docs, nested `AGENTS.md` | `typecheck`, `build:banksim`, `test:banksim` pass; `/ready` fails closed (`503`) without DB; `main` untouched; pushed to `origin/feature/bank-simulator` |
| **Task 02** | Isolated PostgreSQL Schema, Customers, Accounts & Append-Only Ledger | Migrations `0002+` (`customers`, `accounts`, `postings`, `ledger_entries`), `bigint` paise math, `Asia/Kolkata` date helpers, customer/account CRUD, append-only posting API + reversal postings, cursor-based polling `GET /api/banksim/v1/accounts/:id/transactions` | ACID DB transactions verified against local PostgreSQL; zero balance drift; no `UPDATE`/`DELETE` on historical postings; immutable reversal entries pass tests |
| **Task 03** | Consent Governance & Periodic Statement Snapshots | Consent artefact issuance, scopes (`ACCOUNTS_READ`, `TRANSACTIONS_READ`, `STATEMENTS_READ`, `WEBHOOKS_SUBSCRIBE`), expiry & instant revocation, consent verification guard, `Asia/Kolkata` periodic statement generator & snapshot checksums | Revoked or expired consent tokens fail closed (`403`/`401`) across accounts/transactions/statements endpoints; deterministic monthly INR statements match ledger totals to exact paise |
| **Task 04** | Deterministic Simulation Engine & Indian Scenario Profiles | Seeded deterministic generator (`simulation/`) producing realistic Indian salary credits, UPI P2M/P2P narrations (`SWIGGY`, `ZOMATO`, `BESCOM`, `IRCTC`), UTR references, SIPs, utility mandates, credit card billing cycles, and timed reversals/anomalies | Same seed + date window generates byte-identical transaction streams and opening/closing balances; scenario CLI/API controls verified via unit & integration tests |
| **Task 05** | Durable Webhook Outbox & Retry Worker | Outbox table inside BankSim DB (`outbox_deliveries`), HMAC-SHA256 payload signing (`X-BankSim-Signature`), lease acquisition/recovery, exponential backoff retries, dead-letter queue inspection, manual redrive endpoint | Crashed/timed-out targets recover cleanly; webhook delivery succeeds once idempotently with verifiable HMAC signatures; zero silent `200` faking on failed deliveries |
| **Task 06** | SpendSense Integration Adapter (Behind Feature Flag) | Adapter implementation inside SpendSense `packages/financial-modules/src/modules/account-aggregator/` + opt-in BFF/backend ingestion route mapping UTR/`posting_id`/FNV-1a fingerprints into SpendSense (`ingestion_source = 'account_aggregator'`) | Cross-source deduplication verified against manual/statement entries without altering SpendSense `Cash`/`Online` snapshot accounting; feature flag remains gated until PR review |
| **Task 07** | Hardening, Demo Harness & PR Readiness Gate | End-to-end consent -> simulate -> webhook/cursor sync -> statement reconciliation suite, latency/failure injection tests, documentation reconciliation | Zero SpendSense regressions introduced; full monorepo verification report prepared for owner PR review targeting `main` |

---

## Dependency & Sequencing Rules

1. **Task 01 -> Task 02:** No simulation scenarios, consent issuance, or webhook workers are built before isolated database migrations, append-only ledger invariants, and cursor schemas exist in Task 02.
2. **Task 02 -> Task 03:** Consent guards must wrap persisted accounts and postings rather than in-memory stubs.
3. **SpendSense P0 Prerequisite for Task 06:** Before integrating BankSim writes into SpendSense's `public.transactions`, SpendSense migrations must restore `account_id IS NULL` isolation (`fn_account_balances` / `fn_validate_transaction_balance`) and `transaction_links` dashboard exclusion (`fn_dashboard_summary`) so simulated bank sync never distorts cash/online balances or analytics.

---

## Verification Matrix Per Phase

Every Task targeting `feature/bank-simulator` must record:
- `pnpm --filter @arth/bank-simulator typecheck`
- `pnpm build:banksim`
- `pnpm test:banksim`
- Explicit disclosure of any pre-existing failures in `@arth/backend` or `@arth/frontend` separately from BankSim results.
