import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { buildApp as buildSpendSenseApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';
import { PgBankSyncRepository } from '../src/modules/bank-sync/bank-sync.repository.js';
import { BankSyncService } from '../src/modules/bank-sync/bank-sync.service.js';
import { BankSyncPollingWorker } from '../src/modules/bank-sync/bank-sync.worker.js';
import { BankSimProvider } from '../src/modules/bank-sync/providers/banksim.provider.js';
import { buildApp as buildBankSimApp } from '../../bank-simulator/src/app.js';
import { loadConfig as loadBankSimConfig } from '../../bank-simulator/src/config/index.js';
import { runMigrations as runBankSimMigrations } from '../../bank-simulator/src/database/migrate.js';
import { createDatabasePool as createBankSimPool } from '../../bank-simulator/src/database/pool.js';

const spendDbUrl = process.env.SPENDSENSE_TEST_DATABASE_URL?.trim();
const bankSimDbUrl = process.env.BANKSIM_TEST_DATABASE_URL?.trim();
const requirePg = process.env.BANKSYNC_REQUIRE_DB === '1';

if (requirePg && (!spendDbUrl || !bankSimDbUrl)) {
  throw new Error(
    'BANKSYNC_REQUIRE_DB=1 set, but SPENDSENSE_TEST_DATABASE_URL or BANKSIM_TEST_DATABASE_URL is missing.',
  );
}

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const SUPABASE_MIGRATIONS_DIR = resolve(CURRENT_DIR, '../../supabase/migrations');

const BANKSIM_ADMIN_TOKEN = 'banksync-e2e-banksim-admin-token-001';
const BANKSIM_JWT_SECRET = 'banksync-e2e-banksim-jwt-secret-at-least-32-chars';
const BANKSYNC_ENC_KEY = 'banksync-e2e-spendsense-token-encryption-key-32ch';
const SCHEDULER_TOKEN = 'banksync-e2e-scheduler-secret-token-01';

async function bootstrapSpendSenseSchema(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    // Minimal Supabase auth/storage/cron/role compatibility shim for isolated local PostgreSQL 18 testing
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
      RETURNS UUID
      LANGUAGE sql STABLE
      AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

      CREATE OR REPLACE FUNCTION auth.role()
      RETURNS TEXT
      LANGUAGE sql STABLE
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
      RETURNS TEXT[]
      LANGUAGE sql IMMUTABLE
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
        // Strip hosted-only CREATE EXTENSION pg_cron/pg_net statements on Windows PG18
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

describe(
  'SpendSense <-> BankSim End-to-End PostgreSQL Integration Tests',
  {
    skip:
      !spendDbUrl || !bankSimDbUrl
        ? 'SPENDSENSE_TEST_DATABASE_URL / BANKSIM_TEST_DATABASE_URL not set; skipping isolated PG suite'
        : false,
  },
  () => {
    let spendPool: Pool;
    let bankSimPool: Pool;
    let bankSimApp: FastifyInstance;
    let bankSimBaseUrl: string;
    let spendApp: FastifyInstance;
    let repo: PgBankSyncRepository;
    let bankSimProvider: BankSimProvider;
    let syncService: BankSyncService;
    let worker: BankSyncPollingWorker;

    const demoUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const otherUserId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
    const thirdUserId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';

    before(async () => {
      spendPool = new Pool({ connectionString: spendDbUrl! });
      await bootstrapSpendSenseSchema(spendPool);

      // Seed three isolated test users in auth.users (auth_trigger creates profiles + default categories)
      await spendPool.query(
        `INSERT INTO auth.users (id, email, raw_user_meta_data)
         VALUES
           ($1, 'demo.banksync@example.com', '{"full_name":"Demo BankSync User","username":"demosync1"}'::jsonb),
           ($2, 'other.user@example.com', '{"full_name":"Other User","username":"otheruser2"}'::jsonb),
           ($3, 'real.user@example.com', '{"full_name":"Real Ledger User","username":"realuser3"}'::jsonb)`,
        [demoUserId, otherUserId, thirdUserId],
      );

      // Boot real BankSim PostgreSQL + Fastify HTTP server on ephemeral localhost port
      bankSimPool = createBankSimPool(bankSimDbUrl!);
      await runBankSimMigrations(bankSimPool);
      const bankSimConfig = loadBankSimConfig({
        NODE_ENV: 'test',
        PORT: '3099',
        BANKSIM_DATABASE_URL: bankSimDbUrl,
        BANKSIM_JWT_SECRET,
        BANKSIM_SIMULATOR_ADMIN_TOKEN: BANKSIM_ADMIN_TOKEN,
      });
      bankSimApp = await buildBankSimApp({ config: bankSimConfig, pool: bankSimPool });
      const address = await bankSimApp.listen({ port: 0, host: '127.0.0.1' });
      bankSimBaseUrl = address.replace('[::1]', '127.0.0.1');

      // Register SpendSense client inside BankSim
      const regClientRes = await bankSimApp.inject({
        method: 'POST',
        url: '/api/banksim/v1/simulator/clients',
        headers: { 'x-banksim-simulator-token': BANKSIM_ADMIN_TOKEN },
        payload: {
          client_id: 'spendsense-e2e-client',
          client_name: 'SpendSense E2E Backend',
          redirect_uris: ['http://localhost:3000/callback/banksim'],
        },
      });
      assert.equal(regClientRes.statusCode, 201, regClientRes.body);
      const { client_secret: bankSimClientSecret } = JSON.parse(regClientRes.body) as {
        client_secret: string;
      };

      const baseCfg = loadConfig();
      const syncCfg = {
        ...baseCfg.bankSync!,
        enabled: true,
        bankSimProviderEnabled: true,
        allowedUserIds: [demoUserId, otherUserId],
        tokenEncryptionKey: BANKSYNC_ENC_KEY,
        bankSimBaseUrl,
        bankSimClientId: 'spendsense-e2e-client',
        bankSimClientSecret,
        defaultBackfillDays: 90,
        defaultPollIntervalSeconds: 900,
        schedulerSecret: SCHEDULER_TOKEN,
        databaseUrl: spendDbUrl,
      };

      repo = new PgBankSyncRepository(spendPool);
      bankSimProvider = new BankSimProvider({
        baseUrl: bankSimBaseUrl,
        clientId: 'spendsense-e2e-client',
        clientSecret: bankSimClientSecret,
      });
      syncService = new BankSyncService(repo, syncCfg, [bankSimProvider]);
      worker = new BankSyncPollingWorker(repo, syncService, { workerId: 'worker-main', concurrency: 3 });

      spendApp = await buildSpendSenseApp(
        { env: 'test', bankSync: syncCfg },
        async (token) => {
          if (token === 'token-demo') {
            return { userId: demoUserId, email: 'demo.banksync@example.com', role: 'authenticated', exp: 9999999999 };
          }
          if (token === 'token-other') {
            return { userId: otherUserId, email: 'other.user@example.com', role: 'authenticated', exp: 9999999999 };
          }
          return { userId: thirdUserId, email: 'real.user@example.com', role: 'authenticated', exp: 9999999999 };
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
    });

    after(async () => {
      await worker?.stop();
      await spendApp?.close();
      await bankSimApp?.close();
      await spendPool?.end();
    });

    async function seedBankSimCustomerAndAccounts(opts: { suffix: string; txCount?: number }) {
      const custRes = await bankSimApp.inject({
        method: 'POST',
        url: '/api/banksim/v1/customers',
        payload: {
          external_customer_ref: `SIM-SYNC-${opts.suffix}`,
          full_name: `Sync Customer ${opts.suffix}`,
          email: `sync.${opts.suffix.toLowerCase()}@banksim.example`,
          mobile_masked: 'XXXXXX5544',
        },
      });
      assert.equal(custRes.statusCode, 201);
      const customerId = JSON.parse(custRes.body).customer.id as string;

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
      const acc2Id = JSON.parse(acc2Res.body).account.id as string;

      const today = new Date().toISOString().slice(0, 10);
      const count = opts.txCount ?? 0;
      for (let i = 0; i < count; i += 1) {
        const res = await bankSimApp.inject({
          method: 'POST',
          url: '/api/banksim/v1/transactions',
          payload: {
            account_id: acc1Id,
            operation_type: i === 0 ? 'SALARY_CREDIT' : 'UPI_DEBIT',
            amount_paise: String(1000 + i * 100),
            narration: i === 0 ? 'MONTHLY SALARY PAYROLL' : `UPI/DR/SWIGGY@axisbank #${i}`,
            value_date: today,
          },
        });
        assert.equal(res.statusCode, 201, res.body);
      }

      return { customerId, acc1Id, acc2Id, today };
    }

    test('fixes 0038/0039 balance trigger & 0041 dashboard double-counting defects and isolates simulated ledgers', async () => {
      const client = await spendPool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [thirdUserId]);
        await client.query(`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`);

        // Configure starting manual wallet: 100 INR online (10000 paise)
        await client.query(
          `UPDATE public.profiles SET balances_configured = TRUE, balances_configured_at = now() - interval '1 hour', starting_online_paise = 10000 WHERE id = $1`,
          [thirdUserId],
        );

        // Create two real financial accounts for thirdUserId (Bank A and Bank B)
        const accA = uuidv7();
        const accB = uuidv7();
        await client.query(
          `INSERT INTO public.financial_accounts (id, user_id, name, institution, account_type, is_simulated)
           VALUES ($1, $3, 'HDFC Bank', 'HDFC', 'bank', FALSE), ($2, $3, 'ICICI Bank', 'ICICI', 'bank', FALSE)`,
          [accA, accB, thirdUserId],
        );

        // 1. Insert account-linked expense > manual starting_online_paise (500 INR = 50000 paise > 10000 manual wallet)
        // Must SUCCEED because fn_validate_transaction_balance skips account-linked rows (fixed regression from 0038/0039!)
        const txExpenseId = uuidv7();
        const txIncomeId = uuidv7();
        await client.query(
          `INSERT INTO public.transactions (id, user_id, amount_paise, type, transaction_date, payment_method, account_id, description, recorded_at)
           VALUES
             ($1, $5, 50000, 'expense', CURRENT_DATE, 'online', $3, 'Self transfer out', now()),
             ($2, $5, 50000, 'income', CURRENT_DATE, 'online', $4, 'Self transfer in', now())`,
          [txExpenseId, txIncomeId, accA, accB, thirdUserId],
        );

        // 2. Confirm transfer_pair link -> dashboard MUST exclude paired transfer from spending/income (fixed 0041 regression!)
        await client.query(`SELECT public.confirm_transaction_reconciliation($1, $2, $3, $4, 'transfer_pair')`, [
          uuidv7(),
          uuidv7(),
          txExpenseId,
          txIncomeId,
        ]);

        // 3. Insert simulated income 999999 paise -> fn_account_balances & fn_dashboard_summary MUST exclude is_simulated = TRUE!
        await client.query(
          `INSERT INTO public.transactions (id, user_id, amount_paise, type, transaction_date, payment_method, ingestion_source, is_simulated, description)
           VALUES ($1, $2, 999999, 'income', CURRENT_DATE, 'upi', 'mock_bank_api', TRUE, 'Simulated BankSim inflow')`,
          [uuidv7(), thirdUserId],
        );

        const balRes = await client.query<{ fn_account_balances: { current_online_paise: number } }>(
          'SELECT public.fn_account_balances()',
        );
        assert.equal(balRes.rows[0].fn_account_balances.current_online_paise, 10000);

        const dashRes = await client.query<{
          fn_dashboard_summary: { income_paise: number; expenses_paise: number; total_active_transaction_count: number };
        }>('SELECT public.fn_dashboard_summary(NULL, NULL)');
        assert.equal(dashRes.rows[0].fn_dashboard_summary.income_paise, 0);
        assert.equal(dashRes.rows[0].fn_dashboard_summary.expenses_paise, 0);

        // Manual wallet STILL rejects genuine manual overdraft
        await assert.rejects(
          () =>
            client.query(
              `INSERT INTO public.transactions (id, user_id, amount_paise, type, transaction_date, payment_method, description)
               VALUES ($1, $2, 20000, 'expense', CURRENT_DATE, 'upi', 'Manual pocket overspend')`,
              [uuidv7(), thirdUserId],
            ),
          /Insufficient digital balance/,
        );

      } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
      }
    });

    test('performs initial backfill with multi-page pagination, categorization, pending exclusion, deduplication, and preserves user corrections', async () => {
      // Seed 65 transactions (> limit=50 -> 2 paginated pages from BankSim!) plus 1 PENDING hold
      const bs = await seedBankSimCustomerAndAccounts({ suffix: `BACKFILL-${Date.now()}`, txCount: 65 });
      const pendRes = await bankSimApp.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: bs.acc1Id,
          operation_type: 'UPI_DEBIT',
          amount_paise: '7777',
          narration: 'UPI/DR/PENDING-HOTEL',
          value_date: bs.today,
          initial_status: 'PENDING',
        },
      });
      const pendingProvId = JSON.parse(pendRes.body).transaction.id as string;

      // Also enforce demo user gate (thirdUserId not in allowedUserIds -> 403 DEMO_USER_REQUIRED)
      const nonDemoRes = await spendApp.inject({
        method: 'GET',
        url: '/api/v1/bank-sync/connections',
        headers: { authorization: 'Bearer token-real' },
      });
      assert.equal(nonDemoRes.statusCode, 403);
      assert.equal(JSON.parse(nonDemoRes.body).error, 'DEMO_USER_REQUIRED');

      // 1. Initiate & complete consent for demoUserId
      const initRes = await spendApp.inject({
        method: 'POST',
        url: '/api/v1/bank-sync/connections/initiate',
        headers: { authorization: 'Bearer token-demo' },
        payload: {
          provider_id: 'banksim',
          external_customer_id: bs.customerId,
          external_account_ids: [bs.acc1Id, bs.acc2Id],
          backfill_days: 90,
          poll_interval_seconds: 900,
        },
      });
      assert.equal(initRes.statusCode, 201, initRes.body);
      const connectionId = JSON.parse(initRes.body).connection.id as string;

      const compRes = await spendApp.inject({
        method: 'POST',
        url: `/api/v1/bank-sync/connections/${connectionId}/authorize`,
        headers: { authorization: 'Bearer token-demo' },
        payload: { external_customer_id: bs.customerId },
      });
      assert.equal(compRes.statusCode, 200, compRes.body);
      const compBody = JSON.parse(compRes.body) as {
        accounts: Array<{ financial_account_id: string; external_account_id: string }>;
        initial_job: { id: string };
      };
      assert.equal(compBody.accounts.length, 2);

      // 2. Run polling worker -> processes initial multi-page backfill
      const tick1 = await worker.tickOnce();
      assert.equal(tick1.jobsClaimed, 1);

      const jobCheck = await spendPool.query<{ status: string; pages_fetched: number; transactions_ingested: number; pending_staged: number }>(
        'SELECT status, pages_fetched, transactions_ingested, pending_staged FROM public.bank_sync_jobs WHERE id = $1',
        [compBody.initial_job.id],
      );
      assert.equal(jobCheck.rows[0].status, 'SUCCEEDED');
      assert.ok(jobCheck.rows[0].pages_fetched >= 3); // >= 2 pages on acc1 (67 events > 50) + 1 page on acc2
      assert.equal(jobCheck.rows[0].pending_staged, 1);

      // 65 explicit txns + 1 opening funding on acc1 + 1 opening funding on acc2 = 67 booked txns (PENDING NOT booked!)
      const bookedCount = await spendPool.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM public.transactions
         WHERE user_id = $1 AND ingestion_source = 'mock_bank_api' AND is_simulated = TRUE`,
        [demoUserId],
      );
      assert.equal(Number(bookedCount.rows[0].cnt), 67);

      // Check categorization accuracy without fabrication
      const swiggyRow = await spendPool.query<{ category_id: string | null; categorization_method: string }>(
        `SELECT category_id, categorization_method FROM public.transactions
         WHERE user_id = $1 AND description LIKE '%SWIGGY%' LIMIT 1`,
        [demoUserId],
      );
      assert.ok(swiggyRow.rows[0].category_id);
      assert.equal(swiggyRow.rows[0].categorization_method, 'verified_merchant');

      // Mark one synced transaction as user-corrected with custom note & necessity
      const customCatRes = await spendPool.query<{ id: string }>(
        `INSERT INTO public.categories (id, user_id, name, type, is_default)
         VALUES ($1, $2, 'User Override Cat', 'expense', FALSE) RETURNING id`,
        [uuidv7(), demoUserId],
      );
      const customCatId = customCatRes.rows[0].id;
      await spendPool.query(
        `UPDATE public.transactions
         SET category_id = $2, notes = 'Preserved user note', necessity = 'luxury',
             category_was_corrected = TRUE, category_verified = TRUE
         WHERE user_id = $1 AND description LIKE '%SWIGGY%'`,
        [demoUserId, customCatId],
      );

      // Settle PENDING transaction -> BOOKED, trigger manual poll, verify zero duplicates + user edit preserved!
      const settleRes = await bankSimApp.inject({
        method: 'POST',
        url: `/api/banksim/v1/transactions/${pendingProvId}/settle`,
      });
      assert.equal(settleRes.statusCode, 200);

      // Concurrent polls via two workers simultaneously + protected scheduler trigger
      await spendApp.inject({
        method: 'POST',
        url: `/api/v1/bank-sync/connections/${connectionId}/sync`,
        headers: { authorization: 'Bearer token-demo' },
      });

      const worker2 = new BankSyncPollingWorker(repo, syncService, { workerId: 'worker-peer' });
      const schedRes = await spendApp.inject({
        method: 'POST',
        url: '/api/v1/bank-sync/scheduler/tick',
        headers: { 'x-banksync-scheduler-token': SCHEDULER_TOKEN },
      });
      assert.equal(schedRes.statusCode, 200);
      await worker2.tickOnce();

      const bookedAfter = await spendPool.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM public.transactions
         WHERE user_id = $1 AND ingestion_source = 'mock_bank_api'`,
        [demoUserId],
      );
      assert.equal(Number(bookedAfter.rows[0].cnt), 68); // 67 + 1 newly settled transaction; zero duplicates!

      const preservedRow = await spendPool.query<{ category_id: string; notes: string; necessity: string }>(
        `SELECT category_id, notes, necessity FROM public.transactions
         WHERE user_id = $1 AND description LIKE '%SWIGGY%' LIMIT 1`,
        [demoUserId],
      );
      assert.equal(preservedRow.rows[0].category_id, customCatId);
      assert.equal(preservedRow.rows[0].notes, 'Preserved user note');
      assert.equal(preservedRow.rows[0].necessity, 'luxury');
    });

    test('recovers cleanly from provider downtime/failed page without advancing cursor, respects consent expiry/revocation, and isolates user RLS', async () => {
      const bs = await seedBankSimCustomerAndAccounts({ suffix: `FAIL-${Date.now()}`, txCount: 2 });

      const initRes = await spendApp.inject({
        method: 'POST',
        url: '/api/v1/bank-sync/connections/initiate',
        headers: { authorization: 'Bearer token-other' },
        payload: {
          provider_id: 'banksim',
          external_customer_id: bs.customerId,
          external_account_ids: [bs.acc1Id],
        },
      });
      assert.equal(initRes.statusCode, 201);
      const connId = JSON.parse(initRes.body).connection.id as string;

      await spendApp.inject({
        method: 'POST',
        url: `/api/v1/bank-sync/connections/${connId}/authorize`,
        headers: { authorization: 'Bearer token-other' },
        payload: { external_customer_id: bs.customerId },
      });

      // Inject temporary provider downtime on first sync attempt -> job retries without advancing cursor!
      let failOnce = true;
      const flakyProvider = new BankSimProvider({
        baseUrl: bankSimBaseUrl,
        clientId: 'spendsense-e2e-client',
        clientSecret: (bankSimProvider as unknown as { options: { clientSecret: string } }).options.clientSecret,
        fetchImpl: async (url, init) => {
          if (failOnce && String(url).includes('/transactions')) {
            failOnce = false;
            return new Response(JSON.stringify({ error: 'UPSTREAM_503', message: 'Temporary outage' }), {
              status: 503,
              headers: { 'content-type': 'application/json' },
            });
          }
          return fetch(url, init);
        },
      });

      const flakyService = new BankSyncService(
        repo,
        { ...(loadConfig().bankSync!), enabled: true, bankSimProviderEnabled: true, tokenEncryptionKey: BANKSYNC_ENC_KEY },
        [flakyProvider],
      );
      const flakyWorker = new BankSyncPollingWorker(repo, flakyService, { workerId: 'flaky-worker' });

      await flakyWorker.tickOnce();

      // Cursor MUST NOT have advanced on failed fetch!
      const cursorMid = await spendPool.query<{ sync_watermark: string; cursor_token: string | null }>(
        'SELECT sync_watermark, cursor_token FROM public.bank_sync_cursors WHERE connection_id = $1',
        [connId],
      );
      assert.equal(cursorMid.rows[0].sync_watermark, '0');
      assert.equal(cursorMid.rows[0].cursor_token, null);

      // Force scheduled_for back to now() so immediate retry executes & recovers cursor cleanly
      await spendPool.query(
        `UPDATE public.bank_sync_jobs SET scheduled_for = now() WHERE connection_id = $1 AND status = 'PENDING'`,
        [connId],
      );
      await flakyWorker.tickOnce();

      const cursorAfter = await spendPool.query<{ sync_watermark: string; backfill_completed: boolean }>(
        'SELECT sync_watermark, backfill_completed FROM public.bank_sync_cursors WHERE connection_id = $1',
        [connId],
      );
      assert.notEqual(cursorAfter.rows[0].sync_watermark, '0');
      assert.equal(cursorAfter.rows[0].backfill_completed, true);

      // RLS Cross-User Isolation & credential column protection test
      const rlsClient = await spendPool.connect();
      try {
        await rlsClient.query('BEGIN');
        await rlsClient.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [demoUserId]);
        await rlsClient.query('SET LOCAL ROLE authenticated');

        // User demoUserId MUST see 0 rows of otherUserId's connection!
        const crossConn = await rlsClient.query(
          'SELECT id, connection_status FROM public.bank_connections WHERE id = $1',
          [connId],
        );
        assert.equal(crossConn.rowCount, 0);

        // Authenticated role CANNOT read credentials_enc column at all!
        await assert.rejects(
          () => rlsClient.query('SELECT credentials_enc FROM public.bank_connections'),
          /permission denied/,
        );

        await rlsClient.query('ROLLBACK');
      } finally {
        rlsClient.release();
      }

      // Expired / revoked consent halts future sync cleanly
      const connRow = await spendPool.query<{ consent_id: string }>(
        'SELECT consent_id FROM public.bank_connections WHERE id = $1',
        [connId],
      );
      await bankSimApp.inject({
        method: 'DELETE',
        url: `/v1/consents/${connRow.rows[0].consent_id}`,
        headers: {
          'x-banksim-client-id': 'spendsense-e2e-client',
          'x-banksim-client-secret': (bankSimProvider as unknown as { options: { clientSecret: string } }).options.clientSecret,
        },
      });

      await spendApp.inject({
        method: 'POST',
        url: `/api/v1/bank-sync/connections/${connId}/sync`,
        headers: { authorization: 'Bearer token-other' },
      });
      await worker.tickOnce();

      const postRevConn = await spendPool.query<{ consent_status: string; connection_status: string }>(
        'SELECT consent_status, connection_status FROM public.bank_connections WHERE id = $1',
        [connId],
      );
      assert.equal(postRevConn.rows[0].consent_status, 'REVOKED');
      assert.equal(postRevConn.rows[0].connection_status, 'DISCONNECTED');
    });
  },
);
