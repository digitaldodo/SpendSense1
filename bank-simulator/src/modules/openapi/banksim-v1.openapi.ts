/**
 * OpenAPI 3.1.0 specification for BankSim External Consent-Scoped Banking API (`/v1/*`).
 */
export function buildBankSimOpenApiSpec() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'BankSim Consent-Scoped Banking API',
      version: '1.0.0',
      description:
        'Simulated Indian banking sandbox API exposing read-only account discovery, exact integer-paise INR balances, monotonic change-feed cursor transactions, periodic statements, and OAuth2/PKCE consent governance. Never handles real banking credentials or payment initiation.',
    },
    servers: [
      {
        url: 'http://localhost:3003',
        description: 'Local BankSim Sandbox Server',
      },
    ],
    components: {
      securitySchemes: {
        ConsentBearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Short-lived HS256 JWT obtained via /v1/oauth/token after PKCE authorization.',
        },
        ClientIdHeader: {
          type: 'apiKey',
          in: 'header',
          name: 'x-banksim-client-id',
        },
        ClientSecretHeader: {
          type: 'apiKey',
          in: 'header',
          name: 'x-banksim-client-secret',
        },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          required: ['simulated', 'request_id', 'error', 'message'],
          properties: {
            simulated: { type: 'boolean', const: true },
            request_id: { type: 'string' },
            error: { type: 'string', example: 'INSUFFICIENT_SCOPE' },
            message: { type: 'string' },
          },
        },
      },
    },
    paths: {
      '/health': {
        get: {
          summary: 'Liveness probe',
          responses: {
            '200': {
              description: 'Service is running',
              content: {
                'application/json': {
                  example: {
                    status: 'ok',
                    service: 'bank-simulator',
                    version: '0.4.0',
                    port: 3003,
                    timezone: 'Asia/Kolkata',
                    currency: 'INR',
                  },
                },
              },
            },
          },
        },
      },
      '/ready': {
        get: {
          summary: 'PostgreSQL dependency readiness probe (fails closed 503 when unavailable)',
          responses: {
            '200': { description: 'PostgreSQL ready' },
            '503': { description: 'Database unconfigured or unreachable' },
          },
        },
      },
      '/v1/consents': {
        post: {
          summary: 'Create a read-only account consent request',
          security: [{ ClientIdHeader: [], ClientSecretHeader: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                example: {
                  customer_id: '019a0000-0000-7000-8000-000000000010',
                  account_ids: ['019a0000-0000-7000-8000-000000000020'],
                  scopes: ['accounts:read', 'balances:read', 'transactions:read', 'statements:read'],
                  data_from_date: '2026-01-01',
                  data_to_date: '2026-12-31',
                  expires_in_seconds: 86400,
                  redirect_uri: 'http://localhost:3000/callback/banksim',
                  state: 'state-random-123456',
                  code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
                  code_challenge_method: 'S256',
                },
              },
            },
          },
          responses: {
            '201': { description: 'Consent created in PENDING_AUTHORIZATION status' },
            '403': { description: 'Disallowed scope or cross-customer account ownership violation' },
          },
        },
      },
      '/v1/consents/{consentId}': {
        get: {
          summary: 'Inspect consent artefact status',
          security: [{ ConsentBearerAuth: [] }, { ClientIdHeader: [], ClientSecretHeader: [] }],
          parameters: [{ name: 'consentId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Consent details' }, '403': { description: 'Forbidden' } },
        },
        delete: {
          summary: 'Revoke consent and all issued refresh tokens immediately',
          security: [{ ConsentBearerAuth: [] }, { ClientIdHeader: [], ClientSecretHeader: [] }],
          parameters: [{ name: 'consentId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Consent revoked' } },
        },
      },
      '/v1/consents/{consentId}/authorize': {
        post: {
          summary: 'Approve or reject consent as the synthetic bank customer to obtain PKCE code',
          parameters: [{ name: 'consentId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                example: {
                  customer_id: '019a0000-0000-7000-8000-000000000010',
                  decision: 'APPROVE',
                },
              },
            },
          },
          responses: { '200': { description: 'Authorization code issued with verified state' } },
        },
      },
      '/v1/oauth/token': {
        post: {
          summary: 'Exchange PKCE authorization code or rotate refresh token for short-lived JWT',
          security: [{ ClientIdHeader: [], ClientSecretHeader: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                example: {
                  grant_type: 'authorization_code',
                  code: 'opaque-auth-code',
                  redirect_uri: 'http://localhost:3000/callback/banksim',
                  code_verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Short-lived Bearer JWT + rotating refresh token',
              content: {
                'application/json': {
                  example: {
                    simulated: true,
                    token_type: 'Bearer',
                    access_token: 'eyJhbGciOiJIUzI1NiIs...',
                    expires_in: 900,
                    refresh_token: 'rt_...',
                    scope: 'accounts:read balances:read transactions:read statements:read',
                  },
                },
              },
            },
          },
        },
      },
      '/v1/accounts': {
        get: {
          summary: 'List consent-authorized synthetic bank accounts (requires accounts:read)',
          security: [{ ConsentBearerAuth: [] }],
          responses: { '200': { description: 'Masked account metadata list' } },
        },
      },
      '/v1/accounts/{accountId}': {
        get: {
          summary: 'Fetch metadata for one consent-authorized account (requires accounts:read)',
          security: [{ ConsentBearerAuth: [] }],
          parameters: [{ name: 'accountId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Masked account metadata' }, '403': { description: 'Denied' } },
        },
      },
      '/v1/accounts/{accountId}/balance': {
        get: {
          summary: 'Fetch exact integer-paise reconciled account balance (requires balances:read)',
          security: [{ ConsentBearerAuth: [] }],
          parameters: [{ name: 'accountId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': {
              description: 'Reconciled integer-paise balance serialized as decimal integer strings',
              content: {
                'application/json': {
                  example: {
                    simulated: true,
                    balance: {
                      account_id: '019a0000-0000-7000-8000-000000000020',
                      currency: 'INR',
                      ledger_balance_paise: '6500000',
                      available_balance_paise: '6500000',
                      pending_hold_paise: '0',
                      reconciled: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/v1/accounts/{accountId}/transactions': {
        get: {
          summary: 'Incremental monotonic change-feed transaction polling (requires transactions:read)',
          security: [{ ConsentBearerAuth: [] }],
          parameters: [
            { name: 'accountId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'cursor', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'from_date', in: 'query', schema: { type: 'string', format: 'date' } },
            { name: 'to_date', in: 'query', schema: { type: 'string', format: 'date' } },
            { name: 'include_pending', in: 'query', schema: { type: 'boolean' } },
          ],
          responses: {
            '200': {
              description: 'Monotonically ordered change-feed page with next_cursor and sync_watermark',
            },
          },
        },
      },
      '/v1/accounts/{accountId}/statement': {
        get: {
          summary: 'Generate date-range INR account statement in JSON or CSV (requires statements:read)',
          security: [{ ConsentBearerAuth: [] }],
          parameters: [
            { name: 'accountId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'from_date', in: 'query', schema: { type: 'string', format: 'date' } },
            { name: 'to_date', in: 'query', schema: { type: 'string', format: 'date' } },
            { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'csv'] } },
          ],
          responses: { '200': { description: 'Reconciled INR statement JSON or CSV' } },
        },
      },
      '/v1/webhooks/subscriptions': {
        post: {
          summary: 'Register a consent-bound, SSRF-validated webhook subscription (returns signing_secret once)',
          security: [{ ClientIdAuth: [], ClientSecretAuth: [] }],
          responses: { '201': { description: 'Webhook subscription created with per-subscription HMAC secret' } },
        },
        get: {
          summary: 'List webhook subscriptions owned by the authenticated client application',
          security: [{ ClientIdAuth: [], ClientSecretAuth: [] }],
          parameters: [{ name: 'consent_id', in: 'query', schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: 'List of webhook subscriptions (secrets redacted)' } },
        },
      },
      '/v1/webhooks/subscriptions/{subscriptionId}': {
        get: {
          summary: 'Get webhook subscription settings and delivery status counts',
          security: [{ ClientIdAuth: [], ClientSecretAuth: [] }],
          parameters: [{ name: 'subscriptionId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Subscription details and delivery stats' } },
        },
        patch: {
          summary: 'Update callback_url, event_types, status (ACTIVE/PAUSED), or rotate signing secret',
          security: [{ ClientIdAuth: [], ClientSecretAuth: [] }],
          parameters: [{ name: 'subscriptionId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Subscription updated' } },
        },
        delete: {
          summary: 'Revoke webhook subscription and cancel pending/retry deliveries',
          security: [{ ClientIdAuth: [], ClientSecretAuth: [] }],
          parameters: [{ name: 'subscriptionId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Subscription revoked' } },
        },
      },
      '/v1/webhooks/subscriptions/{subscriptionId}/deliveries': {
        get: {
          summary: 'Inspect queued, delivered, retry-scheduled, dead-lettered, or cancelled deliveries',
          security: [{ ClientIdAuth: [], ClientSecretAuth: [] }],
          parameters: [
            { name: 'subscriptionId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'status', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer' } },
          ],
          responses: { '200': { description: 'List of webhook deliveries' } },
        },
      },
      '/v1/webhooks/deliveries/{deliveryId}': {
        get: {
          summary: 'Inspect a single delivery, its domain event envelope, and per-attempt history',
          security: [{ ClientIdAuth: [], ClientSecretAuth: [] }],
          parameters: [{ name: 'deliveryId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Delivery detail and attempt logs' } },
        },
      },
      '/v1/webhooks/deliveries/{deliveryId}/replay': {
        post: {
          summary: 'Replay a DEAD_LETTER, RETRY_SCHEDULED, or CANCELLED delivery if consent is still active',
          security: [{ ClientIdAuth: [], ClientSecretAuth: [] }],
          parameters: [{ name: 'deliveryId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Delivery re-queued to PENDING' } },
        },
      },
      '/v1/webhooks/subscriptions/{subscriptionId}/replay': {
        post: {
          summary: 'Bulk replay all DEAD_LETTER deliveries for an active subscription',
          security: [{ ClientIdAuth: [], ClientSecretAuth: [] }],
          parameters: [{ name: 'subscriptionId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Dead-letter deliveries re-queued' } },
        },
      },
    },
  };
}
