import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { registerAuth } from '../src/plugins/auth.js';
import { loadConfig } from '../src/config/index.js';
import { InMemoryTransactionService } from '../src/modules/transactions/transaction.service.js';
import { transactionRoutes } from '../src/modules/transactions/transaction.routes.js';
import { InMemoryCategoryService } from '../src/modules/categories/category.service.js';
import { categoryRoutes } from '../src/modules/categories/category.routes.js';
import { InMemoryBalanceService } from '../src/modules/balances/balance.service.js';
import { balanceRoutes } from '../src/modules/balances/balance.routes.js';
import { InMemorySafeToSpendService } from '../src/modules/safe-to-spend/safe-to-spend.service.js';
import { safeToSpendRoutes } from '../src/modules/safe-to-spend/safe-to-spend.routes.js';
import { InMemorySpendingForecastService } from '../src/modules/spending-forecast/spending-forecast.service.js';
import { spendingForecastRoutes } from '../src/modules/spending-forecast/spending-forecast.routes.js';

describe('Module B Backend API — Safe-to-Spend, Commitments & Spending Forecast', () => {
  let app: FastifyInstance;
  let txService: InMemoryTransactionService;
  let balanceService: InMemoryBalanceService;
  let stsService: InMemorySafeToSpendService;
  let forecastService: InMemorySpendingForecastService;

  const userA = {
    userId: '11111111-1111-7111-8111-111111111111',
    email: 'arun-a@example.com',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const userB = {
    userId: '22222222-2222-7222-8222-222222222222',
    email: 'other-b@example.com',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  };

  before(async () => {
    const config = { ...loadConfig(), env: 'test' as const };
    txService = new InMemoryTransactionService();
    balanceService = new InMemoryBalanceService(txService);

    stsService = new InMemorySafeToSpendService(
      balanceService,
      txService,
      {
        async getActiveObligations(uid) {
          if (uid !== userA.userId) return { totalMonthlyEmiPaise: 0, obligations: [] };
          return {
            totalMonthlyEmiPaise: 1_200_000,
            obligations: [
              { id: 'emi-1', lender: 'HDFC Home Loan', monthlyEmiPaise: 1_200_000, dueDayOfMonth: 5, remainingMonths: 24 },
            ],
          };
        },
      },
      {
        async getScheduledSavings(uid) {
          if (uid !== userA.userId) return { totalMonthlyContributionPaise: 0, goals: [] };
          return {
            totalMonthlyContributionPaise: 500_000,
            goals: [
              {
                id: 'goal-1',
                name: 'Emergency Reserve',
                priorityTier: 1,
                monthlyContributionPaise: 500_000,
                targetDate: '2027-06-01',
                recordedThisCyclePaise: 200_000,
              },
            ],
          };
        },
      },
    );
    forecastService = new InMemorySpendingForecastService(txService);

    app = Fastify({ logger: false });
    await registerAuth(app, config, async (token) => {
      if (token === 'token-a') return userA;
      if (token === 'token-b') return userB;
      throw new Error('Unauthorized');
    });
    await app.register(safeToSpendRoutes, { config, service: stsService });
    await app.register(spendingForecastRoutes, { config, service: forecastService });
    await app.ready();
  });

  test('rejects unauthenticated requests across all Module B endpoints', async () => {
    const r1 = await app.inject({ method: 'GET', url: '/api/v1/planning/safe-to-spend' });
    const r2 = await app.inject({ method: 'GET', url: '/api/v1/planning/safe-to-spend/commitments' });
    const r3 = await app.inject({ method: 'GET', url: '/api/v1/planning/spending-forecast' });
    assert.equal(r1.statusCode, 401);
    assert.equal(r2.statusCode, 401);
    assert.equal(r3.statusCode, 401);
  });

  test('returns 422 unavailable when starting balances are not configured', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/planning/safe-to-spend?as_of=2026-11-26',
      headers: { authorization: 'Bearer token-a' },
    });
    assert.equal(res.statusCode, 422);
    assert.equal(res.json().status, 'unavailable');
    assert.equal(res.json().reason, 'unsupported_input');
  });

  test('enforces validation and cross-user isolation on cash_flow_commitments CRUD', async () => {
    // Rejects negative paise and invalid dates
    const badPaise = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/safe-to-spend/commitments',
      headers: { authorization: 'Bearer token-a' },
      payload: { kind: 'recurring_bill', label: 'Rent', amount_paise: '-500' },
    });
    assert.equal(badPaise.statusCode, 400);

    const badDate = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/safe-to-spend/commitments',
      headers: { authorization: 'Bearer token-a' },
      payload: { kind: 'one_off_bill', label: 'Flight', amount_paise: '500000', due_date: '2026-02-30' },
    });
    assert.equal(badDate.statusCode, 400);

    // Valid commitment creation via INR decimal string
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/safe-to-spend/commitments',
      headers: { authorization: 'Bearer token-a' },
      payload: {
        kind: 'recurring_bill',
        label: 'Rent',
        amount: '15000.00',
        cadence: 'monthly',
        due_day_of_month: 5,
        merchant_hint: 'landlord',
      },
    });
    assert.equal(createRes.statusCode, 201);
    const rentId = createRes.json().commitment.id;
    assert.equal(createRes.json().commitment.amount_paise, '1500000');

    // User B cannot see, update, or delete User A's commitment
    const listB = await app.inject({
      method: 'GET',
      url: '/api/v1/planning/safe-to-spend/commitments',
      headers: { authorization: 'Bearer token-b' },
    });
    assert.equal(listB.statusCode, 200);
    assert.equal(listB.json().commitments.length, 0);

    const patchB = await app.inject({
      method: 'PATCH',
      url: `/api/v1/planning/safe-to-spend/commitments/${rentId}`,
      headers: { authorization: 'Bearer token-b' },
      payload: { amount_paise: '100' },
    });
    assert.equal(patchB.statusCode, 404);

    const delB = await app.inject({
      method: 'DELETE',
      url: `/api/v1/planning/safe-to-spend/commitments/${rentId}`,
      headers: { authorization: 'Bearer token-b' },
    });
    assert.equal(delB.statusCode, 404);

    // User A updates commitment
    const patchA = await app.inject({
      method: 'PATCH',
      url: `/api/v1/planning/safe-to-spend/commitments/${rentId}`,
      headers: { authorization: 'Bearer token-a' },
      payload: { label: 'Apartment Rent' },
    });
    assert.equal(patchA.statusCode, 200);
    assert.equal(patchA.json().commitment.label, 'Apartment Rent');
  });

  test('computes Safe-to-Spend with double-counting exclusion, CashFlowBaseline, and spending forecast', async () => {
    await balanceService.configureStartingBalances(userA.userId, {
      starting_cash_paise: 500_000n,
      starting_online_paise: 4_000_000n,
    });

    // Add cash buffer + electricity bill
    await app.inject({
      method: 'POST',
      url: '/api/v1/planning/safe-to-spend/commitments',
      headers: { authorization: 'Bearer token-a' },
      payload: { kind: 'cash_buffer', label: 'Floor', amount_paise: '1000000' },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/planning/safe-to-spend/commitments',
      headers: { authorization: 'Bearer token-a' },
      payload: { kind: 'recurring_bill', label: 'Electricity', amount_paise: '350000', merchant_hint: 'bescom' },
    });

    // Record Rent paid on 2026-11-05 (already deducted from balance or pre-baseline) + 10 days of essential expenses
    txService.transactions.push({
      id: uuidv7(),
      user_id: userA.userId,
      amount_paise: 1_500_000,
      amount_decimal: '15000.00',
      formatted_inr: '₹15,000.00',
      type: 'expense',
      category_id: null,
      transaction_date: '2026-11-05',
      payment_method: 'online',
      necessity: 'essential',
      description: 'Landlord rent NEFT',
      notes: null,
      recorded_at: '2026-11-05T10:00:00.000Z',
      created_at: '2026-11-05T10:00:00.000Z',
      updated_at: '2026-11-05T10:00:00.000Z',
      deleted_at: null,
    });

    for (let day = 10; day <= 20; day += 1) {
      txService.transactions.push({
        id: uuidv7(),
        user_id: userA.userId,
        amount_paise: 20_000,
        amount_decimal: '200.00',
        formatted_inr: '₹200.00',
        type: 'expense',
        category_id: null,
        transaction_date: `2026-11-${String(day).padStart(2, '0')}`,
        payment_method: 'upi',
        necessity: 'essential',
        description: 'Daily groceries',
        notes: null,
        recorded_at: `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`,
        created_at: `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`,
        updated_at: `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`,
        deleted_at: null,
      });
    }

    // Confirmed internal transfer that must NOT inflate spending forecast
    const transferId = uuidv7();
    txService.transactions.push({
      id: transferId,
      user_id: userA.userId,
      amount_paise: 2_500_000,
      amount_decimal: '25000.00',
      formatted_inr: '₹25,000.00',
      type: 'expense',
      category_id: null,
      transaction_date: '2026-11-18',
      payment_method: 'online',
      necessity: 'essential',
      description: 'Self account transfer',
      notes: null,
      recorded_at: '2026-11-18T10:00:00.000Z',
      created_at: '2026-11-18T10:00:00.000Z',
      updated_at: '2026-11-18T10:00:00.000Z',
      deleted_at: null,
    });
    stsService.confirmedTransferIds.add(transferId);
    forecastService.confirmedTransferIds.add(transferId);

    const stsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/planning/safe-to-spend?as_of=2026-11-26',
      headers: { authorization: 'Bearer token-a' },
    });
    assert.equal(stsRes.statusCode, 200);
    const body = stsRes.json();
    assert.equal(body.status, 'ready');
    // Rent (1500000) was paid -> excluded; Electricity (350000) remains unpaid
    assert.equal(body.unpaidBillsPaise, '350000');
    // EMI 1200000 unpaid + Goal remaining 300000 (500000 - 200000)
    assert.equal(body.activeEmisPaise, '1200000');
    assert.equal(body.scheduledGoalSavingsPaise, '300000');
    assert.equal(body.cashBufferPaise, '1000000');
    assert.ok(body.excludedAlreadyPaid.some((x: { label: string }) => x.label === 'Apartment Rent'));
    assert.ok(body.excludedAlreadyPaid.some((x: { label: string }) => x.label === 'Emergency Reserve'));
    assert.equal(body.cashFlowBaseline.emergencyReservePaise, '1000000');

    // Spending forecast excludes the 25,000 INR internal transfer
    const fcRes = await app.inject({
      method: 'GET',
      url: '/api/v1/planning/spending-forecast?horizon_days=7&as_of=2026-11-26',
      headers: { authorization: 'Bearer token-a' },
    });
    assert.equal(fcRes.statusCode, 200);
    const fc = fcRes.json();
    assert.equal(fc.status, 'ready');
    assert.equal(fc.excludedTransferCount, 1);
    assert.equal(fc.points.length, 7);
    assert.ok(BigInt(fc.totalPredictedPaise) < 500_000n);
  });

  test('integrates end-to-end with balanceRoutes, categoryRoutes, and transactionRoutes on a single Fastify app', async () => {
    const config = { ...loadConfig(), env: 'test' as const };
    const integratedTx = new InMemoryTransactionService();
    const integratedCat = new InMemoryCategoryService();
    const integratedBal = new InMemoryBalanceService(integratedTx);
    const integratedUser = {
      userId: '33333333-3333-7333-8333-333333333333',
      email: 'arun-int@example.com',
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    };
    integratedCat.seedDefaults(integratedUser.userId);
    integratedTx.seedDefaultCategories(integratedUser.userId);
    const cats = await integratedCat.listCategories(integratedUser.userId, { type: 'expense', include_archived: false });
    const catId = cats.categories[0].id;
    integratedTx.categories.push({
      id: catId,
      user_id: integratedUser.userId,
      name: cats.categories[0].name,
      type: 'expense',
      icon: null,
      color: null,
      sort_order: 1,
      is_default: true,
      archived_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const integratedSts = new InMemorySafeToSpendService(integratedBal, integratedTx);
    const integratedFc = new InMemorySpendingForecastService(integratedTx);

    const integratedApp = Fastify({ logger: false });
    await registerAuth(integratedApp, config, async (token) => {
      if (token === 'token-int') return integratedUser;
      throw new Error('Unauthorized');
    });
    await integratedApp.register(balanceRoutes, { config, service: integratedBal });
    await integratedApp.register(categoryRoutes, { config, service: integratedCat });
    await integratedApp.register(transactionRoutes, { config, service: integratedTx });
    await integratedApp.register(safeToSpendRoutes, { config, service: integratedSts });
    await integratedApp.register(spendingForecastRoutes, { config, service: integratedFc });
    await integratedApp.ready();

    // 1. Configure starting balance via Balances module endpoint
    const balRes = await integratedApp.inject({
      method: 'POST',
      url: '/api/v1/balances/starting',
      headers: { authorization: 'Bearer token-int' },
      payload: { starting_cash: '5000.00', starting_online: '25000.00' },
    });
    assert.equal(balRes.statusCode, 200);

    // 2. Create a recurring bill commitment via Module B endpoint
    const billRes = await integratedApp.inject({
      method: 'POST',
      url: '/api/v1/planning/safe-to-spend/commitments',
      headers: { authorization: 'Bearer token-int' },
      payload: {
        kind: 'recurring_bill',
        label: 'Internet Bill',
        amount: '1000.00',
        merchant_hint: 'jiofiber',
      },
    });
    assert.equal(billRes.statusCode, 201);

    // 3. Evaluate before paying bill: 30,000 - 1,000 = 29,000 (2,900,000 paise)
    const prePayRes = await integratedApp.inject({
      method: 'GET',
      url: '/api/v1/planning/safe-to-spend?as_of=2026-11-26',
      headers: { authorization: 'Bearer token-int' },
    });
    assert.equal(prePayRes.statusCode, 200);
    assert.equal(prePayRes.json().safeToSpendPaise, '2900000');

    // 4. Record paying the Internet Bill via Transactions module endpoint
    const txRes = await integratedApp.inject({
      method: 'POST',
      url: '/api/v1/transactions',
      headers: { authorization: 'Bearer token-int' },
      payload: {
        id: uuidv7(),
        amount: '1000.00',
        type: 'expense',
        category_id: catId,
        transaction_date: '2026-11-26',
        payment_method: 'online',
        necessity: 'essential',
        description: 'JioFiber monthly payment',
      },
    });
    assert.equal(txRes.statusCode, 201);

    // 5. Re-evaluate: balance dropped to 29,000 and bill is excluded -> Safe-to-Spend stays 29,000 (no double counting!)
    const postPayRes = await integratedApp.inject({
      method: 'GET',
      url: '/api/v1/planning/safe-to-spend?as_of=2026-11-26',
      headers: { authorization: 'Bearer token-int' },
    });
    assert.equal(postPayRes.statusCode, 200);
    assert.equal(postPayRes.json().availableBalancePaise, '2900000');
    assert.equal(postPayRes.json().unpaidBillsPaise, '0');
    assert.equal(postPayRes.json().safeToSpendPaise, '2900000');
    assert.equal(postPayRes.json().excludedAlreadyPaid.length, 1);

    // 6. Verify What-If query parameters work non-destructively
    const whatIfRes = await integratedApp.inject({
      method: 'GET',
      url: '/api/v1/planning/safe-to-spend?as_of=2026-11-26&extra_income_paise=500000&buffer_override_paise=400000',
      headers: { authorization: 'Bearer token-int' },
    });
    assert.equal(whatIfRes.statusCode, 200);
    assert.equal(whatIfRes.json().safeToSpendPaise, '3000000');
  });
});
