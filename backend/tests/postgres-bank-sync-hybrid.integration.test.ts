import { createHmac } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { buildApp as buildSpendSenseApp } from '../src/app.js';
import { loadConfig, type BankSyncRuntimeConfig } from '../src/config/index.js';
import { decryptSecretText } from '../src/modules/bank-sync/bank-sync.crypto.js';
import { PgBankSyncRepository } from '../src/modules/bank-sync/bank-sync.repository.js';
import { BankSyncService } from '../src/modules/bank-sync/bank-sync.service.js';
import { BankSyncPollingWorker } from '../src/modules/bank-sync/bank-sync.worker.js';
import { BankSimProvider } from '../src/modules/bank-sync/providers/banksim.provider.js';
import { buildApp as buildBankSimApp } from '../../bank-simulator/src/app.js';
import { loadConfig as loadBankSimConfig } from '../../bank-simulator/src/config/index.js';
import { runMigrations as runBankSimMigrations } from '../../bank-simulator/src/database/migrate.js';
import { createDatabasePool as createBankSimPool } from '../../bank-simulator/src/database/pool.js';

const spendDbUrl = (
  process.env.SPENDSENSE_HYBRID_TEST_DATABASE_URL ||
  process.env.SPENDSENSE_TEST_DATABASE_URL
)?.trim();
const bankSimDbUrl = (
  process.env.BANKSIM_HYBRID_TEST_DATABASE_URL ||
  process.env.BANKSIM_TEST_DATABASE_URL
)?.trim();
const requirePg = process.env.BANKSYNC_REQUIRE_DB === '1';

if (requirePg && (!spendDbUrl || !bankSimDbUrl)) {
  throw new Error(
    'BANKSYNC_REQUIRE_DB=1 set, but SPENDSENSE_HYBRID_TEST_DATABASE_URL / BANKSIM_HYBRID_TEST_DATABASE_URL missing.',
  );
}

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const SUPABASE_MIGRATIONS_DIR = resolve(CURRENT_DIR, '../../supabase/migrations');

const BANKSIM_ADMIN_TOKEN = 'hybrid-e2e-banksim-admin-token-001';
const BANKSIM_JWT_SECRET = 'hybrid-e2e-banksim-jwt-secret-at-least-32-chars';
const BANKSYNC_ENC_KEY = 'hybrid-e2e-spendsense-token-encryption-key-32ch';
const SCHEDULER_TOKEN = 'hybrid-e2e-scheduler-secret-token-01';

async function bootstrapSpendSenseSchema(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE SCHEMA IF NOT EXISTS cron;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      END $$;

      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY,
        email TEXT UNIQUE,
        raw_user_meta_data JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT now()
      );

      CREATE OR REPLACE FUNCTION auth.uid()
      RETURNS UUID LANGUAGE sql STABLE
      AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

      CREATE OR REPLACE FUNCTION auth.role()
      RETURNS TEXT LANGUAGE sql STABLE
      AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'authenticated') $$;

      CREATE TABLE IF NOT EXISTS storage.buckets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        public BOOLEAN DEFAULT FALSE,
        file_size_limit BIGINT,
        allowed_mime_types TEXT[]
      );

      CREATE TABLE IF NOT EXISTS storage.objects (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        bucket_id TEXT,
        name TEXT
      );

      CREATE OR REPLACE FUNCTION storage.foldername(name TEXT)
      RETURNS TEXT[] LANGUAGE sql IMMUTABLE
      AS $$ SELECT string_to_array(name, '/') $$;

      CREATE TABLE IF NOT EXISTS cron.job (
        jobid BIGSERIAL PRIMARY KEY,
        jobname TEXT UNIQUE
      );
      CREATE OR REPLACE FUNCTION cron.schedule(p_name TEXT, p_sched TEXT, p_cmd TEXT)
      RETURNS BIGINT LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END $$;
      CREATE OR REPLACE FUNCTION cron.unschedule(p_name TEXT)
      RETURNS BOOLEAN LANGUAGE plpgsql AS $$ BEGIN RETURN TRUE; END $$;
    `);

    const migrationFiles = readdirSync(SUPABASE_MIGRATIONS_DIR)
      .filter((f) => /^\d{4}_.+\.sql$/.test(f))
      .sort();

    for (const file of migrationFiles) {
      let sql = readFileSync(join(SUPABASE_MIGRATIONS_DIR, file), 'utf8');
      if (file === '0020_supabase_cron_schedules.sql') {
        sql = sql
          .replace(/CREATE EXTENSION IF NOT EXISTS pg_cron;/gi, '')
          .replace(/CREATE EXTENSION IF NOT EXISTS pg_net;/gi, '');
      }
      await client.query(sql);
    }
  } finally {
    client.release();
  }
}

async function waitUntil<T>(
  checkFn: () => Promise<T | null | false>,
  opts: { timeoutMs?: number; intervalMs?: number; label: string },
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 6000;
  const intervalMs = opts.intervalMs ?? 25;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await checkFn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${opts.label}`);
}

describe(
  'SpendSense <-> BankSim Hybrid Webhook + Polling E2E & Fault-Injection Suite (Scenarios A-L)',
  {
    skip:
      !spendDbUrl || !bankSimDbUrl
        ? 'SPENDSENSE_HYBRID_TEST_DATABASE_URL / BANKSIM_HYBRID_TEST_DATABASE_URL not set; skipping PG hybrid suite'
        : false,
  },
  () => {
    let spendPool: Pool;
    let bankSimPool: Pool;
    let bankSimApp: FastifyInstance;
    let bankSimBaseUrl: string;
    let bankSimClientId = 'spendsense-hybrid-client';
    let bankSimClientSecret = '';
    let spendApp: FastifyInstance;
    let spendBaseUrl: string;
    let repo: PgBankSyncRepository;
    let syncCfg: BankSyncRuntimeConfig;
    let bankSimProvider: BankSimProvider;
    let syncService: BankSyncService;
    let worker: BankSyncPollingWorker;

    const demoUserId = '11111111-1111-4111-8111-aaaaaaaaaaa1';
    const secondUserId = '22222222-2222-4222-8222-bbbbbbbbbbb2';
    const realUserId = '33333333-3333-4333-8333-ccccccccccc3';

    const measuredLatencies: {
      webhookToLedgerMs?: number;
      pollingRecoveryMs?: number;
    } = {};

    before(async () => {
      spendPool = new Pool({ connectionString: spendDbUrl! });
      await bootstrapSpendSenseSchema(spendPool);

      await spendPool.query(
        `INSERT INTO auth.users (id, email, raw_user_meta_data)
         VALUES
           ($1, 'hybrid.demo@example.com', '{"full_name":"Hybrid Demo","username":"hybriddemo"}'::jsonb),
           ($2, 'hybrid.second@example.com', '{"full_name":"Hybrid Second","username":"hybridsec"}'::jsonb),
           ($3, 'real.isolated@example.com', '{"full_name":"Real Isolated","username":"realiso"}'::jsonb)`,
        [demoUserId, secondUserId, realUserId],
      );

      // Start BankSim with active webhook delivery worker (fast 40ms tick)
      bankSimPool = createBankSimPool(bankSimDbUrl!);
      await runBankSimMigrations(bankSimPool);
      const bankSimConfig = loadBankSimConfig({
        NODE_ENV: 'test',
        PORT: '4099',
        BANKSIM_DATABASE_URL: bankSimDbUrl,
        BANKSIM_JWT_SECRET,
        BANKSIM_SIMULATOR_ADMIN_TOKEN: BANKSIM_ADMIN_TOKEN,
        BANKSIM_WEBHOOK_WORKER_ENABLED: 'true',
        BANKSIM_WEBHOOK_POLL_MS: '50',
        BANKSIM_WEBHOOK_ALLOWLIST: 'http://127.0.0.1,http://localhost',
      });
      bankSimApp = await buildBankSimApp({
        config: bankSimConfig,
        pool: bankSimPool,
        startWebhookWorker: true,
      });
      const bankSimAddress = await bankSimApp.listen({ port: 0, host: '127.0.0.1' });
      bankSimBaseUrl = bankSimAddress.replace('[::1]', '127.0.0.1');

      const regClientRes = await bankSimApp.inject({
        method: 'POST',
        url: '/api/banksim/v1/simulator/clients',
        headers: { 'x-banksim-simulator-token': BANKSIM_ADMIN_TOKEN },
        payload: {
          client_id: bankSimClientId,
          client_name: 'SpendSense Hybrid Test App',
          redirect_uris: ['http://localhost:3000/callback/banksim'],
        },
      });
      assert.equal(regClientRes.statusCode, 201, regClientRes.body);
      bankSimClientSecret = JSON.parse(regClientRes.body).client_secret as string;

      const baseCfg = loadConfig();
      syncCfg = {
        ...baseCfg.bankSync!,
        enabled: true,
        bankSimProviderEnabled: true,
        allowedUserIds: [demoUserId, secondUserId],
        tokenEncryptionKey: BANKSYNC_ENC_KEY,
        bankSimBaseUrl,
        bankSimClientId,
        bankSimClientSecret,
        defaultBackfillDays: 90,
        defaultPollIntervalSeconds: 900,
        schedulerSecret: SCHEDULER_TOKEN,
        databaseUrl: spendDbUrl,
        webhookRateLimitMax: 500,
        webhookRateLimitWindowMs: 60_000,
      };

      repo = new PgBankSyncRepository(spendPool);
      bankSimProvider = new BankSimProvider({
        baseUrl: bankSimBaseUrl,
        clientId: bankSimClientId,
        clientSecret: bankSimClientSecret,
      });
      syncService = new BankSyncService(repo, syncCfg, [bankSimProvider]);
      worker = new BankSyncPollingWorker(repo, syncService, {
        workerId: 'hybrid-worker-main',
        pollIntervalMs: 60_000, // Keep periodic interval long during webhook tests; tests trigger polls explicitly when needed
        concurrency: 4,
        leaseDurationMs: 15_000,
      });

      spendApp = await buildSpendSenseApp(
        { env: 'test', bankSync: syncCfg },
        async (token) => {
          if (token === 'token-demo') {
            return { userId: demoUserId, email: 'hybrid.demo@example.com', role: 'authenticated', exp: 9999999999 };
          }
          if (token === 'token-second') {
            return { userId: secondUserId, email: 'hybrid.second@example.com', role: 'authenticated', exp: 9999999999 };
          }
          return { userId: realUserId, email: 'real.isolated@example.com', role: 'authenticated', exp: 9999999999 };
        },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { service: syncService, worker },
      );

      const spendAddr = await spendApp.listen({ port: 0, host: '127.0.0.1' });
      spendBaseUrl = spendAddr.replace('[::1]', '127.0.0.1');
      syncCfg.webhookReceiverUrl = `${spendBaseUrl}/api/v1/bank-sync/webhooks/banksim`;

      worker.start();
    });

    after(async () => {
      console.log(
        `[HYBRID BENCHMARK] webhook_to_ledger_ms=${measuredLatencies.webhookToLedgerMs ?? 'n/a'}, polling_recovery_ms=${measuredLatencies.pollingRecoveryMs ?? 'n/a'}`,
      );
      await worker?.stop();
      await spendApp?.close();
      await bankSimApp?.close();
      await spendPool?.end();
    });

    async function createCustomerAndConnectUser(opts: {
      suffix: string;
      userToken?: string;
      withTwoAccounts?: boolean;
      enableWebhook?: boolean;
    }) {
      const custRes = await bankSimApp.inject({
        method: 'POST',
        url: '/api/banksim/v1/customers',
        payload: {
          external_customer_ref: `HYB-${opts.suffix}`,
          full_name: `Hybrid User ${opts.suffix}`,
          email: `hybrid.${opts.suffix.toLowerCase()}@banksim.example`,
          mobile_masked: 'XXXXXX4400',
        },
      });
      assert.equal(custRes.statusCode, 201, custRes.body);
      const customerId = JSON.parse(custRes.body).customer.id as string;

      const today = new Date().toISOString().slice(0, 10);
      const acc1Res = await bankSimApp.inject({
        method: 'POST',
        url: '/api/banksim/v1/accounts',
        payload: {
          customer_id: customerId,
          product_type: 'SAVINGS',
          opening_balance_paise: '1000000',
          opened_business_date: '2026-11-01',
        },
      });
      const acc1Id = JSON.parse(acc1Res.body).account.id as string;
      const extIds = [acc1Id];

      let acc2Id: string | null = null;
      if (opts.withTwoAccounts) {
        const acc2Res = await bankSimApp.inject({
          method: 'POST',
          url: '/api/banksim/v1/accounts',
          payload: {
            customer_id: customerId,
            product_type: 'CURRENT',
            opening_balance_paise: '500000',
            opened_business_date: '2026-11-01',
          },
        });
        acc2Id = JSON.parse(acc2Res.body).account.id as string;
        extIds.push(acc2Id);
      }

      const prevWebhookUrl = syncCfg.webhookReceiverUrl;
      if (opts.enableWebhook === false) {
        syncCfg.webhookReceiverUrl = undefined;
      }

      try {
        const authHeader = { authorization: `Bearer ${opts.userToken ?? 'token-demo'}` };
        const initRes = await spendApp.inject({
          method: 'POST',
          url: '/api/v1/bank-sync/connections/initiate',
          headers: authHeader,
          payload: {
            provider_id: 'banksim',
            external_customer_id: customerId,
            external_account_ids: extIds,
            backfill_days: 90,
            poll_interval_seconds: 900,
          },
        });
        assert.equal(initRes.statusCode, 201, initRes.body);
        const connectionId = JSON.parse(initRes.body).connection.id as string;

        const compRes = await spendApp.inject({
          method: 'POST',
          url: `/api/v1/bank-sync/connections/${connectionId}/authorize`,
          headers: authHeader,
          payload: { external_customer_id: customerId },
        });
        assert.equal(compRes.statusCode, 200, compRes.body);
        const body = JSON.parse(compRes.body);
        // Wait for initial backfill to finish
        await worker.tickOnce();

        return {
          customerId,
          acc1Id,
          acc2Id,
          today,
          connectionId,
          consentId: body.connection.consent_id as string,
          webhookSubscriptionId: body.connection.webhook_subscription_id as string | null,
        };
      } finally {
        syncCfg.webhookReceiverUrl = prevWebhookUrl;
      }
    }

    test('Scenarios A, C, K & Observability: Live signed webhook sync + latency + duplicate delivery idempotency + user correction preservation', async () => {
      const ctx = await createCustomerAndConnectUser({ suffix: `A-${Date.now()}` });
      assert.ok(ctx.webhookSubscriptionId, 'Webhook subscription must auto-register when webhookReceiverUrl is configured');

      // Scenario A: Book real transaction in BankSim -> Outbox -> Signed Webhook -> SpendSense Inbox -> Immediate Sync -> Ledger
      const startMs = performance.now();
      const bookRes = await bankSimApp.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: ctx.acc1Id,
          operation_type: 'UPI_DEBIT',
          amount_paise: '34500',
          narration: 'UPI/DR/SWIGGY-LIVE-WEBHOOK',
          value_date: ctx.today,
        },
      });
      assert.equal(bookRes.statusCode, 201, bookRes.body);
      const bankSimTxId = JSON.parse(bookRes.body).transaction.external_transaction_id as string;

      const syncedRow = await waitUntil(
        async () => {
          const res = await spendPool.query<{ id: string; amount_paise: string; notes: string | null }>(
            `SELECT t.id, t.amount_paise::text, t.notes
             FROM public.bank_external_transactions bet
             JOIN public.transactions t ON t.id = bet.internal_transaction_id
             WHERE bet.connection_id = $1 AND bet.external_transaction_id = $2`,
            [ctx.connectionId, bankSimTxId],
          );
          return res.rows[0] ?? null;
        },
        { label: 'Scenario A webhook-driven ledger import', timeoutMs: 7000 },
      );
      measuredLatencies.webhookToLedgerMs = Math.round(performance.now() - startMs);
      assert.equal(syncedRow.amount_paise, '34500');

      // Scenario K: Edit user notes & necessity on imported transaction, then trigger re-sync -> user edits MUST be preserved
      await spendPool.query(
        `UPDATE public.transactions
         SET notes = 'Team Friday lunch preserved', necessity = 'luxury'
         WHERE id = $1 AND user_id = $2`,
        [syncedRow.id, demoUserId],
      );

      // Scenario C: Replay identical signed webhook envelope directly to receiver (with spoofed payload user_id) -> 200 duplicate, 0 new jobs/txns
      const inboxRes = await spendPool.query<{
        event_id: string;
        event_type: string;
        consent_id: string;
        external_account_id: string;
      }>(
        `SELECT event_id, event_type, consent_id, external_account_id
         FROM public.bank_webhook_inbox
         WHERE connection_id = $1
         ORDER BY received_at DESC
         LIMIT 1`,
        [ctx.connectionId],
      );
      assert.equal(inboxRes.rowCount, 1);
      const firstEvt = inboxRes.rows[0];

      const secRes = await spendPool.query<{ webhook_secret_enc: string }>(
        'SELECT webhook_secret_enc FROM public.bank_connections WHERE id = $1',
        [ctx.connectionId],
      );
      const secret = decryptSecretText(secRes.rows[0].webhook_secret_enc, BANKSYNC_ENC_KEY);

      const jobCountBefore = Number(
        (
          await spendPool.query<{ cnt: string }>(
            'SELECT count(*)::text AS cnt FROM public.bank_sync_jobs WHERE connection_id = $1',
            [ctx.connectionId],
          )
        ).rows[0].cnt,
      );

      const dupTs = Math.floor(Date.now() / 1000);
      const dupPayload = JSON.stringify({
        event_id: firstEvt.event_id,
        event_type: firstEvt.event_type,
        schema_version: '1.0',
        sequence: '999',
        occurred_at: new Date().toISOString(),
        account_id: firstEvt.external_account_id,
        consent_id: firstEvt.consent_id,
        user_id: realUserId, // Spoof attempt — must be ignored
        simulated: true,
        metadata: { status: 'BOOKED' },
      });
      const dupSig = createHmac('sha256', secret)
        .update(`${dupTs}.${firstEvt.event_id}.${firstEvt.event_type}.${dupPayload}`, 'utf8')
        .digest('hex');

      const dupRes = await spendApp.inject({
        method: 'POST',
        url: '/api/v1/bank-sync/webhooks/banksim',
        headers: {
          'content-type': 'application/json',
          'x-banksim-event-id': firstEvt.event_id,
          'x-banksim-event-type': firstEvt.event_type,
          'x-banksim-timestamp': String(dupTs),
          'x-banksim-signature-version': 'v1',
          'x-banksim-signature': `t=${dupTs},v1=${dupSig}`,
          'x-banksim-simulated-data': 'true',
          'x-banksim-environment': 'sandbox',
        },
        payload: dupPayload,
      });
      assert.equal(dupRes.statusCode, 200, dupRes.body);
      const dupBody = JSON.parse(dupRes.body);
      assert.equal(dupBody.duplicate, true);
      assert.equal(dupBody.action, 'DUPLICATE');

      const jobCountAfter = Number(
        (
          await spendPool.query<{ cnt: string }>(
            'SELECT count(*)::text AS cnt FROM public.bank_sync_jobs WHERE connection_id = $1',
            [ctx.connectionId],
          )
        ).rows[0].cnt,
      );
      assert.equal(jobCountAfter, jobCountBefore, 'Duplicate webhook must create 0 new sync jobs');

      // Manual sync check (Scenario K continued): re-run sync & ensure notes/necessity preserved
      await spendApp.inject({
        method: 'POST',
        url: `/api/v1/bank-sync/connections/${ctx.connectionId}/sync`,
        headers: { authorization: 'Bearer token-demo' },
      });
      await worker.tickOnce();

      const afterRes = await spendPool.query<{ notes: string | null; necessity: string | null }>(
        'SELECT notes, necessity::text FROM public.transactions WHERE id = $1',
        [syncedRow.id],
      );
      assert.equal(afterRes.rows[0].notes, 'Team Friday lunch preserved');
      assert.equal(afterRes.rows[0].necessity, 'luxury');

      // Observability & Admin isolation check
      const statusRes = await spendApp.inject({
        method: 'GET',
        url: '/api/v1/bank-sync/status',
        headers: { authorization: 'Bearer token-demo' },
      });
      assert.equal(statusRes.statusCode, 200);
      const statusJson = JSON.parse(statusRes.body);
      const connHealth = statusJson.connections.find(
        (c: { connection_id: string }) => c.connection_id === ctx.connectionId,
      );
      assert.ok(connHealth);
      assert.equal(connHealth.webhook_status, 'ACTIVE');
      assert.ok(connHealth.last_webhook_received_at);
      assert.ok(connHealth.last_attempted_sync_at);
      assert.ok(connHealth.last_synced_at);
      assert.ok(connHealth.consent_expires_at);

      const telemetryRes = await spendApp.inject({
        method: 'GET',
        url: '/api/v1/bank-sync/telemetry',
        headers: { 'x-banksync-scheduler-token': SCHEDULER_TOKEN },
      });
      assert.equal(telemetryRes.statusCode, 200);
      const rawTelText = telemetryRes.body;
      const telemetryJson = JSON.parse(rawTelText);
      assert.ok(telemetryJson.connections_total >= 1);
      assert.ok(telemetryJson.webhooks_active >= 1);
      // Verify strict admin/telemetry isolation: zero private tx amounts/notes/secrets
      assert.equal(rawTelText.includes('Team Friday lunch preserved'), false);
      assert.equal(rawTelText.includes(secret), false);
      assert.equal(rawTelText.includes('34500'), false);
    });

    test('Scenarios B & E: Webhooks disabled (polling recovery) and SpendSense downtime catch-up on restart', async () => {
      // Scenario B: connection without webhook subscription -> autonomous polling catches up
      const ctx = await createCustomerAndConnectUser({
        suffix: `BE-${Date.now()}`,
        enableWebhook: false,
      });
      assert.equal(ctx.webhookSubscriptionId ?? null, null);

      const pollStartMs = performance.now();
      const pollBook = await bankSimApp.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: ctx.acc1Id,
          operation_type: 'UPI_DEBIT',
          amount_paise: '19900',
          narration: 'UPI/DR/POLLING-FALLBACK',
          value_date: ctx.today,
        },
      });
      assert.equal(pollBook.statusCode, 201);
      const pollTxExtId = JSON.parse(pollBook.body).transaction.external_transaction_id as string;

      // Make next_sync_at immediately due & run worker poll tick
      await spendPool.query('UPDATE public.bank_connections SET next_sync_at = now() - interval \'1 second\' WHERE id = $1', [
        ctx.connectionId,
      ]);
      await worker.tickOnce();
      measuredLatencies.pollingRecoveryMs = Math.round(performance.now() - pollStartMs);

      const recovered = await spendPool.query<{ id: string }>(
        `SELECT internal_transaction_id AS id
         FROM public.bank_external_transactions
         WHERE connection_id = $1 AND external_transaction_id = $2`,
        [ctx.connectionId, pollTxExtId],
      );
      assert.equal(recovered.rowCount, 1);

      // Scenario E: Worker stopped (simulating SpendSense outage) while transactions arrive, plus failed dead webhook delivery -> catches up on restart
      await worker.stop();
      const outageTxIds: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const res = await bankSimApp.inject({
          method: 'POST',
          url: '/api/banksim/v1/transactions',
          payload: {
            account_id: ctx.acc1Id,
            operation_type: 'UPI_DEBIT',
            amount_paise: String(5000 + i * 100),
            narration: `UPI/DR/OUTAGE-TX-${i}`,
            value_date: ctx.today,
          },
        });
        outageTxIds.push(JSON.parse(res.body).transaction.external_transaction_id as string);
      }

      // Worker restarts & scheduled poll comes due -> all 3 recovered seamlessly
      worker.start();
      await spendPool.query('UPDATE public.bank_connections SET next_sync_at = now() - interval \'1 second\' WHERE id = $1', [
        ctx.connectionId,
      ]);
      await worker.tickOnce();

      const syncedAfterOutage = await spendPool.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
         FROM public.bank_external_transactions
         WHERE connection_id = $1 AND external_transaction_id = ANY($2::text[])`,
        [ctx.connectionId, outageTxIds],
      );
      assert.equal(Number(syncedAfterOutage.rows[0].cnt), 3);
    });

    test('Scenarios D & F: Coalescing & dirty_sync_pending mid-sync race + crash-before-complete lease recovery', async () => {
      const ctx = await createCustomerAndConnectUser({
        suffix: `DF-${Date.now()}`,
        enableWebhook: true,
      });

      const secRes = await spendPool.query<{ webhook_secret_enc: string }>(
        'SELECT webhook_secret_enc FROM public.bank_connections WHERE id = $1',
        [ctx.connectionId],
      );
      const secret = decryptSecretText(secRes.rows[0].webhook_secret_enc, BANKSYNC_ENC_KEY);

      // Pause background auto ticks so we can inject exact concurrency states cleanly
      await worker.stop();

      // Scenario D: Insert an active RUNNING job lock manually to simulate sync currently in flight
      const runningJobId = uuidv7();
      await spendPool.query(
        `INSERT INTO public.bank_sync_jobs (
           id, user_id, connection_id, job_type, status, scheduled_for, started_at, lease_owner, lease_expires_at
         ) VALUES (
           $1, $2, $3, 'INCREMENTAL_POLL', 'RUNNING', now(), now(), 'simulated-inflight-worker', now() + interval '30 seconds'
         )`,
        [runningJobId, demoUserId, ctx.connectionId],
      );

      // Partial unique index MUST block a second concurrent RUNNING job on the same connection
      await assert.rejects(
        () =>
          spendPool.query(
            `INSERT INTO public.bank_sync_jobs (id, user_id, connection_id, job_type, status, scheduled_for)
             VALUES ($1, $2, $3, 'WEBHOOK_TRIGGERED', 'RUNNING', now())`,
            [uuidv7(), demoUserId, ctx.connectionId],
          ),
        /uq_bank_sync_one_active_running_per_conn/,
      );

      // Send a signed webhook while RUNNING job is active -> sets dirty_sync_pending = TRUE without failing or spawning second RUNNING job
      const tsMid = Math.floor(Date.now() / 1000);
      const midEvtId = `evt-mid-sync-${Date.now()}`;
      const midPayload = JSON.stringify({
        event_id: midEvtId,
        event_type: 'transaction.booked',
        schema_version: '1.0',
        sequence: '701',
        occurred_at: new Date().toISOString(),
        account_id: ctx.acc1Id,
        consent_id: ctx.consentId,
        simulated: true,
      });
      const midSig = createHmac('sha256', secret)
        .update(`${tsMid}.${midEvtId}.transaction.booked.${midPayload}`, 'utf8')
        .digest('hex');

      const midRes = await spendApp.inject({
        method: 'POST',
        url: '/api/v1/bank-sync/webhooks/banksim',
        headers: {
          'content-type': 'application/json',
          'x-banksim-event-id': midEvtId,
          'x-banksim-event-type': 'transaction.booked',
          'x-banksim-timestamp': String(tsMid),
          'x-banksim-signature-version': 'v1',
          'x-banksim-signature': `t=${tsMid},v1=${midSig}`,
        },
        payload: midPayload,
      });
      assert.equal(midRes.statusCode, 202, midRes.body);
      assert.equal(JSON.parse(midRes.body).action, 'MARKED_DIRTY');

      const dirtyCheck = await spendPool.query<{ dirty_sync_pending: boolean }>(
        'SELECT dirty_sync_pending FROM public.bank_connections WHERE id = $1',
        [ctx.connectionId],
      );
      assert.equal(dirtyCheck.rows[0].dirty_sync_pending, true);

      // Completing RUNNING job must clear dirty_sync_pending AND atomically enqueue 1 follow-up PENDING job
      await repo.completeJob({
        jobId: runningJobId,
        workerId: 'simulated-inflight-worker',
        userId: demoUserId,
        status: 'SUCCEEDED',
        pagesFetched: 1,
        transactionsIngested: 0,
        transactionsDeduped: 0,
        pendingStaged: 0,
        reconciliationFlagged: 0,
      });

      const followUpRes = await spendPool.query<{ id: string; job_type: string; status: string }>(
        `SELECT id, job_type, status
         FROM public.bank_sync_jobs
         WHERE connection_id = $1 AND status = 'PENDING'`,
        [ctx.connectionId],
      );
      assert.equal(followUpRes.rowCount, 1);
      assert.equal(followUpRes.rows[0].job_type, 'WEBHOOK_TRIGGERED');

      // Scenario F: Inject crash AFTER persisting a transaction BEFORE completeJob -> peer reclaims expired lease with 0 duplicates
      const fBook = await bankSimApp.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: ctx.acc1Id,
          operation_type: 'UPI_DEBIT',
          amount_paise: '88800',
          narration: 'UPI/DR/CRASH-RECOVERY-TEST',
          value_date: ctx.today,
        },
      });
      const fExtId = JSON.parse(fBook.body).transaction.external_transaction_id as string;

      const crashingService = new BankSyncService(repo, syncCfg, [bankSimProvider], {
        beforeCompleteJobHook: async () => {
          throw new Error('SIMULATED_PROCESS_CRASH_AFTER_DB_COMMIT');
        },
      });
      const claimedByCrasher = await repo.claimNextJobs('worker-crasher', 2, 100);
      assert.equal(claimedByCrasher.length, 1);

      // Note: executeClaimedJob catches internal errors & calls completeJob only for DomainErrors/unhandled in try — wait:
      // if an error throws inside beforeCompleteJobHook, catch block inside executeClaimedJob would call completeJob UNLESS we verify crash WITHOUT calling completeJob!
      // Let's simulate the exact hard-SIGKILL right after persist by letting hook force-throw, then leaving lease expired?
      // Actually catch block marks PENDING retry if error is non-fatal, OR to simulate true hard SIGKILL (no completeJob call at all!), run commit + throw before catch? Even cleaner: verify lease expiration recovery directly by leaving job RUNNING with expired lease while transaction already persisted!
      await crashingService.executeClaimedJob(claimedByCrasher[0], 'worker-crasher');
      // Force the job back to RUNNING with expired lease to simulate hard SIGKILL before completeJob
      await spendPool.query(
        `UPDATE public.bank_sync_jobs
         SET status = 'RUNNING',
             lease_owner = 'worker-crasher',
             lease_expires_at = now() - interval '5 seconds',
             finished_at = NULL
         WHERE id = $1`,
        [claimedByCrasher[0].jobId],
      );

      // Peer worker recovers expired lease
      const peerWorker = new BankSyncPollingWorker(repo, syncService, {
        workerId: 'worker-peer-recovery',
        concurrency: 2,
        leaseDurationMs: 15_000,
      });
      const peerStats = await peerWorker.tickOnce();
      assert.equal(peerStats.jobsClaimed, 1);
      assert.equal(peerStats.jobsSucceeded, 1);

      const finalRows = await spendPool.query<{ id: string }>(
        `SELECT id FROM public.bank_external_transactions
         WHERE connection_id = $1 AND external_transaction_id = $2`,
        [ctx.connectionId, fExtId],
      );
      assert.equal(finalRows.rowCount, 1, 'Recovered transaction must exist exactly once');

      worker.start();
    });

    test('Scenarios G, H, I: Concurrent same-date burst, PENDING->BOOKED settlement, and reversal/refund reconciliation', async () => {
      const ctx = await createCustomerAndConnectUser({
        suffix: `GHI-${Date.now()}`,
        enableWebhook: false,
      });

      // Scenario G: 5 concurrent transactions on identical timestamp/date
      const burstResults = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          bankSimApp.inject({
            method: 'POST',
            url: '/api/banksim/v1/transactions',
            payload: {
              account_id: ctx.acc1Id,
              operation_type: 'UPI_DEBIT',
              amount_paise: String(1100 + idx * 100),
              narration: `UPI/DR/BURST-${idx}`,
              value_date: ctx.today,
            },
          }),
        ),
      );
      const burstExtIds = burstResults.map(
        (r) => JSON.parse(r.body).transaction.external_transaction_id as string,
      );

      // Scenario H: Create PENDING tx -> sync (must be staged only) -> settle -> sync (must book into ledger)
      const pendRes = await bankSimApp.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: ctx.acc1Id,
          operation_type: 'UPI_DEBIT',
          amount_paise: '44400',
          narration: 'UPI/DR/PENDING-FLIGHT',
          value_date: ctx.today,
          initial_status: 'PENDING',
        },
      });
      const pendTx = JSON.parse(pendRes.body).transaction;

      await spendPool.query('UPDATE public.bank_connections SET next_sync_at = now() - interval \'1 second\' WHERE id = $1', [
        ctx.connectionId,
      ]);
      await worker.tickOnce();

      const stagedCheck = await spendPool.query<{ status: string; internal_transaction_id: string | null }>(
        `SELECT status, internal_transaction_id
         FROM public.bank_external_transactions
         WHERE connection_id = $1 AND external_transaction_id = $2`,
        [ctx.connectionId, pendTx.external_transaction_id],
      );
      assert.equal(stagedCheck.rows[0].status, 'PENDING');
      assert.equal(stagedCheck.rows[0].internal_transaction_id, null);

      const settleRes = await bankSimApp.inject({
        method: 'POST',
        url: `/api/banksim/v1/transactions/${pendTx.id}/settle`,
        payload: {},
      });
      assert.equal(settleRes.statusCode, 200, settleRes.body);

      // Scenario I: Reverse one burst transaction -> links compensating credit via reversal_of
      const firstBurstProvId = JSON.parse(burstResults[0].body).transaction.id as string;
      const revRes = await bankSimApp.inject({
        method: 'POST',
        url: `/api/banksim/v1/transactions/${firstBurstProvId}/reverse`,
        payload: { reason: 'Merchant cancelled burst order' },
      });
      assert.equal(revRes.statusCode, 200, revRes.body);

      await spendPool.query('UPDATE public.bank_connections SET next_sync_at = now() - interval \'1 second\' WHERE id = $1', [
        ctx.connectionId,
      ]);
      await worker.tickOnce();

      const burstImported = await spendPool.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
         FROM public.bank_external_transactions
         WHERE connection_id = $1 AND external_transaction_id = ANY($2::text[])`,
        [ctx.connectionId, burstExtIds],
      );
      assert.equal(Number(burstImported.rows[0].cnt), 5, 'All 5 concurrent same-date transactions preserved');

      const settledCheck = await spendPool.query<{ status: string; internal_transaction_id: string | null }>(
        `SELECT status, internal_transaction_id
         FROM public.bank_external_transactions
         WHERE connection_id = $1 AND external_transaction_id = $2`,
        [ctx.connectionId, pendTx.external_transaction_id],
      );
      assert.equal(settledCheck.rows[0].status, 'BOOKED');
      assert.ok(settledCheck.rows[0].internal_transaction_id);

      const revLinkCheck = await spendPool.query<{ relationship: string }>(
        `SELECT relationship
         FROM public.transaction_links
         WHERE user_id = $1 AND relationship = 'reversal_of'`,
        [demoUserId],
      );
      assert.ok((revLinkCheck.rowCount ?? 0) >= 1, 'Reversal must auto-link via reversal_of');
    });

    test('Scenarios J & L: Consent revocation halts further acquisition/webhooks and simulated ledger remains isolated from real users', async () => {
      const ctx = await createCustomerAndConnectUser({
        suffix: `JL-${Date.now()}`,
        userToken: 'token-second',
        enableWebhook: true,
      });

      // Scenario J: Revoke via SpendSense endpoint
      const revRes = await spendApp.inject({
        method: 'DELETE',
        url: `/api/v1/bank-sync/connections/${ctx.connectionId}`,
        headers: { authorization: 'Bearer token-second' },
        payload: { reason: 'User disconnected sandbox bank' },
      });
      assert.equal(revRes.statusCode, 200, revRes.body);
      const revBody = JSON.parse(revRes.body).connection;
      assert.equal(revBody.connection_status, 'DISCONNECTED');
      assert.equal(revBody.consent_status, 'REVOKED');

      const credsAndSecret = await spendPool.query<{
        credentials_enc: string | null;
        webhook_secret_enc: string | null;
      }>(
        'SELECT credentials_enc, webhook_secret_enc FROM public.bank_connections WHERE id = $1',
        [ctx.connectionId],
      );
      assert.equal(credsAndSecret.rows[0].credentials_enc, null);
      assert.equal(credsAndSecret.rows[0].webhook_secret_enc, null);

      // Manual sync after revocation must fail cleanly (409)
      const manualAfterRevoke = await spendApp.inject({
        method: 'POST',
        url: `/api/v1/bank-sync/connections/${ctx.connectionId}/sync`,
        headers: { authorization: 'Bearer token-second' },
      });
      assert.equal(manualAfterRevoke.statusCode, 409);

      // Scenario L: Real user ledger & balance RPCs stay completely isolated from simulated data
      const client = await spendPool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [realUserId]);
        await client.query(`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`);

        const balRes = await client.query<{ fn_account_balances: { current_online_paise: number } }>(
          'SELECT public.fn_account_balances()',
        );
        assert.equal(balRes.rows[0].fn_account_balances.current_online_paise, 0);

        const dashRes = await client.query<{
          fn_dashboard_summary: { income_paise: number; expenses_paise: number; total_active_transaction_count: number };
        }>('SELECT public.fn_dashboard_summary(NULL, NULL)');
        assert.equal(dashRes.rows[0].fn_dashboard_summary.total_active_transaction_count, 0);
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    });
  },
);
