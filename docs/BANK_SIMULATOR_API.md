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
