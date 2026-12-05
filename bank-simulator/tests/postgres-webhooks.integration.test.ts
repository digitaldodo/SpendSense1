import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { loadConfig, type BankSimConfig } from '../src/config/index.js';
import { runMigrations } from '../src/database/migrate.js';
import { createDatabasePool } from '../src/database/pool.js';
import { computePkceS256Challenge } from '../src/modules/consent/consent.crypto.js';
import {
  InMemorySeenWebhookStore,
  verifyWebhookSignature,
  WEBHOOK_HEADERS,
} from '../src/modules/webhooks/webhook.crypto.js';
import { BankWebhookService } from '../src/modules/webhooks/webhook.service.js';
import { WebhookDeliveryWorker } from '../src/modules/webhooks/webhook.worker.js';

const dbUrl = process.env.BANKSIM_DATABASE_URL?.trim();
const requireDb = process.env.BANKSIM_REQUIRE_DB === '1';

if (!dbUrl && requireDb) {
  throw new Error('BANKSIM_REQUIRE_DB=1 was set, but BANKSIM_DATABASE_URL is missing.');
}

const ADMIN_TOKEN = 'banksim-test-wh-admin-token-001';
const JWT_SECRET = 'banksim-test-wh-jwt-secret-key-at-least-32-chars';
const WEBHOOK_MASTER_SECRET = 'banksim-test-wh-master-secret-key-at-least-32-chars';

interface ReceivedWebhookCall {
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  body: Record<string, unknown>;
}

async function startLocalReceiver(
  handler: (req: IncomingMessage, rawBody: string, res: ServerResponse) => Promise<void> | void,
) {
  const received: ReceivedWebhookCall[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
      received.push({ headers: req.headers, rawBody, body: parsed });
      void Promise.resolve(handler(req, rawBody, res)).catch(() => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end('handler_error');
        }
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/banksim/webhook`,
    received,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe(
  'BankSim PostgreSQL Webhook Outbox, Subscriptions & Delivery Worker Integration Tests',
  { skip: !dbUrl ? 'BANKSIM_DATABASE_URL not set; skipping live PostgreSQL suite' : false },
  () => {
    let pool: Pool;
    let config: BankSimConfig;
    let app: FastifyInstance;
    let webhookService: BankWebhookService;

    before(async () => {
      config = loadConfig({
        NODE_ENV: 'test',
        PORT: '3005',
        BANKSIM_DATABASE_URL: dbUrl,
        BANKSIM_JWT_SECRET: JWT_SECRET,
        BANKSIM_WEBHOOK_SIGNING_SECRET: WEBHOOK_MASTER_SECRET,
        BANKSIM_SIMULATOR_ADMIN_TOKEN: ADMIN_TOKEN,
        BANKSIM_WEBHOOK_ALLOWLIST: 'http://127.0.0.1',
        BANKSIM_WEBHOOK_POLL_MS: '80',
        BANKSIM_WEBHOOK_CONCURRENCY: '4',
        BANKSIM_WEBHOOK_TIMEOUT_MS: '300',
        BANKSIM_WEBHOOK_LEASE_MS: '400',
        BANKSIM_WEBHOOK_MAX_ATTEMPTS: '3',
        BANKSIM_WEBHOOK_BACKOFF_MS: '25',
      });

      pool = createDatabasePool(dbUrl!);
      await runMigrations(pool);
      app = await buildApp({ config, pool, startWebhookWorker: false });
      webhookService = new BankWebhookService(pool, config);
    });

    after(async () => {
      if (app) {
        await app.close();
      }
    });

    async function setupConsentedAccount(suffix: string, scopes?: string[]) {
      const regRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/simulator/clients',
        headers: { 'x-banksim-simulator-token': ADMIN_TOKEN },
        payload: {
          client_id: `wh-client-${suffix}`,
          client_name: `Webhook Client ${suffix}`,
          redirect_uris: ['http://localhost:3000/cb'],
        },
      });
      assert.equal(regRes.statusCode, 201, regRes.body);
      const { client, client_secret } = JSON.parse(regRes.body) as {
        client: { client_id: string };
        client_secret: string;
      };

      const custRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/customers',
        payload: {
          external_customer_ref: `SIM-WH-${suffix}`,
          full_name: `Webhook Owner ${suffix}`,
          email: `wh.${suffix.toLowerCase()}@banksim.example`,
          mobile_masked: 'XXXXXX7788',
        },
      });
      assert.equal(custRes.statusCode, 201);
      const customerId = JSON.parse(custRes.body).customer.id as string;

      const accRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/accounts',
        payload: {
          customer_id: customerId,
          product_type: 'SAVINGS',
          opening_balance_paise: '500000',
          opened_business_date: '2026-12-01',
        },
      });
      assert.equal(accRes.statusCode, 201);
      const accountId = JSON.parse(accRes.body).account.id as string;

      const verifier = 'WebhookTestPkceVerifier_1234567890abcdefghijklmnopqrstuvwxyz';
      const cRes = await app.inject({
        method: 'POST',
        url: '/v1/consents',
        headers: {
          'x-banksim-client-id': client.client_id,
          'x-banksim-client-secret': client_secret,
        },
        payload: {
          customer_id: customerId,
          account_ids: [accountId],
          scopes: scopes ?? ['accounts:read', 'balances:read', 'transactions:read', 'statements:read'],
          data_from_date: '2026-12-01',
          data_to_date: '2026-12-31',
          expires_in_seconds: 3600,
          redirect_uri: 'http://localhost:3000/cb',
          state: `state-${suffix}`,
          code_challenge: computePkceS256Challenge(verifier),
          code_challenge_method: 'S256',
        },
      });
      assert.equal(cRes.statusCode, 201);
      const consentId = JSON.parse(cRes.body).consent.id as string;

      const authRes = await app.inject({
        method: 'POST',
        url: `/v1/consents/${consentId}/authorize`,
        payload: { customer_id: customerId, decision: 'APPROVE' },
      });
      assert.equal(authRes.statusCode, 200);

      return {
        clientId: client.client_id,
        clientSecret: client_secret,
        customerId,
        accountId,
        consentId,
      };
    }

    test('subscription CRUD, SSRF rejection, signed webhook delivery across all domain events, and minimal PII payloads', async () => {
      const setup = await setupConsentedAccount(`CRUD-${Date.now()}`);
      const seenStore = new InMemorySeenWebhookStore();
      let signingSecret = '';

      const receiver = await startLocalReceiver((req, rawBody, res) => {
        const result = verifyWebhookSignature({
          secret: signingSecret,
          headers: req.headers,
          rawBody,
          seenEventStore: seenStore,
        });
        assert.equal(result.valid, true, result.valid ? 'ok' : result.reason);
        res.statusCode = 200;
        res.end('ok');
      });

      try {
        // 1. SSRF / untrusted URL rejected cleanly on subscription creation
        const badUrlRes = await app.inject({
          method: 'POST',
          url: '/v1/webhooks/subscriptions',
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
          payload: {
            consent_id: setup.consentId,
            callback_url: 'http://169.254.169.254/latest/meta-data',
            event_types: ['transaction.booked'],
          },
        });
        assert.equal(badUrlRes.statusCode, 400);

        // 2. Register valid subscription for all financial event types
        const createSub = await app.inject({
          method: 'POST',
          url: '/v1/webhooks/subscriptions',
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
          payload: {
            consent_id: setup.consentId,
            callback_url: receiver.url,
            event_types: [
              'transaction.booked',
              'transaction.updated',
              'transaction.failed',
              'transaction.reversed',
              'refund.booked',
              'balance.updated',
              'statement.available',
            ],
            description: 'SpendSense primary webhook consumer',
          },
        });
        assert.equal(createSub.statusCode, 201, createSub.body);
        const createdPayload = JSON.parse(createSub.body) as {
          subscription: { id: string; status: string; secret_hint: string };
          signing_secret: string;
        };
        const subId = createdPayload.subscription.id;
        signingSecret = createdPayload.signing_secret;
        assert.ok(signingSecret.startsWith('whsec_'));

        // List endpoint masks secret
        const listRes = await app.inject({
          method: 'GET',
          url: `/v1/webhooks/subscriptions?consent_id=${setup.consentId}`,
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
        });
        assert.equal(listRes.statusCode, 200);
        const listed = JSON.parse(listRes.body).subscriptions as Array<Record<string, unknown>>;
        assert.equal(listed.length, 1);
        assert.equal(listed[0].signing_secret, undefined);
        assert.equal(listed[0].signing_secret_enc, undefined);

        // Secret rotation returns new secret
        const patchRes = await app.inject({
          method: 'PATCH',
          url: `/v1/webhooks/subscriptions/${subId}`,
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
          payload: { rotate_secret: true, description: 'Rotated SpendSense consumer' },
        });
        assert.equal(patchRes.statusCode, 200);
        const rotatedBody = JSON.parse(patchRes.body) as { signing_secret: string };
        assert.notEqual(rotatedBody.signing_secret, signingSecret);
        signingSecret = rotatedBody.signing_secret;

        // Trigger booked, pending->booked, failed, refund, reversal, and statement.available atomically
        const p1 = await app.inject({
          method: 'POST',
          url: '/api/banksim/v1/transactions',
          payload: {
            account_id: setup.accountId,
            operation_type: 'UPI_DEBIT',
            amount_paise: '15000',
            narration: 'Sensitive personal rent detail should not appear in webhook',
            value_date: '2026-12-03',
          },
        });
        assert.equal(p1.statusCode, 201);
        const bookedTxId = JSON.parse(p1.body).transaction.id as string;

        const p2 = await app.inject({
          method: 'POST',
          url: '/api/banksim/v1/transactions',
          payload: {
            account_id: setup.accountId,
            operation_type: 'MERCHANT_PURCHASE',
            amount_paise: '5000',
            value_date: '2026-12-04',
            initial_status: 'PENDING',
          },
        });
        const pendingTxId = JSON.parse(p2.body).transaction.id as string;
        await app.inject({
          method: 'POST',
          url: `/api/banksim/v1/transactions/${pendingTxId}/fail`,
          payload: { failure_reason: 'Declined' },
        });

        await app.inject({
          method: 'POST',
          url: '/api/banksim/v1/transactions',
          payload: {
            account_id: setup.accountId,
            operation_type: 'REFUND',
            amount_paise: '4000',
            value_date: '2026-12-05',
          },
        });

        await app.inject({
          method: 'POST',
          url: `/api/banksim/v1/transactions/${bookedTxId}/reverse`,
          payload: { reason: 'Customer dispute' },
        });

        const pubStmt = await app.inject({
          method: 'POST',
          url: `/api/banksim/v1/accounts/${setup.accountId}/statements/publish`,
          payload: { from_date: '2026-12-01', to_date: '2026-12-10' },
        });
        assert.equal(pubStmt.statusCode, 201);

        // Deliver queued outbox jobs (use higher concurrency/limit cycles until drained)
        const worker = new WebhookDeliveryWorker(pool, { ...config, webhookWorkerConcurrency: 20 }, webhookService);
        for (let i = 0; i < 4; i += 1) {
          const cycle = await worker.processCycle();
          if (cycle.claimedCount === 0) break;
        }

        const types = new Set(receiver.received.map((r) => String(r.body.event_type)));
        for (const expectedType of [
          'transaction.booked',
          'transaction.updated',
          'transaction.failed',
          'transaction.reversed',
          'refund.booked',
          'balance.updated',
          'statement.available',
        ]) {
          assert.ok(types.has(expectedType), `Missing webhook event_type: ${expectedType}`);
        }

        // Verify required signature headers & minimized payload (no narration, email, mobile, or raw balance)
        for (const call of receiver.received) {
          assert.ok(call.headers[WEBHOOK_HEADERS.EVENT_ID]);
          assert.ok(call.headers[WEBHOOK_HEADERS.DELIVERY_ID]);
          assert.ok(call.headers[WEBHOOK_HEADERS.TIMESTAMP]);
          assert.equal(call.headers[WEBHOOK_HEADERS.SIGNATURE_VERSION], 'v1');
          assert.match(String(call.headers[WEBHOOK_HEADERS.SIGNATURE]), /^t=\d+,v1=[0-9a-f]{64}$/);
          assert.equal(call.body.schema_version, '1.0');
          assert.equal(call.body.simulated, true);
          assert.equal(call.rawBody.includes('Sensitive personal rent detail'), false);
          assert.equal(call.rawBody.includes('ledger_balance_paise'), false);
          assert.equal(call.rawBody.includes('@banksim.example'), false);
        }

        // Inspect delivery logs & revoke subscription
        const delList = await app.inject({
          method: 'GET',
          url: `/v1/webhooks/subscriptions/${subId}/deliveries?status=DELIVERED`,
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
        });
        assert.equal(delList.statusCode, 200);
        const deliveries = JSON.parse(delList.body).deliveries as Array<{ id: string }>;
        assert.ok(deliveries.length >= 7);

        const detailRes = await app.inject({
          method: 'GET',
          url: `/v1/webhooks/deliveries/${deliveries[0].id}`,
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
        });
        assert.equal(detailRes.statusCode, 200);
        const detail = JSON.parse(detailRes.body) as { attempts: Array<{ outcome: string }> };
        assert.equal(detail.attempts[0].outcome, 'SUCCEEDED');

        const revSub = await app.inject({
          method: 'DELETE',
          url: `/v1/webhooks/subscriptions/${subId}`,
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
        });
        assert.equal(revSub.statusCode, 200);
        assert.equal(JSON.parse(revSub.body).subscription.status, 'REVOKED');
      } finally {
        await receiver.close();
      }
    });

    test('handles HTTP 500 exponential retry with jitter, timeout, downtime, dead-letter, and authorized replay', async () => {
      const setup = await setupConsentedAccount(`RETRY-${Date.now()}`);
      let mode: '500' | 'TIMEOUT' | 'OK' = '500';
      const receiver = await startLocalReceiver(async (_req, _body, res) => {
        if (mode === '500') {
          res.statusCode = 500;
          res.end('upstream_error');
          return;
        }
        if (mode === 'TIMEOUT') {
          await new Promise((r) => setTimeout(r, 450));
          if (!res.writableEnded) {
            res.statusCode = 200;
            res.end('late');
          }
          return;
        }
        res.statusCode = 200;
        res.end('recovered');
      });

      const recordedDelays: number[] = [];
      const deterministicWorker = new WebhookDeliveryWorker(
        pool,
        {
          ...config,
          webhookRequestTimeoutMs: 120,
          webhookMaxAttempts: 3,
          webhookBaseBackoffMs: 40,
        },
        webhookService,
        {
          jitterFn: (baseMs) => {
            recordedDelays.push(baseMs);
            return baseMs;
          },
        },
      );

      try {
        const subRes = await app.inject({
          method: 'POST',
          url: '/v1/webhooks/subscriptions',
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
          payload: {
            consent_id: setup.consentId,
            callback_url: receiver.url,
            event_types: ['transaction.booked'],
          },
        });
        assert.equal(subRes.statusCode, 201);
        const subId = JSON.parse(subRes.body).subscription.id as string;

        await app.inject({
          method: 'POST',
          url: '/api/banksim/v1/transactions',
          payload: {
            account_id: setup.accountId,
            operation_type: 'UPI_DEBIT',
            amount_paise: '2500',
            value_date: '2026-12-05',
          },
        });

        // Attempt 1: HTTP 500 -> RETRY_SCHEDULED (base delay 40ms)
        const s1 = await deterministicWorker.processCycle();
        assert.equal(s1.retriedCount, 1, JSON.stringify(s1));

        // Wait past backoff, Attempt 2: TIMEOUT -> RETRY_SCHEDULED (base delay 80ms)
        await new Promise((r) => setTimeout(r, 70));
        mode = 'TIMEOUT';
        const s2 = await deterministicWorker.processCycle();
        assert.equal(s2.retriedCount, 1, JSON.stringify(s2));
        assert.deepEqual(recordedDelays, [40, 80]);

        // Wait past 80ms backoff, Attempt 3: HTTP 500 -> exhausts max_attempts=3 -> DEAD_LETTER
        await new Promise((r) => setTimeout(r, 120));
        mode = '500';
        const s3 = await deterministicWorker.processCycle();
        assert.equal(s3.deadLetteredCount, 1, JSON.stringify(s3));

        const dlListRes = await app.inject({
          method: 'GET',
          url: `/v1/webhooks/subscriptions/${subId}/deliveries?status=DEAD_LETTER`,
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
        });
        const dlList = JSON.parse(dlListRes.body).deliveries as Array<{ id: string; attempt_count: number }>;
        assert.equal(dlList.length, 1);
        assert.equal(dlList[0].attempt_count, 3);
        const deliveryId = dlList[0].id;

        // Downtime check against closed receiver port
        const downPortSub = await app.inject({
          method: 'POST',
          url: '/v1/webhooks/subscriptions',
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
          payload: {
            consent_id: setup.consentId,
            callback_url: 'http://127.0.0.1:59997/unreachable',
            event_types: ['transaction.booked'],
          },
        });
        assert.equal(downPortSub.statusCode, 201);
        const downSubId = JSON.parse(downPortSub.body).subscription.id as string;

        await app.inject({
          method: 'POST',
          url: '/api/banksim/v1/transactions',
          payload: {
            account_id: setup.accountId,
            operation_type: 'UPI_DEBIT',
            amount_paise: '1000',
            value_date: '2026-12-06',
          },
        });

        const sDown = await deterministicWorker.processCycle();
        assert.ok(sDown.retriedCount >= 1);

        // Authorized replay of dead-lettered delivery succeeds once receiver recovers
        mode = 'OK';
        const replayRes = await app.inject({
          method: 'POST',
          url: `/v1/webhooks/deliveries/${deliveryId}/replay`,
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
        });
        assert.equal(replayRes.statusCode, 200, replayRes.body);
        assert.equal(JSON.parse(replayRes.body).delivery.replay_count, 1);

        await deterministicWorker.processCycle();

        const finalDetail = JSON.parse(
          (
            await app.inject({
              method: 'GET',
              url: `/v1/webhooks/deliveries/${deliveryId}`,
              headers: {
                'x-banksim-client-id': setup.clientId,
                'x-banksim-client-secret': setup.clientSecret,
              },
            })
          ).body,
        ) as {
          delivery: { status: string; attempt_count: number };
          attempts: Array<{ attempt_number: number; outcome: string }>;
        };
        assert.equal(finalDetail.delivery.status, 'DELIVERED');
        assert.equal(finalDetail.delivery.attempt_count, 4);
        assert.deepEqual(
          finalDetail.attempts.map((a) => a.outcome),
          ['FAILED_HTTP', 'TIMED_OUT', 'FAILED_HTTP', 'SUCCEEDED'],
        );

        await app.inject({
          method: 'DELETE',
          url: `/v1/webhooks/subscriptions/${downSubId}`,
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
        });
      } finally {
        await receiver.close();
      }
    });

    test('concurrent worker claims (SKIP LOCKED), crash-before-ack recovery, duplicate delivery handling, and restart recovery', async () => {
      const setup = await setupConsentedAccount(`CONC-${Date.now()}`);
      const seenEventIds = new Map<string, number>();

      const receiver = await startLocalReceiver((_req, rawBody, res) => {
        const parsed = JSON.parse(rawBody) as { event_id: string };
        seenEventIds.set(parsed.event_id, (seenEventIds.get(parsed.event_id) ?? 0) + 1);
        res.statusCode = 200;
        res.end('ack');
      });

      try {
        const subRes = await app.inject({
          method: 'POST',
          url: '/v1/webhooks/subscriptions',
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
          payload: {
            consent_id: setup.consentId,
            callback_url: receiver.url,
            event_types: ['transaction.booked'],
          },
        });
        assert.equal(subRes.statusCode, 201);

        // 1. Restart recovery: book 4 transactions while NO worker exists, then start new worker
        for (let i = 0; i < 4; i += 1) {
          await app.inject({
            method: 'POST',
            url: '/api/banksim/v1/transactions',
            payload: {
              account_id: setup.accountId,
              operation_type: 'UPI_DEBIT',
              amount_paise: String(1000 + i * 100),
              value_date: '2026-12-07',
            },
          });
        }

        // Race TWO concurrent workers against the 4 durable outbox rows using FOR UPDATE SKIP LOCKED
        const workerA = new WebhookDeliveryWorker(
          pool,
          { ...config, webhookWorkerConcurrency: 2 },
          webhookService,
          { workerId: 'worker-A' },
        );
        const workerB = new WebhookDeliveryWorker(
          pool,
          { ...config, webhookWorkerConcurrency: 2 },
          webhookService,
          { workerId: 'worker-B' },
        );

        const [resA, resB] = await Promise.all([workerA.processCycle(), workerB.processCycle()]);
        assert.equal(
          resA.deliveredCount + resB.deliveredCount,
          4,
          JSON.stringify({ resA, resB, seenSize: seenEventIds.size }),
        );
        assert.equal(seenEventIds.size, 4);
        for (const count of seenEventIds.values()) {
          assert.equal(count, 1, 'Concurrent SKIP LOCKED workers must not double-claim healthy deliveries');
        }

        // 2. Crash after HTTP 200 delivery before DB ACK -> lease expires -> restarted worker recovers & redelivers
        const crashingWorker = new WebhookDeliveryWorker(
          pool,
          { ...config, webhookLeaseDurationMs: 250, webhookWorkerConcurrency: 1 },
          webhookService,
          {
            workerId: 'worker-crash-sim',
            beforeAckHook: () => {
              throw new Error('Simulated SIGKILL before DB ACK commit');
            },
          },
        );

        const crashTx = await app.inject({
          method: 'POST',
          url: '/api/banksim/v1/transactions',
          payload: {
            account_id: setup.accountId,
            operation_type: 'UPI_DEBIT',
            amount_paise: '9900',
            value_date: '2026-12-08',
          },
        });
        const crashTxId = JSON.parse(crashTx.body).transaction.id as string;

        const crashCycle = await crashingWorker.processCycle();
        assert.equal(crashCycle.crashHookAbortedCount, 1);

        // Wait past short 250ms lease expiry, then healthy restarted worker reclaims lease & finishes delivery
        await new Promise((r) => setTimeout(r, 320));
        const recoveredWorker = new WebhookDeliveryWorker(
          pool,
          { ...config, webhookLeaseDurationMs: 250 },
          webhookService,
          { workerId: 'worker-restarted' },
        );
        const recCycle = await recoveredWorker.processCycle();
        assert.equal(recCycle.deliveredCount, 1);

        // Receiver saw the crash-recovery event twice (at-least-once) with identical event_id
        const crashCall = receiver.received.find(
          (c) => (c.body.metadata as { transaction_id?: string })?.transaction_id === crashTxId,
        );
        assert.ok(crashCall);
        assert.equal(seenEventIds.get(String(crashCall.body.event_id)), 2);
      } finally {
        await receiver.close();
      }
    });

    test('revoked & expired consent block financial webhook delivery and trigger consent lifecycle events', async () => {
      const setup = await setupConsentedAccount(`REV-${Date.now()}`);
      const receiver = await startLocalReceiver((_req, _body, res) => {
        res.statusCode = 200;
        res.end('ok');
      });

      try {
        const subRes = await app.inject({
          method: 'POST',
          url: '/v1/webhooks/subscriptions',
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
          payload: {
            consent_id: setup.consentId,
            callback_url: receiver.url,
            event_types: ['transaction.booked', 'consent.revoked', 'consent.expired'],
          },
        });
        assert.equal(subRes.statusCode, 201);
        const subId = JSON.parse(subRes.body).subscription.id as string;

        // Queue a financial transaction BEFORE consent revocation, do not run worker yet
        await app.inject({
          method: 'POST',
          url: '/api/banksim/v1/transactions',
          payload: {
            account_id: setup.accountId,
            operation_type: 'UPI_DEBIT',
            amount_paise: '3300',
            value_date: '2026-12-09',
          },
        });

        // Revoke consent BEFORE worker dispatches the pending transaction event
        const revRes = await app.inject({
          method: 'DELETE',
          url: `/v1/consents/${setup.consentId}`,
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
        });
        assert.equal(revRes.statusCode, 200);

        const worker = new WebhookDeliveryWorker(pool, config, webhookService);
        await worker.processCycle();

        // consent.revoked WAS delivered, while queued transaction.booked WAS CANCELLED and never sent!
        const deliveredTypes = receiver.received.map((r) => String(r.body.event_type));
        assert.ok(deliveredTypes.includes('consent.revoked'));
        assert.equal(deliveredTypes.includes('transaction.booked'), false);

        const cancelledRes = await app.inject({
          method: 'GET',
          url: `/v1/webhooks/subscriptions/${subId}/deliveries?status=CANCELLED`,
          headers: {
            'x-banksim-client-id': setup.clientId,
            'x-banksim-client-secret': setup.clientSecret,
          },
        });
        const cancelled = JSON.parse(cancelledRes.body).deliveries as Array<{
          last_error_code: string;
          event_type: string;
        }>;
        assert.equal(cancelled.length, 1);
        assert.equal(cancelled[0].event_type, 'transaction.booked');
        assert.equal(cancelled[0].last_error_code, 'CONSENT_REVOKED');

        // Overdue consent expiry sweep emits consent.expired
        const setup2 = await setupConsentedAccount(`EXP-${Date.now()}`);
        await app.inject({
          method: 'POST',
          url: '/v1/webhooks/subscriptions',
          headers: {
            'x-banksim-client-id': setup2.clientId,
            'x-banksim-client-secret': setup2.clientSecret,
          },
          payload: {
            consent_id: setup2.consentId,
            callback_url: receiver.url,
            event_types: ['consent.expired'],
          },
        });
        await pool.query(
          `UPDATE public.consents SET expires_at = now() - interval '1 minute' WHERE id = $1`,
          [setup2.consentId],
        );

        await worker.processCycle();
        assert.ok(receiver.received.some((r) => r.body.event_type === 'consent.expired'));
      } finally {
        await receiver.close();
      }
    });

    test('automatically emits and delivers signed webhooks during simulation scenarios and month-end clock advance', async () => {
      const receiver = await startLocalReceiver((_req, _body, res) => {
        res.statusCode = 200;
        res.end('ok');
      });

      const simPool = createDatabasePool(dbUrl!);
      const simApp = await buildApp({
        config: { ...config, webhookWorkerPollMs: 40 },
        pool: simPool,
        startWebhookWorker: true,
      });
      let simRunId: string | null = null;

      try {
        // Run deterministic refund_and_reversal simulation across Dec 01 -> Dec 31 (month-end statement!)
        const simRes = await simApp.inject({
          method: 'POST',
          url: '/api/banksim/v1/simulator/scenarios/run',
          headers: { 'x-banksim-simulator-token': ADMIN_TOKEN },
          payload: {
            scenario_name: 'refund_and_reversal',
            persona_type: 'SALARIED_PROFESSIONAL',
            seed: 'webhook-sim-integration-001',
            simulation_key: `sim-wh-${Date.now()}`,
            start_business_date: '2026-12-01',
            days: 5,
            keep_active: true,
          },
        });
        assert.equal(simRes.statusCode, 200, simRes.body);
        const simBody = JSON.parse(simRes.body) as {
          run: { id: string };
          primary_account: { id: string; customer_id: string };
        };
        simRunId = simBody.run.id;

        // Bind a client consent + webhook subscription to the active simulation account, then advance through Dec 31
        const clientRes = await simApp.inject({
          method: 'POST',
          url: '/api/banksim/v1/simulator/clients',
          headers: { 'x-banksim-simulator-token': ADMIN_TOKEN },
          payload: {
            client_id: `sim-wh-client-${Date.now()}`,
            client_name: 'Sim Webhook Observer',
            redirect_uris: ['http://localhost:3000/cb'],
          },
        });
        const { client, client_secret } = JSON.parse(clientRes.body) as {
          client: { client_id: string };
          client_secret: string;
        };

        const cRes = await simApp.inject({
          method: 'POST',
          url: '/v1/consents',
          headers: {
            'x-banksim-client-id': client.client_id,
            'x-banksim-client-secret': client_secret,
          },
          payload: {
            customer_id: simBody.primary_account.customer_id,
            account_ids: [simBody.primary_account.id],
            scopes: ['accounts:read', 'balances:read', 'transactions:read', 'statements:read'],
            data_from_date: '2026-12-01',
            data_to_date: '2026-12-31',
            redirect_uri: 'http://localhost:3000/cb',
            state: 'sim-wh-state-01',
            code_challenge: computePkceS256Challenge(
              'SimWebhookPkceVerifier_1234567890abcdefghijklmnopqrstuvwxyz',
            ),
            code_challenge_method: 'S256',
          },
        });
        const consentId = JSON.parse(cRes.body).consent.id as string;
        await simApp.inject({
          method: 'POST',
          url: `/v1/consents/${consentId}/authorize`,
          payload: { customer_id: simBody.primary_account.customer_id, decision: 'APPROVE' },
        });

        const subRes = await simApp.inject({
          method: 'POST',
          url: '/v1/webhooks/subscriptions',
          headers: {
            'x-banksim-client-id': client.client_id,
            'x-banksim-client-secret': client_secret,
          },
          payload: {
            consent_id: consentId,
            callback_url: receiver.url,
            event_types: [
              'transaction.booked',
              'transaction.reversed',
              'refund.booked',
              'balance.updated',
              'statement.available',
            ],
          },
        });
        assert.equal(subRes.statusCode, 201);

        // Advance simulation clock to 2026-12-31 -> auto-books txns, refunds, reversals, balances & month-end statement!
        const advRes = await simApp.inject({
          method: 'POST',
          url: '/api/banksim/v1/simulator/clock/advance',
          headers: { 'x-banksim-simulator-token': ADMIN_TOKEN },
          payload: { to_date: '2026-12-31' },
        });
        assert.equal(advRes.statusCode, 200, advRes.body);

        // Wait briefly for the automatic in-process WebhookDeliveryWorker to deliver without any manual trigger
        const deadline = Date.now() + 5000;
        let seenTypes = new Set<string>();
        while (Date.now() < deadline) {
          seenTypes = new Set(receiver.received.map((r) => String(r.body.event_type)));
          if (
            seenTypes.has('transaction.booked') &&
            seenTypes.has('balance.updated') &&
            seenTypes.has('statement.available') &&
            (seenTypes.has('refund.booked') || seenTypes.has('transaction.reversed'))
          ) {
            break;
          }
          await new Promise((r) => setTimeout(r, 80));
        }

        assert.ok(seenTypes.has('transaction.booked'));
        assert.ok(seenTypes.has('balance.updated'));
        assert.ok(seenTypes.has('statement.available'));
        assert.ok(seenTypes.has('refund.booked') || seenTypes.has('transaction.reversed'));
      } finally {
        if (simRunId) {
          await pool.query(`UPDATE public.simulation_runs SET status = 'COMPLETED' WHERE id = $1`, [simRunId]);
        }
        await simApp.close();
        await receiver.close();
      }
    });
  },
);
