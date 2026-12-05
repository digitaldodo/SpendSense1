# BankSim — Nested Agent Instructions (`bank-simulator/`)

> **Canonical Repository Rules Still Apply:** Read root [`../AGENTS.md`](../AGENTS.md), [`../ANTIGRAVITY.md`](../ANTIGRAVITY.md), and [`../team/ownership.yml`](../team/ownership.yml) before making any change. All repository security boundaries, integer-paise rules, `Asia/Kolkata` date rules, and team file ownership restrictions remain strictly in effect.

This nested `AGENTS.md` governs all development inside `bank-simulator/` (`@arth/bank-simulator`).

---

## 1. Branch & Git Isolation Rules

1. **Develop exclusively on `feature/bank-simulator`** unless explicitly instructed otherwise by the repository owner.
2. **Never commit to, merge into, push to, force-push, or rewrite `main`.**
3. **Never touch unrelated team files** (`packages/contracts/`, `backend/src/app.ts`, `frontend/src/features/transactions/TransactionAppShell.tsx`, `supabase/migrations/`, `vercel.json`, `render.yaml`) during isolated BankSim phases without an integration PR approved by the Integration Lead.
4. Keep every working commit scoped solely to BankSim / its documentation unless an approved integration task spans multiple workspaces.

## 2. Database & Credential Separation Rules

1. **Independent PostgreSQL database only:** Configure and query solely via `BANKSIM_DATABASE_URL` and `pg.Pool`.
2. **Never import or use `@supabase/supabase-js` or `SUPABASE_*` environment variables** inside `bank-simulator/`.
3. **Never execute `bank-simulator/migrations/*.sql` against SpendSense's Supabase PostgreSQL instance** (`supabase/`).
4. **All BankSim schema migrations under `bank-simulator/migrations/` are strictly append-only** (`0001_...`, `0002_...`). Never edit an applied migration in place.
5. **Zero real banking credentials or production secrets:** Never store live bank logins, real account numbers, PANs, Aadhaar numbers, NPCI certificates, or real user PII in migrations, tests, seeds, or config.

## 3. Financial & Domain Invariants (Non-Negotiable)

1. **Exact Integer Paise:** Represent all money amounts as integer paise (`1 INR = 100 paise`) via PostgreSQL `BIGINT` and TypeScript `bigint`. Never use `number` / IEEE-754 floats for monetary math.
2. **Currency & Calendar:** Currency is strictly `'INR'`. Instantaneous timestamps use UTC `TIMESTAMPTZ`; value dates, statement windows, and business days evaluate in `Asia/Kolkata` (`IST`, `UTC+05:30`).
3. **Append-Only Postings:** Financial history in `bank-simulator/` is immutable. Reversals, chargebacks, and corrections must create offsetting ledger entries rather than mutating or deleting historical rows.
4. **Consent-Scoped Access:** Data endpoints added in Tasks 02+ must enforce explicit, revocable, unexpired consent scopes on every request (fail-closed `401`/`403`).
5. **Deterministic Simulation & Cursor Pagination:** Simulation generators must be explicitly seeded and reproducible; transaction endpoints must support deterministic cursor-based incremental polling and emit stable identifiers (`utr_reference`, `posting_id`) compatible with cross-source deduplication.
6. **Durable Webhooks:** Outbox rows must persist atomically alongside triggering banking events and dispatch with HMAC signatures and bounded retries.
7. **No Fabricated Success Responses:** Never return mock `200 OK` or `"ready": true` responses when database connectivity, validation, consent checks, or webhook deliveries fail. Readiness probes (`/ready`) must fail closed with HTTP `503`.

## 4. Architecture & Verification References

- Full System Design: [`../docs/BANK_SIMULATOR_ARCHITECTURE.md`](../docs/BANK_SIMULATOR_ARCHITECTURE.md)
- Phased Roadmap: [`../docs/BANK_SIMULATOR_BUILD_PLAN.md`](../docs/BANK_SIMULATOR_BUILD_PLAN.md)
- Required checks before every BankSim commit:
  - `pnpm --filter @arth/bank-simulator typecheck`
  - `pnpm build:banksim`
  - `pnpm test:banksim`
