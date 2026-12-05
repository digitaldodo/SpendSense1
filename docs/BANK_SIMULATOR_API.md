# BankSim External Banking & Consent API Reference (`/v1/*`)

> **Environment Guarantee:** BankSim exclusively serves **synthetic, simulated Indian sandbox banking data**. All endpoints emit `X-BankSim-Environment: sandbox` and `X-BankSim-Simulated-Data: true`, require zero real banking credentials, and never permit payment initiation.

- **OpenAPI 3.1 Specification:** `GET /v1/openapi.json`
- **Monetary Values:** Strictly serialized as decimal integer strings in paise (`1 INR = 100 paise`, e.g., `"6500000"` = ₹65,000.00).
- **Dates & Currency:** Business dates in `Asia/Kolkata` (`YYYY-MM-DD`); currency `'INR'`.

---

## Endpoint Summary

| Method & Path | Auth / Scope | Purpose |
|---|---|---|
| `GET /health` | Public | Process liveness (`200 OK`) |
| `GET /ready` | Public | Real PostgreSQL `SELECT 1` readiness (`200 Ready` or fail-closed `503`) |
| `GET /v1/openapi.json` | Public | OpenAPI 3.1 specification JSON |
| `POST /v1/consents` | Client ID + Secret | Create read-only consent request (`PENDING_AUTHORIZATION`) |
| `POST /v1/consents/:consentId/authorize` | Synthetic Customer | Approve/reject consent & obtain PKCE authorization code |
| `POST /v1/oauth/token` | Client ID + Secret | Exchange PKCE `authorization_code` or rotate `refresh_token` |
| `GET /v1/consents/:consentId` | Client Creds or Consent JWT | Inspect consent metadata & status |
| `DELETE /v1/consents/:consentId` | Client Creds or Consent JWT | Immediately revoke consent & refresh tokens |
| `GET /v1/accounts` | Bearer JWT (`accounts:read`) | List masked accounts authorized on this consent |
| `GET /v1/accounts/:accountId` | Bearer JWT (`accounts:read`) | Get masked metadata for one authorized account |
| `GET /v1/accounts/:accountId/balance` | Bearer JWT (`balances:read`) | Get reconciled integer-paise balance & pending holds |
| `GET /v1/accounts/:accountId/transactions` | Bearer JWT (`transactions:read`) | Incremental monotonic change-feed cursor sync |
| `GET /v1/accounts/:accountId/statement` | Bearer JWT (`statements:read`) | Date-range JSON or CSV statement (`opening + credits - debits = closing`) |

---

## Example End-to-End Consent & Incremental Sync Requests

### 1. Request Read-Only Consent (`POST /v1/consents`)

```http
POST /v1/consents HTTP/1.1
Content-Type: application/json
x-banksim-client-id: spendsense-sandbox
x-banksim-client-secret: <client-secret>

{
  "customer_id": "019a0000-0000-7000-8000-000000000010",
  "account_ids": ["019a0000-0000-7000-8000-000000000020"],
  "scopes": ["accounts:read", "balances:read", "transactions:read", "statements:read"],
  "data_from_date": "2026-01-01",
  "data_to_date": "2026-12-31",
  "expires_in_seconds": 86400,
  "redirect_uri": "http://localhost:3000/callback/banksim",
  "state": "nonce-state-xyz-1234",
  "code_challenge": "<BASE64URL(SHA256(code_verifier))>",
  "code_challenge_method": "S256"
}
```

### 2. Customer Authorizes Consent (`POST /v1/consents/:consentId/authorize`)

```json
{
  "customer_id": "019a0000-0000-7000-8000-000000000010",
  "decision": "APPROVE"
}
```
Response (`200 OK`):
```json
{
  "simulated": true,
  "consent": { "id": "...", "status": "ACTIVE" },
  "authorization_code": "<one-time-code>",
  "state": "nonce-state-xyz-1234",
  "redirect_to": "http://localhost:3000/callback/banksim?code=...&state=nonce-state-xyz-1234"
}
```

### 3. Exchange Code for Short-Lived JWT & Rotating Refresh Token (`POST /v1/oauth/token`)

```json
{
  "grant_type": "authorization_code",
  "code": "<one-time-code>",
  "redirect_uri": "http://localhost:3000/callback/banksim",
  "code_verifier": "<original-pkce-verifier>"
}
```

### 4. Incremental Cursor Polling (`GET /v1/accounts/:accountId/transactions?limit=50`)

Response (`200 OK`):
```json
{
  "simulated": true,
  "service": "bank-simulator",
  "request_id": "019a...",
  "consent_id": "019a...",
  "account_id": "019a...",
  "items": [
    {
      "change_seq": "14",
      "change_type": "CREATED_BOOKED",
      "status_at_change": "BOOKED",
      "transaction": {
        "id": "019a...",
        "operation_type": "UPI_DEBIT",
        "direction": "DEBIT",
        "amount_paise": "45050",
        "amount_inr": "450.50",
        "currency": "INR",
        "status": "BOOKED",
        "narration": "UPI/DR/SWIGGY@axisbank",
        "reference_value": "BSIMUPI20261205...",
        "value_date": "2026-12-05"
      }
    }
  ],
  "next_cursor": "eyJ2IjoxLC...",
  "has_more": true,
  "sync_watermark": "14",
  "from_date": "2026-01-01",
  "to_date": "2026-12-31"
}
```

### 5. Immediate Consent Revocation (`DELETE /v1/consents/:consentId`)

Revokes the consent and all issued refresh tokens atomically; subsequent API calls with existing short-lived JWTs immediately fail closed with `403 CONSENT_REVOKED`.

---

## 7. Webhooks & Event-Driven Delivery (`/v1/webhooks/*`)

All webhook subscription endpoints require `x-banksim-client-id` + `x-banksim-client-secret`, verify client ownership over the bound `consent_id`, enforce required read-only consent scopes per event type, and reject non-HTTPS (outside `localhost`/`127.0.0.1` in dev/test), private/link-local/metadata IPs, and non-allowlisted callback URLs (`BANKSIM_WEBHOOK_ALLOWLIST`).

### 7.1 Supported Financial Domain Events (`schema_version: "1.0"`)

| Event Type | Trigger Source | Required Consent Scope | Metadata Minimized? |
|---|---|---|---|
| `transaction.booked` | Booked debit/credit, settlement, or compensating reversal | `transactions:read` | Yes (IDs, type, rail, `value_date`, `INR`; no PII/narration/balances) |
| `transaction.updated` | `PENDING` creation & transaction state transitions | `transactions:read` | Yes |
| `transaction.failed` | Failed transaction | `transactions:read` | Yes |
| `transaction.reversed` | Original transaction transitioned to `REVERSED` | `transactions:read` | Yes |
| `refund.booked` | Booked `REFUND` credit | `transactions:read` | Yes |
| `balance.updated` | Operable customer account ledger or hold change | `balances:read` | Yes (`reason` + `INR`; no raw rupee amounts) |
| `statement.available` | Statement publication / month-end simulation boundary | `statements:read` | Yes (`from_date`, `to_date`, `formats`) |
| `consent.expired` | Consent reaches `expires_at` | Subscription owner (`consent_id`) | Yes |
| `consent.revoked` | Consent revoked via `DELETE /v1/consents/:id` | Subscription owner (`consent_id`) | Yes |

### 7.2 Subscription & Delivery Endpoints

- `POST /v1/webhooks/subscriptions` — Register subscription (`consent_id`, `callback_url`, `event_types`, optional `description`). Returns AES-256-GCM-backed per-subscription `signing_secret` (`whsec_...`) **once**.
- `GET /v1/webhooks/subscriptions` — List client subscriptions (optional `?consent_id=`; secrets masked via `secret_hint`).
- `GET /v1/webhooks/subscriptions/:subscriptionId` — Subscription config and delivery status counters.
- `PATCH /v1/webhooks/subscriptions/:subscriptionId` — Update `callback_url`, `event_types`, `status` (`ACTIVE`/`PAUSED`), or `rotate_secret: true`.
- `DELETE /v1/webhooks/subscriptions/:subscriptionId` — Revoke subscription and cancel `PENDING`/`RETRY_SCHEDULED` deliveries.
- `GET /v1/webhooks/subscriptions/:subscriptionId/deliveries` — List deliveries (`?status=&limit=`).
- `GET /v1/webhooks/deliveries/:deliveryId` — Full delivery record, event envelope, and append-only `webhook_delivery_attempts` audit log.
- `POST /v1/webhooks/deliveries/:deliveryId/replay` & `POST /v1/webhooks/subscriptions/:subscriptionId/replay` — Authorized replay of `DEAD_LETTER` / failed deliveries (blocked if consent or subscription is inactive).

### 7.3 Signature Protocol & Consumer Requirements

Every webhook `POST` includes:

- `X-BankSim-Event-Id`: Immutable UUID event identifier
- `X-BankSim-Delivery-Id`: Per-subscription delivery identifier
- `X-BankSim-Event-Type`: Event type string
- `X-BankSim-Delivery-Attempt`: 1-based attempt number
- `X-BankSim-Timestamp`: Unix epoch seconds integer
- `X-BankSim-Signature-Version`: `v1`
- `X-BankSim-Signature`: `t=<epoch>,v1=<hex_hmac_sha256>`

Canonical signing string (over the exact UTF-8 transmitted JSON body bytes):

```text
<timestamp>.<event_id>.<event_type>.<raw_request_body>
```

**Verification & Consumer Guarantees:**
1. Validate timestamp tolerance (`maxAgeSeconds = 300`, `maxFutureSkewSeconds = 60`).
2. Compute `HMAC-SHA256(signing_secret, canonical_string)` and compare digests with `crypto.timingSafeEqual`.
3. Delivery is **at-least-once**: consumers MUST deduplicate idempotently using `event_id` (or `X-BankSim-Event-Id`), tolerate out-of-order arrivals (use `sequence` or fetch authoritative state from `/v1/accounts/:id/transactions` / `/balance`), and verify signatures via `verifyWebhookSignature()`.
4. Financial event deliveries are automatically cancelled whenever the bound consent is revoked or expires.
