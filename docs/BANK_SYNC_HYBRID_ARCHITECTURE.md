# BankSync Hybrid Synchronization Architecture (Task 07)

SpendSense combines signed real-time webhooks with autonomous cursor-based incremental polling over a unified canonical synchronization pipeline (`BankSyncService` + `BankSyncPollingWorker`).

> **Core Invariant:** Webhooks act strictly as **wake-up notifications**, never as a direct transaction ingestion path. All financial records enter `public.transactions` through `BankSyncService.executeClaimedJob()` fetching authoritative data from the provider API.

---

## 1. End-to-End Hybrid Synchronization Sequence

```mermaid
sequenceDiagram
  autonumber
  participant BS as BankSim Ledger & Outbox
  participant WH as BankSim WebhookDeliveryWorker
  participant RX as SpendSense Receiver<br/>POST /api/v1/bank-sync/webhooks/banksim
  participant DB as SpendSense PG<br/>bank_webhook_inbox & bank_sync_jobs
  participant WK as BankSyncPollingWorker

  BS->>BS: Book transaction + write outbox delivery row (same DB TX)
  WH->>BS: Claim pending delivery with lease
  WH->>RX: POST raw JSON + X-BankSim-* HMAC-SHA256 headers
  RX->>RX: Check 64 KiB body limit + rate limit + timestamp window (-300s / +60s)
  RX->>DB: Resolve connection & encrypted secret by consent_id (never payload user_id)
  RX->>RX: Verify timing-safe HMAC over "<ts>.<event_id>.<event_type>.<rawBody>"
  RX->>DB: fn_banksync_accept_webhook_event() -> inbox + coalesced/dirty job state
  RX-->>WH: 202 Accepted (or 200 Duplicate)
  RX->>WK: worker.nudge() (wakes worker immediately)
  WK->>DB: fn_banksync_claim_next_jobs() (at most 1 RUNNING per connection)
  WK->>BS: GET /v1/accounts/:id/transactions?cursor=... (canonical incremental sync)
  WK->>DB: Normalize, categorize, reconcile, commit ledger batch, advance cursor atomically
  WK->>DB: fn_banksync_complete_job() -> mark inbox DISPATCHED; re-enqueue if dirty
```

---

## 2. Failure & Race Recovery Flows

```mermaid
flowchart TD
  Start[Financial Change in BankSim] --> Deliver{Webhook Delivered?}

  Deliver -->|Yes, Valid HMAC| Inbox[Persist to bank_webhook_inbox<br/>UNIQUE provider_id, event_id]
  Inbox -->|Duplicate Event| DupAck[Return 200 Duplicate<br/>0 new jobs or txns]
  Inbox -->|New Event| CheckJob{Active Job on Connection?}

  CheckJob -->|None| EnqueueNew[Insert PENDING WEBHOOK_TRIGGERED job<br/>+ nudge worker]
  CheckJob -->|PENDING exists| Coalesce[Keep single PENDING row<br/>uq_bank_sync_one_pending_per_conn]
  CheckJob -->|RUNNING in flight| MarkDirty[Set dirty_sync_pending = TRUE<br/>uq_bank_sync_one_active_running_per_conn]

  Deliver -->|No: Downtime / Exhausted Retries / Disabled| PollFallback[Periodic Polling<br/>fn_banksync_enqueue_due_polls]
  PollFallback --> ClaimLease[fn_banksync_claim_next_jobs<br/>with recoverable lease]
  EnqueueNew --> ClaimLease
  Coalesce --> ClaimLease

  MarkDirty --> FinishRunning[Running Job Completes]
  FinishRunning -->|dirty_sync_pending = TRUE| ReEnqueue[Clear dirty flag & enqueue<br/>immediate WEBHOOK_TRIGGERED job]
  ReEnqueue --> ClaimLease

  ClaimLease --> CrashCheck{Worker Crashes Mid-Job?}
  CrashCheck -->|Lease Expires| PeerReclaim[Peer worker reclaims expired RUNNING lease<br/>Idempotent cursor + bank_external_transactions]
  CrashCheck -->|Success| Done[Cursor advanced + Ledger reconciled]
```

---

## 3. Coordination & Security Controls

1. **Raw-Body Verification (`backend/src/modules/bank-sync/bank-sync.webhook.ts`)**:
   - Encapsulated Fastify JSON buffer parser (`bodyLimit: 65_536` bytes) captures untouched request bytes before parsing.
   - Verifies HMAC-SHA256 in constant time (`crypto.timingSafeEqual`) over `${timestamp}.${event_id}.${event_type}.${rawBodyUtf8}` using `bank_connections.webhook_secret_enc` decrypted at verification time.
   - Enforces replay timestamp bounds (`-300s` max age, `+60s` max future skew), `simulated: true`, header-to-body equality, and sliding-window rate limiting (`429 Retry-After`).
   - Ignores any `user_id` field supplied in the JSON payload; ownership is resolved strictly from `(provider_id, consent_id)` in PostgreSQL.

2. **Durable Event Inbox (`supabase/migrations/0044_bank_sync_webhooks_and_coordination.sql`)**:
   - `public.bank_webhook_inbox` enforces `UNIQUE (provider_id, event_id)` with RLS (`user_id = auth.uid()`).
   - Authenticated users never gain SELECT access to `credentials_enc` or `webhook_secret_enc`.

3. **Strict Per-Connection Locking & Coalescing**:
   - `uq_bank_sync_one_active_running_per_conn` prevents two workers from mutating the same connection concurrently.
   - `uq_bank_sync_one_pending_per_conn` coalesces burst webhooks into a single queued `PENDING` job.
   - `dirty_sync_pending` guarantees any webhook arriving mid-sync triggers one immediate follow-up incremental pull when the in-flight job completes.

---

## 4. Observability & Admin Isolation

| Endpoint | Authorization | Purpose | Exposed Data Boundaries |
| --- | --- | --- | --- |
| `GET /api/v1/bank-sync/status` | User JWT (`app.verifyAuth`, user-scoped) | Per-user connection health, recent jobs, inbox events | Exposes `last_webhook_received_at`, `last_attempted_sync_at`, `last_synced_at`, `consent_expires_at`, `pending_reconciliation_count`, `last_error_category`. Never exposes secrets or raw tokens. |
| `GET /api/v1/bank-sync/telemetry` | `x-banksync-scheduler-token` | Fleet-wide operational health aggregates | Aggregate counts only (`connections_total`, `webhooks_active`, `jobs_pending`, `jobs_running`, `jobs_failed_24h`, `jobs_succeeded_24h`, `webhook_events_received_24h`, `reconciliation_pending_total`). Zero PII, zero transaction amounts, zero notes, zero categories, zero secrets. |

---

## 5. Configuration & Operations

Configure the following environment variables in `backend/.env` when running SpendSense against BankSim locally:

- `BANKSYNC_ENABLED=true`
- `BANKSYNC_BANKSIM_ENABLED=true`
- `BANKSYNC_WEBHOOK_RECEIVER_URL=http://127.0.0.1:3001/api/v1/bank-sync/webhooks/banksim`
- `BANKSYNC_WEBHOOK_RATE_LIMIT_MAX=120`
- `BANKSYNC_WEBHOOK_RATE_LIMIT_WINDOW_MS=60000`
- `BANKSYNC_SCHEDULER_TOKEN=<ops-shared-secret>`

Measured end-to-end PostgreSQL 18.7 benchmark results (`backend/tests/postgres-bank-sync-hybrid.integration.test.ts`):
- **Live Webhook-to-Ledger Latency:** `220 ms` (BankSim outbox -> signed HTTP webhook -> SpendSense inbox -> worker nudge -> BankSim cursor pull -> SpendSense PostgreSQL commit)
- **Polling Fallback Recovery Latency:** `93 ms` (due poll enqueue -> cursor pull -> SpendSense PostgreSQL commit)
