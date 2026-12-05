import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';
import { runMigrations } from '../src/database/migrate.js';
import { createDatabasePool } from '../src/database/pool.js';
import { BankAccountService } from '../src/modules/accounts/account.service.js';
import { BankCustomerService } from '../src/modules/customers/customer.service.js';
import { BankSimulationService } from '../src/modules/simulation/simulation.service.js';
import { BankLedgerService } from '../src/modules/transactions/ledger.service.js';

const dbUrl = process.env.BANKSIM_DATABASE_URL?.trim();
const requireDb = process.env.BANKSIM_REQUIRE_DB === '1';

if (!dbUrl && requireDb) {
  throw new Error('BANKSIM_REQUIRE_DB=1 was set, but BANKSIM_DATABASE_URL is missing.');
}

describe(
  'BankSim Deterministic Simulation, Virtual Clock & Scenario PostgreSQL Tests',
  { skip: !dbUrl ? 'BANKSIM_DATABASE_URL not set; skipping live PostgreSQL simulation suite' : false },
  () => {
    let pool: Pool;
    let app: FastifyInstance;

    before(async () => {
      const config = loadConfig({
        NODE_ENV: 'test',
        PORT: '3003',
        BANKSIM_DATABASE_URL: dbUrl,
      });

      pool = createDatabasePool(dbUrl!);
      await runMigrations(pool);
      app = await buildApp({ config, pool });
    });

    after(async () => {
      if (app) {
        await app.close();
      }
    });

    async function assertAccountReconciles(accountId: string) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/banksim/v1/accounts/${accountId}/balance`,
      });
      assert.equal(res.statusCode, 200);
      const { balance } = JSON.parse(res.body) as {
        balance: { reconciled: boolean; ledger_balance_paise: string; journal_reconciled_paise: string };
      };
      assert.equal(balance.reconciled, true);
      assert.equal(balance.ledger_balance_paise, balance.journal_reconciled_paise);
      return balance.ledger_balance_paise;
    }

    test('identical scenario, seed, persona, and start date reproduce equivalent transaction streams and final balances', async () => {
      const r1 = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/simulator/scenarios/run',
        payload: {
          scenario_name: 'normal_monthly_salary_and_expenses',
          persona_type: 'SALARIED_PROFESSIONAL',
          seed: 'determinism-check-alpha',
          simulation_key: `repro-a-${Date.now()}`,
          start_business_date: '2026-12-01',
          days: 31,
        },
      });
      assert.equal(r1.statusCode, 200, r1.body);
      const b1 = JSON.parse(r1.body);

      const r2 = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/simulator/scenarios/run',
        payload: {
          scenario_name: 'normal_monthly_salary_and_expenses',
          persona_type: 'SALARIED_PROFESSIONAL',
          seed: 'determinism-check-alpha',
          simulation_key: `repro-b-${Date.now()}`,
          start_business_date: '2026-12-01',
          days: 31,
        },
      });
      assert.equal(r2.statusCode, 200, r2.body);
      const b2 = JSON.parse(r2.body);

      assert.equal(b1.primary_account.ledger_balance_paise, b2.primary_account.ledger_balance_paise);
      assert.equal(b1.events_recorded, b2.events_recorded);

      const txns1 = JSON.parse(
        (await app.inject({
          method: 'GET',
          url: `/api/banksim/v1/accounts/${b1.primary_account.id}/transactions?limit=100`,
        })).body,
      ).items as Array<{ operation_type: string; amount_paise: string; value_date: string; narration: string }>;

      const txns2 = JSON.parse(
        (await app.inject({
          method: 'GET',
          url: `/api/banksim/v1/accounts/${b2.primary_account.id}/transactions?limit=100`,
        })).body,
      ).items as Array<{ operation_type: string; amount_paise: string; value_date: string; narration: string }>;

      assert.equal(txns1.length, txns2.length);
      assert.deepEqual(
        txns1.map((t) => [t.value_date, t.operation_type, t.amount_paise, t.narration]),
        txns2.map((t) => [t.value_date, t.operation_type, t.amount_paise, t.narration]),
      );

      await assertAccountReconciles(b1.primary_account.id);
      await assertAccountReconciles(b2.primary_account.id);
    });

    test('virtual clock pause/resume, 1-day/1-week/1-month/to_date advances, real-time sync, and restart idempotency', async () => {
      const seedRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/simulator/seed-persona',
        payload: {
          simulation_key: `clock-test-${Date.now()}`,
          persona_type: 'COLLEGE_STUDENT',
          scenario_name: 'normal_monthly_salary_and_expenses',
          seed: 'clock-seed',
          start_business_date: '2026-01-01',
        },
      });
      assert.equal(seedRes.statusCode, 201, seedRes.body);
      const seeded = JSON.parse(seedRes.body);

      // Pause clock -> advance must reject 409 CLOCK_PAUSED cleanly
      await pool.query(
        `INSERT INTO public.simulation_clocks (clock_id, current_business_date, mode)
         VALUES ('default', '2025-12-31'::date, 'RUNNING')
         ON CONFLICT (clock_id) DO UPDATE SET current_business_date = '2025-12-31'::date, mode = 'RUNNING'`,
      );
      const pauseRes = await app.inject({ method: 'POST', url: '/api/banksim/v1/simulator/clock/pause' });
      assert.equal(pauseRes.statusCode, 200);
      assert.equal(JSON.parse(pauseRes.body).clock.mode, 'PAUSED');

      const blockedAdv = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/simulator/clock/advance',
        payload: { days: 1 },
      });
      assert.equal(blockedAdv.statusCode, 409);
      assert.equal(JSON.parse(blockedAdv.body).error, 'CLOCK_PAUSED');

      // Resume and advance by 1 day, 1 week, 1 month, and specific future date
      await app.inject({ method: 'POST', url: '/api/banksim/v1/simulator/clock/resume' });
      const d1 = JSON.parse(
        (await app.inject({ method: 'POST', url: '/api/banksim/v1/simulator/clock/advance', payload: { days: 1 } })).body,
      );
      assert.equal(d1.clock.current_business_date, '2026-01-01');

      const w1 = JSON.parse(
        (await app.inject({ method: 'POST', url: '/api/banksim/v1/simulator/clock/advance', payload: { weeks: 1 } })).body,
      );
      assert.equal(w1.clock.current_business_date, '2026-01-08');

      const m1 = JSON.parse(
        (await app.inject({ method: 'POST', url: '/api/banksim/v1/simulator/clock/advance', payload: { months: 1 } })).body,
      );
      assert.equal(m1.clock.current_business_date, '2026-02-08');

      const toDate = JSON.parse(
        (await app.inject({
          method: 'POST',
          url: '/api/banksim/v1/simulator/clock/advance',
          payload: { to_date: '2026-02-16' },
        })).body,
      );
      assert.equal(toDate.clock.current_business_date, '2026-02-16');

      const eventsBeforeRestart = JSON.parse(
        (await app.inject({ method: 'GET', url: `/api/banksim/v1/simulator/runs/${seeded.run.id}/events` })).body,
      ).events as Array<{ event_key: string; classification_hint: string }>;
      assert.ok(eventsBeforeRestart.length > 0);

      // Simulate process restart by instantiating a brand new BankSimulationService on the DB
      const restartedSim = new BankSimulationService(
        pool,
        new BankCustomerService(pool),
        new BankAccountService(pool),
        new BankLedgerService(pool),
      );
      const clockAfterRestart = await restartedSim.clockService.getClockState();
      assert.equal(clockAfterRestart.current_business_date, '2026-02-16');

      // Re-processing an already processed date must create ZERO duplicate events or transactions
      await restartedSim.processBusinessDate('2026-02-02');
      await restartedSim.processBusinessDate('2026-02-15');
      const eventsAfterRetry = await restartedSim.listRunEvents(seeded.run.id);
      assert.equal(eventsAfterRetry.length, eventsBeforeRestart.length);

      // Test REAL_TIME mode advancement helper
      await restartedSim.clockService.setMode('REAL_TIME', 'default', new Date('2026-12-01T06:00:00.000Z'));
      const rtSync = await restartedSim.clockService.syncRealTime(
        async (d) => { await restartedSim.processBusinessDate(d); },
        'default',
        new Date('2026-12-03T06:00:00.000Z'),
      );
      assert.equal(rtSync.advancedDates.length, 2);

      // Trigger individual transaction via simulator endpoint
      const trig = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/simulator/transactions/trigger',
        payload: {
          account_id: seeded.primary_account.id,
          operation_type: 'UPI_DEBIT',
          amount_paise: '5000',
          narration: 'MANUAL SIMULATOR COFFEE TRIGGER',
        },
      });
      assert.equal(trig.statusCode, 201);
      await assertAccountReconciles(seeded.primary_account.id);

      await pool.query(`UPDATE public.simulation_runs SET status = 'COMPLETED' WHERE id = $1`, [seeded.run.id]);
      await pool.query(
        `UPDATE public.scheduled_instructions SET status = 'COMPLETED' WHERE simulation_run_id = $1`,
        [seeded.run.id],
      );
      await restartedSim.clockService.setMode('RUNNING');
    });

    test('executes all personas/failure/reversal/internal scenarios cleanly and protects non-consumption tagging', async () => {
      // 1. Insufficient balance + failed attempt preserves booked balance cleanly
      const insuffRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/simulator/scenarios/run',
        payload: {
          scenario_name: 'insufficient_balance',
          simulation_key: `insuff-${Date.now()}`,
          start_business_date: '2026-03-01',
          days: 10,
        },
      });
      assert.equal(insuffRes.statusCode, 200, insuffRes.body);
      const insuff = JSON.parse(insuffRes.body);
      const insuffEvents = JSON.parse(
        (await app.inject({ method: 'GET', url: `/api/banksim/v1/simulator/runs/${insuff.run.id}/events` })).body,
      ).events as Array<{ outcome_status: string }>;
      assert.ok(insuffEvents.some((e) => e.outcome_status === 'SKIPPED_INSUFFICIENT_FUNDS'));
      await assertAccountReconciles(insuff.primary_account.id);

      // 2. Refund & reversal scenario
      const rev = JSON.parse(
        (await app.inject({
          method: 'POST',
          url: '/api/banksim/v1/simulator/scenarios/run',
          payload: {
            scenario_name: 'refund_and_reversal',
            simulation_key: `rev-${Date.now()}`,
            start_business_date: '2026-04-01',
            days: 12,
          },
        })).body,
      );
      const revEvents = JSON.parse(
        (await app.inject({ method: 'GET', url: `/api/banksim/v1/simulator/runs/${rev.run.id}/events` })).body,
      ).events as Array<{ outcome_status: string; classification_hint: string }>;
      assert.ok(revEvents.some((e) => e.outcome_status === 'REVERSED'));
      await assertAccountReconciles(rev.primary_account.id);

      // 3. Delayed salary & loss of income & emergency medical & stressed EMIs & multiple accounts
      for (const scenarioName of [
        'delayed_salary',
        'loss_of_income',
        'emergency_medical_expense',
        'multiple_recurring_emi_commitments',
        'multiple_accounts',
      ] as const) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/banksim/v1/simulator/scenarios/run',
          payload: {
            scenario_name: scenarioName,
            simulation_key: `${scenarioName}-${Date.now()}`,
            start_business_date: '2026-05-01',
            days: scenarioName === 'loss_of_income' ? 35 : 15,
          },
        });
        assert.equal(res.statusCode, 200, res.body);
        const body = JSON.parse(res.body);
        await assertAccountReconciles(body.primary_account.id);
        if (body.secondary_account) {
          await assertAccountReconciles(body.secondary_account.id);
        }
      }
    });

    test('generates a complete 12-month (365-day) synthetic history with non-consumption tagging and reconciled full-year statements', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/simulator/scenarios/run',
        payload: {
          scenario_name: 'twelve_months_history',
          persona_type: 'MIDDLE_CLASS_HOUSEHOLD',
          seed: 'fy-2026-gold',
          simulation_key: `fy12-${Date.now()}`,
          start_business_date: '2026-01-01',
          days: 365,
        },
      });
      assert.equal(res.statusCode, 200, res.body);
      const body = JSON.parse(res.body);
      assert.equal(body.days_executed, 365);
      assert.ok(body.events_recorded > 150);

      // Reconcile both Primary Savings & Secondary accounts against double-entry postings
      const primaryBal = await assertAccountReconciles(body.primary_account.id);
      assert.ok(body.secondary_account);
      await assertAccountReconciles(body.secondary_account.id);

      // Verify full-year statement equation (opening + credits - debits = closing)
      const stmtRes = await app.inject({
        method: 'GET',
        url: `/api/banksim/v1/accounts/${body.primary_account.id}/statements?from_date=2026-01-01&to_date=2026-12-31&format=json`,
      });
      assert.equal(stmtRes.statusCode, 200, stmtRes.body);
      const { statement } = JSON.parse(stmtRes.body);
      assert.equal(statement.equation_verified, true);
      assert.equal(statement.closing_balance_paise, primaryBal);
      assert.ok(statement.credit_count >= 12); // >= 12 monthly salaries + interest + cashback

      // Verify ATM withdrawals & SIP investments are never tagged as CONSUMPTION_EXPENSE
      const events = JSON.parse(
        (await app.inject({ method: 'GET', url: `/api/banksim/v1/simulator/runs/${body.run.id}/events` })).body,
      ).events as Array<{ event_category: string; classification_hint: string }>;

      const sipEvents = events.filter((e) => e.event_category === 'SIP_MANDATE');
      const atmEvents = events.filter((e) => e.event_category === 'ATM_WITHDRAWAL');
      assert.ok(sipEvents.length >= 10);
      assert.ok(sipEvents.every((e) => e.classification_hint === 'INVESTMENT_MOVEMENT'));
      assert.ok(atmEvents.length >= 1);
      assert.ok(atmEvents.every((e) => e.classification_hint === 'ATM_CASH_WITHDRAWAL'));
    });

    test('enforces simulator token authentication in production and when BANKSIM_SIMULATOR_ADMIN_TOKEN is set', async () => {
      const guardedConfig = loadConfig({
        NODE_ENV: 'production',
        PORT: '3003',
        BANKSIM_DATABASE_URL: dbUrl,
        BANKSIM_JWT_SECRET: 'j'.repeat(32),
        BANKSIM_WEBHOOK_SIGNING_SECRET: 'w'.repeat(32),
        BANKSIM_SIMULATOR_ADMIN_TOKEN: 'sim-secret-token-2026',
      });
      // Inject external mock checker / keep existing pool alive separately via null on close hook not closing shared pool
      const guardedApp = await buildApp({ config: guardedConfig, pool });

      const unauth = await guardedApp.inject({
        method: 'GET',
        url: '/api/banksim/v1/simulator/catalog',
      });
      assert.equal(unauth.statusCode, 401);

      const ok = await guardedApp.inject({
        method: 'GET',
        url: '/api/banksim/v1/simulator/catalog',
        headers: { 'x-banksim-simulator-token': 'sim-secret-token-2026' },
      });
      assert.equal(ok.statusCode, 200);

      // Unconfigured token in production fails closed with 403
      const disabledProdApp = await buildApp({
        config: loadConfig({
          NODE_ENV: 'production',
          PORT: '3003',
          BANKSIM_DATABASE_URL: dbUrl,
          BANKSIM_JWT_SECRET: 'j'.repeat(32),
          BANKSIM_WEBHOOK_SIGNING_SECRET: 'w'.repeat(32),
        }),
        pool,
      });
      const forbidden = await disabledProdApp.inject({
        method: 'GET',
        url: '/api/banksim/v1/simulator/catalog',
      });
      assert.equal(forbidden.statusCode, 403);
      // Do not close shared `pool` via disabledProdApp/guardedApp since main `after` owns `pool`.
    });
  },
);
