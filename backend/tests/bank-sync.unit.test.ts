import { createHmac } from 'node:crypto';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { SPEND_MODEL_V2, type CategoryDTO, type MerchantRuleDTO } from '@arth/contracts';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';
import { classifySyncedTransaction } from '../src/modules/bank-sync/bank-sync.categorization.js';
import {
  decryptCredentialsBundle,
  decryptSecretText,
  encryptCredentialsBundle,
  encryptSecretText,
} from '../src/modules/bank-sync/bank-sync.crypto.js';
import {
  normalizeProviderTransaction,
  normalizeToIstDate,
} from '../src/modules/bank-sync/bank-sync.normalizer.js';
import { evaluateReconciliationCandidates } from '../src/modules/bank-sync/bank-sync.reconciliation.js';
import {
  parseAndValidateBankSimWebhookEnvelope,
  verifyBankSimWebhookHmac,
  WebhookSlidingWindowRateLimiter,
  WebhookVerificationError,
} from '../src/modules/bank-sync/bank-sync.webhook.js';
import { validateCreateTransactionRequest, ValidationError } from '../src/modules/transactions/transaction.validation.js';

describe('BankSync Unit & Security Controls', () => {
  test('BankSync feature flag defaults to disabled and scheduler endpoint fails closed', async () => {
    const cfg = loadConfig();
    assert.equal(cfg.bankSync?.enabled, false);
    assert.equal(cfg.bankSync?.defaultBackfillDays, 90);
    assert.equal(cfg.bankSync?.defaultPollIntervalSeconds, 900);

    const app = await buildApp(
      { env: 'test', bankSync: { ...cfg.bankSync!, enabled: false } },
      async () => ({ userId: '11111111-1111-4111-8111-111111111111', email: 'demo@example.com', role: 'authenticated', exp: 9999999999 }),
    );

    try {
      const connRes = await app.inject({
        method: 'GET',
        url: '/api/v1/bank-sync/connections',
        headers: { authorization: 'Bearer valid-test-token' },
      });
      assert.equal(connRes.statusCode, 403);
      assert.equal(JSON.parse(connRes.body).error, 'FEATURE_DISABLED');

      const schedRes = await app.inject({
        method: 'POST',
        url: '/api/v1/bank-sync/scheduler/tick',
      });
      assert.equal(schedRes.statusCode, 403);

      // Financial accounts routes are now cleanly registered on Fastify (401 unauth instead of 404)
      const finAccRes = await app.inject({
        method: 'GET',
        url: '/api/v1/financial/accounts',
      });
      assert.equal(finAccRes.statusCode, 401);
    } finally {
      await app.close();
    }
  });

  test('encrypts provider credentials AES-256-GCM and rejects mock_bank_api tampering', () => {
    const secret = 'test-master-encryption-key-32-chars-minimum';
    const enc = encryptCredentialsBundle(
      {
        accessToken: 'jwt-access-token',
        refreshToken: 'refresh-token-123',
        expiresAtIso: '2026-12-31T00:00:00.000Z',
      },
      secret,
    );
    assert.ok(enc.startsWith('enc:v1:'));
    assert.equal(enc.includes('refresh-token-123'), false);

    const dec = decryptCredentialsBundle(enc, secret);
    assert.equal(dec.accessToken, 'jwt-access-token');
    assert.equal(dec.refreshToken, 'refresh-token-123');

    const validMock = validateCreateTransactionRequest({
      id: '01933f4f-9f5c-7abc-8def-0123456789ab',
      amount: '450.50',
      type: 'expense',
      transaction_date: '2026-12-05',
      payment_method: 'upi',
      ingestion_source: 'mock_bank_api',
    });
    assert.equal(validMock.ingestion_source, 'mock_bank_api');

    assert.throws(
      () =>
        validateCreateTransactionRequest({
          id: '01933f4f-9f5c-7abc-8def-0123456789ab',
          amount: '10.00',
          type: 'expense',
          transaction_date: '2026-12-05',
          payment_method: 'upi',
          ingestion_source: 'forged_source',
        }),
      ValidationError,
    );
  });

  test('normalizes IST dates, exact paise, UPI methods, pending exclusions, and honest categorization', () => {
    // 2026-12-04T19:00:00Z is 2026-12-05 00:30 IST
    assert.equal(normalizeToIstDate('2026-12-04T19:00:00.000Z', '2026-12-04'), '2026-12-05');

    const pendingNorm = normalizeProviderTransaction(
      {
        externalTransactionId: 'BSIM-TXN-PENDING-1',
        providerInternalId: '01950000-0000-7000-8000-000000000010',
        externalAccountId: '01950000-0000-7000-8000-000000000001',
        relatedExternalAccountId: null,
        reversedExternalTransactionId: null,
        changeSeq: '10',
        changeType: 'CREATED_PENDING',
        status: 'PENDING',
        operationType: 'UPI_DEBIT',
        direction: 'DEBIT',
        rail: 'UPI',
        amountPaise: '45050',
        currency: 'INR',
        narration: 'UPI/DR/SWIGGY@axisbank',
        referenceValue: '633900000001',
        referenceType: 'UPI_RRN',
        valueDate: '2026-12-05',
        bookedAt: null,
        createdAt: '2026-12-05T04:00:00.000Z',
      },
      { ingestionSource: 'mock_bank_api', isSimulated: true },
    );

    assert.equal(pendingNorm.shouldBookIntoLedger, false);
    assert.equal(pendingNorm.paymentMethod, 'upi');
    assert.equal(pendingNorm.amountPaise, '45050');

    const categories: CategoryDTO[] = [
      {
        id: 'cat-food',
        user_id: 'u1',
        name: 'Food & Dining',
        type: 'expense',
        icon: 'utensils',
        color: '#ef4444',
        sort_order: 1,
        is_default: true,
        archived_at: null,
      },
      {
        id: 'cat-custom',
        user_id: 'u1',
        name: 'Custom Club',
        type: 'expense',
        icon: 'star',
        color: '#3b82f6',
        sort_order: 2,
        is_default: false,
        archived_at: null,
      },
    ];
    const rules: MerchantRuleDTO[] = [];

    const foodClassified = classifySyncedTransaction({
      tx: pendingNorm,
      categories,
      merchantRules: rules,
      historicalTransactions: [],
    });
    assert.equal(foodClassified.categoryId, 'cat-food');
    assert.equal(foodClassified.categorizationMethod, 'verified_merchant');
    assert.equal(foodClassified.categorizationModelVersion, SPEND_MODEL_V2.model_version);

    // Ambiguous P2P must remain uncategorized with null confidence (never fabricated!)
    const ambiguousNorm = normalizeProviderTransaction(
      {
        externalTransactionId: 'BSIM-TXN-P2P-1',
        providerInternalId: '01950000-0000-7000-8000-000000000011',
        externalAccountId: '01950000-0000-7000-8000-000000000001',
        relatedExternalAccountId: null,
        reversedExternalTransactionId: null,
        changeSeq: '11',
        changeType: 'CREATED_BOOKED',
        status: 'BOOKED',
        operationType: 'UPI_DEBIT',
        direction: 'DEBIT',
        rail: 'UPI',
        amountPaise: '150000',
        currency: 'INR',
        narration: 'UPI/P2P/RAHUL SHARMA/rahul12@okicici',
        referenceValue: '633900000002',
        referenceType: 'UPI_RRN',
        valueDate: '2026-12-05',
        bookedAt: '2026-12-05T05:00:00.000Z',
        createdAt: '2026-12-05T05:00:00.000Z',
      },
      { ingestionSource: 'mock_bank_api', isSimulated: true },
    );

    const abstained = classifySyncedTransaction({
      tx: ambiguousNorm,
      categories,
      merchantRules: rules,
      historicalTransactions: [],
    });
    assert.equal(abstained.categoryId, null);
    assert.equal(abstained.categorizationMethod, 'none');
    assert.equal(abstained.categorySuggestionConfidence, null);
  });

  test('reconciliation links unambiguous pairs and flags ambiguous candidates to review queue', () => {
    const exactMatch = evaluateReconciliationCandidates({
      newTxId: 'tx-in',
      newTxType: 'income',
      newAccountId: 'acc-b',
      newAccountType: 'bank',
      newAmountPaise: '500000',
      newDate: '2026-12-05',
      newOperationType: 'NEFT_TRANSFER',
      candidates: [
        {
          id: 'tx-out',
          account_id: 'acc-a',
          account_type: 'bank',
          type: 'expense',
          amount_paise: '500000',
          transaction_date: '2026-12-05',
          statement_reference: 'REF-1',
          already_linked: false,
        },
      ],
    });
    assert.equal(exactMatch.kind, 'AUTO_LINK');
    if (exactMatch.kind === 'AUTO_LINK') {
      assert.equal(exactMatch.relationship, 'transfer_pair');
    }

    const ambiguous = evaluateReconciliationCandidates({
      newTxId: 'tx-in',
      newTxType: 'income',
      newAccountId: 'acc-b',
      newAccountType: 'bank',
      newAmountPaise: '500000',
      newDate: '2026-12-05',
      newOperationType: 'NEFT_TRANSFER',
      candidates: [
        {
          id: 'tx-out-1',
          account_id: 'acc-a',
          account_type: 'bank',
          type: 'expense',
          amount_paise: '500000',
          transaction_date: '2026-12-05',
          statement_reference: null,
          already_linked: false,
        },
        {
          id: 'tx-out-2',
          account_id: 'acc-c',
          account_type: 'bank',
          type: 'expense',
          amount_paise: '500000',
          transaction_date: '2026-12-05',
          statement_reference: null,
          already_linked: false,
        },
      ],
    });
    assert.equal(ambiguous.kind, 'FLAG_REVIEW');
    if (ambiguous.kind === 'FLAG_REVIEW') {
      assert.equal(ambiguous.reviewType, 'AMBIGUOUS_TRANSFER');
      assert.equal(ambiguous.candidateTransactionIds.length, 2);
    }
  });

  test('verifies exact raw-body BankSim webhook HMAC, rejects stale/tampered requests, and ignores payload user_id', async () => {
    const secret = 'whsec_test_secret_material_32_chars_minimum';
    const encSecret = encryptSecretText(secret, 'master-key-test-32-chars-minimum');
    assert.equal(decryptSecretText(encSecret, 'master-key-test-32-chars-minimum'), secret);

    const nowSec = Math.floor(Date.now() / 1000);
    const eventId = '01933f4f-9f5c-7abc-8def-111111111111';
    const eventType = 'transaction.booked';
    // Deliberately inject a spoofed user_id inside JSON body — receiver must ignore it completely
    const rawStr = JSON.stringify({
      event_id: eventId,
      event_type: eventType,
      schema_version: '1.0',
      sequence: '42',
      occurred_at: new Date(nowSec * 1000).toISOString(),
      account_id: 'acc-sim-1',
      consent_id: 'consent-sim-1',
      user_id: '99999999-9999-4999-8999-999999999999',
      simulated: true,
      metadata: { status: 'BOOKED', direction: 'DEBIT' },
    });
    const rawBody = Buffer.from(rawStr, 'utf8');
    const canonical = `${nowSec}.${eventId}.${eventType}.${rawStr}`;
    const sigHex = createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');

    const headers = {
      'x-banksim-event-id': eventId,
      'x-banksim-event-type': eventType,
      'x-banksim-timestamp': String(nowSec),
      'x-banksim-signature-version': 'v1',
      'x-banksim-signature': `t=${nowSec},v1=${sigHex}`,
      'x-banksim-simulated-data': 'true',
      'x-banksim-environment': 'sandbox',
    };

    const envelope = parseAndValidateBankSimWebhookEnvelope({
      headers,
      rawBody,
      nowMs: nowSec * 1000,
    });
    assert.equal(envelope.eventId, eventId);
    assert.equal(envelope.consentId, 'consent-sim-1');
    assert.equal(envelope.ignoredPayloadUserId, true);
    assert.equal('user_id' in (envelope as unknown as Record<string, unknown>), false);

    // Raw-body HMAC passes on exact bytes
    verifyBankSimWebhookHmac({ secret, envelope, rawBody });

    // Re-serializing with extra whitespace fails raw-body HMAC verification
    const formattedBody = Buffer.from(JSON.stringify(JSON.parse(rawStr), null, 2), 'utf8');
    assert.throws(
      () => verifyBankSimWebhookHmac({ secret, envelope, rawBody: formattedBody }),
      (err: unknown) => err instanceof WebhookVerificationError && err.code === 'INVALID_WEBHOOK_SIGNATURE',
    );

    // Expired timestamp (>300s) is rejected for replay protection
    assert.throws(
      () =>
        parseAndValidateBankSimWebhookEnvelope({
          headers: {
            ...headers,
            'x-banksim-timestamp': String(nowSec - 350),
            'x-banksim-signature': `t=${nowSec - 350},v1=${sigHex}`,
          },
          rawBody,
          nowMs: nowSec * 1000,
        }),
      (err: unknown) => err instanceof WebhookVerificationError && err.code === 'WEBHOOK_TIMESTAMP_OUT_OF_RANGE',
    );

    // Sliding-window rate limiter ceiling check
    const limiter = new WebhookSlidingWindowRateLimiter(2, 60_000);
    assert.equal(limiter.consume('127.0.0.1', 1000).allowed, true);
    assert.equal(limiter.consume('127.0.0.1', 2000).allowed, true);
    const blocked = limiter.consume('127.0.0.1', 3000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds >= 1);
  });

  test('webhook endpoint enforces 64 KiB body ceiling, 429 rate limit, and telemetry auth isolation', async () => {
    const cfg = loadConfig();
    const app = await buildApp({
      env: 'test',
      bankSync: {
        ...cfg.bankSync!,
        enabled: true,
        bankSimProviderEnabled: true,
        schedulerSecret: 'sched-secret-unit-test',
        webhookRateLimitMax: 5,
        webhookRateLimitWindowMs: 60_000,
      },
    });

    try {
      const oversized = JSON.stringify({ simulated: true, pad: 'x'.repeat(70_000) });
      const sizeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/bank-sync/webhooks/banksim',
        headers: { 'content-type': 'application/json' },
        payload: oversized,
      });
      assert.equal(sizeRes.statusCode, 413);

      // Exhaust webhook rate limiter
      for (let i = 0; i < 5; i += 1) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/bank-sync/webhooks/banksim',
          headers: { 'content-type': 'application/json' },
          payload: JSON.stringify({ simulated: true }),
        });
        assert.notEqual(res.statusCode, 429);
      }
      const throttled = await app.inject({
        method: 'POST',
        url: '/api/v1/bank-sync/webhooks/banksim',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ simulated: true }),
      });
      assert.equal(throttled.statusCode, 429);

      // Telemetry endpoint rejects unauthorized requests
      const telUnauth = await app.inject({
        method: 'GET',
        url: '/api/v1/bank-sync/telemetry',
      });
      assert.equal(telUnauth.statusCode, 401);
    } finally {
      await app.close();
    }
  });
});
