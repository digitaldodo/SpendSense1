# BankSim (`@arth/bank-simulator`)

Isolated, consent-driven banking simulation service for SpendSense (`feature/bank-simulator`).

BankSim demonstrates autonomous Account-Aggregator-style financial data acquisition with persistent PostgreSQL state, integer-paise INR ledgers, `Asia/Kolkata` calendar semantics, deterministic scenario seeding, cursor-based incremental polling, and durable webhook delivery—without accessing any real banking API or SpendSense's production database.

## Isolation Boundaries

- **Branch:** Exclusively developed on `feature/bank-simulator` during the BankSim implementation cycle.
- **Database:** Connects solely via `BANKSIM_DATABASE_URL` (`pg.Pool`). Never reads `SUPABASE_*` variables and rejects `supabase.co` / `supabase.com` database hostnames.
- **Port:** Defaults to `3003` (alongside `@arth/frontend` `:3000`, `@arth/backend` `:3001`, and `@arth/admin` `:3002`).

## Workspace Commands

Run from the monorepo root:

```bash
pnpm install
pnpm build:banksim
pnpm --filter @arth/bank-simulator typecheck
pnpm test:banksim
pnpm dev:banksim
```

## Task 01 Endpoints

- `GET /` — Service identity and registered module scaffold metadata (`200 OK`)
- `GET /health` — Process liveness check (`200 OK`)
- `GET /ready` — Honest PostgreSQL readiness probe (`200 Ready` when `SELECT 1` succeeds; `503 Not Ready` when unconfigured or unreachable — never fabricated)

## Further Documentation

- Architecture Specification: [`../docs/BANK_SIMULATOR_ARCHITECTURE.md`](../docs/BANK_SIMULATOR_ARCHITECTURE.md)
- Phased Build Plan: [`../docs/BANK_SIMULATOR_BUILD_PLAN.md`](../docs/BANK_SIMULATOR_BUILD_PLAN.md)
- Coding Agent Governance: [`./AGENTS.md`](./AGENTS.md)
