# BankSim (`@arth/bank-simulator`)

Isolated, consent-driven banking simulation service for SpendSense (`feature/bank-simulator`).

BankSim demonstrates autonomous Account-Aggregator-style financial data acquisition with persistent PostgreSQL state, integer-paise INR ledgers, `Asia/Kolkata` calendar semantics, deterministic scenario seeding, virtual banking clock stepping, and durable webhook delivery—without accessing any real banking API or SpendSense's production database.

## Isolation Boundaries

- **Branch:** Exclusively developed on `feature/bank-simulator` during the BankSim implementation cycle.
- **Database:** Connects solely via `BANKSIM_DATABASE_URL` (`pg.Pool`). Never reads `SUPABASE_*` variables and rejects `supabase.co` / `supabase.com` database hostnames.
- **Port:** Defaults to `3003` (alongside `@arth/frontend` `:3000`, `@arth/backend` `:3001`, and `@arth/admin` `:3002`).
- **Simulator Controls:** Disabled when `NODE_ENV=production` unless `BANKSIM_SIMULATOR_ADMIN_TOKEN` is configured and verified via `x-banksim-simulator-token`.

## Workspace Commands

Run from the monorepo root:

```bash
pnpm install
pnpm build:banksim
pnpm --filter @arth/bank-simulator typecheck
pnpm test:banksim
pnpm dev:banksim
```

## Task 01–03 Endpoints

- **Health & Liveness:** `GET /`, `GET /health` (`200 OK`), `GET /ready` (`200 Ready` on live DB `SELECT 1`, `503` otherwise)
- **Customers & Accounts:**
  - `POST /api/banksim/v1/customers`, `GET /api/banksim/v1/customers/:customerId`
  - `POST /api/banksim/v1/accounts`, `GET /api/banksim/v1/accounts/:accountId`, `GET /api/banksim/v1/accounts/:accountId/balance`, `POST /api/banksim/v1/accounts/:accountId/snapshots`
- **Banking Operations & Statements:**
  - `POST /api/banksim/v1/transactions`, `POST /api/banksim/v1/transfers/internal`
  - `POST /api/banksim/v1/transactions/:transactionId/{settle,fail,reverse}`
  - `GET /api/banksim/v1/accounts/:accountId/transactions?cursor=...&limit=...`
  - `GET /api/banksim/v1/accounts/:accountId/statements?from_date=YYYY-MM-DD&to_date=YYYY-MM-DD&format=json|csv`
- **Deterministic Simulator Controls (Dev / Token-Guarded):**
  - `GET /api/banksim/v1/simulator/catalog` (lists 6 personas & 13 scenarios)
  - `GET /api/banksim/v1/simulator/clock`, `POST /api/banksim/v1/simulator/clock/{pause,resume,mode,advance}`
  - `POST /api/banksim/v1/simulator/seed-persona`, `POST /api/banksim/v1/simulator/scenarios/run`, `POST /api/banksim/v1/simulator/transactions/trigger`
  - `GET /api/banksim/v1/simulator/runs/:runId/events`

## Example Scenario Commands & Expected Behavior

Using the development CLI (`BANKSIM_DATABASE_URL` set in `bank-simulator/.env`):

```bash
# 1. List all 6 synthetic Indian personas and 13 scenarios
pnpm --filter @arth/bank-simulator sim -- catalog

# 2. Generate 90 days of salaried Indian banking history deterministically
pnpm --filter @arth/bank-simulator sim -- scenario --name three_months_history --persona SALARIED_PROFESSIONAL --seed demo-2026 --start-date 2026-01-01 --days 90
# -> Expected: seeds customer + SAVINGS + CURRENT accounts, applies 3 salary credits, rent, BESCOM, SIP,
#    quarterly savings interest, UPI daily merchants, ATM withdrawals (tagged ATM_CASH_WITHDRAWAL),
#    and reconciles 100% against double-entry journal postings.

# 3. Generate a 12-month (365-day) household financial history
pnpm --filter @arth/bank-simulator sim -- scenario --name twelve_months_history --seed household-fy26 --start-date 2026-01-01 --days 365

# 4. Advance the virtual banking clock by 1 week (executes due scheduled instructions idempotently)
pnpm --filter @arth/bank-simulator sim -- advance --weeks 1
```

## Further Documentation

- Architecture Specification: [`../docs/BANK_SIMULATOR_ARCHITECTURE.md`](../docs/BANK_SIMULATOR_ARCHITECTURE.md)
- Phased Build Plan: [`../docs/BANK_SIMULATOR_BUILD_PLAN.md`](../docs/BANK_SIMULATOR_BUILD_PLAN.md)
- Coding Agent Governance: [`./AGENTS.md`](./AGENTS.md)
