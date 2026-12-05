import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { v7 as uuidv7 } from 'uuid';
import type { FastifyInstance } from 'fastify';
import type { EmiSimulatorPort } from '@spendsense/financial-modules/purchase-simulator';
import { buildApp } from '../src/app.js';
import { InMemoryGoalPlannerService } from '../src/modules/goal-planner/goal-planner.service.js';
import type { ICashFlowBaselineProvider } from '../src/modules/purchase-simulator/purchase-simulator.service.js';

describe('Backend Purchase Simulator API', () => {
  const userA = {
    userId: '11111111-1111-7111-8111-111111111111',
    email: 'user-a@example.com',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  };

  const userB = {
    userId: '22222222-2222-7222-8222-222222222222',
    email: 'user-b@example.com',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  };

  const mockVerifier = async (token: string) => {
    if (token === 'user-a-token') return userA;
    if (token === 'user-b-token') return userB;
    throw new Error('Invalid token');
  };

  let goalService: InMemoryGoalPlannerService;
  let userAGoalP1: string;
  let userAGoalP2: string;
  let userBGoal: string;

  before(async () => {
    goalService = new InMemoryGoalPlannerService();
    userAGoalP1 = uuidv7();
    userAGoalP2 = uuidv7();
    userBGoal = uuidv7();

    await goalService.createGoal(userA.userId, {
      id: userAGoalP1,
      name: 'Emergency Reserve',
      description: null,
      targetAmountPaise: 1_200_000n,
      monthlyContributionPaise: 200_000n,
      targetDate: '2027-06-30',
      priorityTier: 1,
      isActive: true,
      initialSavedPaise: 0n,
      initialContributionDate: '2026-12-01',
      initialNotes: null,
      idempotencyKey: null,
    });
    await goalService.createGoal(userA.userId, {
      id: userAGoalP2,
      name: 'Vacation',
      description: null,
      targetAmountPaise: 1_000_000n,
      monthlyContributionPaise: 200_000n,
      targetDate: '2027-06-30',
      priorityTier: 2,
      isActive: true,
      initialSavedPaise: 0n,
      initialContributionDate: '2026-12-01',
      initialNotes: null,
      idempotencyKey: null,
    });
    await goalService.createGoal(userB.userId, {
      id: userBGoal,
      name: 'User B Goal',
      description: null,
      targetAmountPaise: 500_000n,
      monthlyContributionPaise: 50_000n,
      targetDate: '2027-06-30',
      priorityTier: 1,
      isActive: true,
      initialSavedPaise: 0n,
      initialContributionDate: '2026-12-01',
      initialNotes: null,
      idempotencyKey: null,
    });
  });

  async function makeApp(
    baselineProvider?: ICashFlowBaselineProvider,
    emiPort?: EmiSimulatorPort,
  ): Promise<FastifyInstance> {
    const app = await buildApp(
      { env: 'test' },
      mockVerifier,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      goalService,
      { baselineProvider, emiPort },
    );
    await app.ready();
    return app;
  }

  test('rejects unauthenticated requests with 401 and invalid inputs with 400', async () => {
    const app = await makeApp();

    const unauth = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/purchase-simulate',
      payload: { purchaseName: 'Laptop', purchaseAmountPaise: '100000', paymentMode: 'cash', targetGoalIds: [], proposedDate: '2026-12-01' },
    });
    assert.equal(unauth.statusCode, 401);

    const invalidCases = [
      // Missing purchaseName
      { purchaseName: '  ', purchaseAmountPaise: '100000', paymentMode: 'cash', targetGoalIds: [], proposedDate: '2026-12-01' },
      // Invalid paymentMode
      { purchaseName: 'Phone', purchaseAmountPaise: '100000', paymentMode: 'crypto', targetGoalIds: [], proposedDate: '2026-12-01' },
      // EMI downPayment >= purchaseAmount
      { purchaseName: 'Laptop', purchaseAmountPaise: '100000', paymentMode: 'emi', downPaymentPaise: '100000', annualInterestRateBps: 1200, tenureMonths: 12, targetGoalIds: [], proposedDate: '2026-12-01' },
      // EMI tenure out of range
      { purchaseName: 'Laptop', purchaseAmountPaise: '100000', paymentMode: 'emi', downPaymentPaise: '10000', annualInterestRateBps: 1200, tenureMonths: 481, targetGoalIds: [], proposedDate: '2026-12-01' },
      // Invalid manualBaseline field
      { purchaseName: 'Phone', purchaseAmountPaise: '100000', paymentMode: 'cash', targetGoalIds: [], proposedDate: '2026-12-01', manualBaseline: { avgMonthlyNetIncomePaise: '-10', essentialMonthlyBaselinePaise: '0', currentAvailableLiquidityPaise: '0', emergencyReservePaise: '0' } },
    ];

    for (const payload of invalidCases) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/planning/purchase-simulate',
        headers: { authorization: 'Bearer user-a-token' },
        payload,
      });
      assert.equal(res.statusCode, 400);
    }
  });

  test('fails closed with 422 when Module B baseline is unavailable and no manualBaseline is supplied', async () => {
    const app = await makeApp(); // baselineProvider omitted

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/purchase-simulate',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        purchaseName: 'Phone',
        purchaseAmountPaise: '500000',
        paymentMode: 'cash',
        targetGoalIds: [userAGoalP1],
        proposedDate: '2026-12-01',
      },
    });
    assert.equal(res.statusCode, 422);
    assert.equal(res.json().status, 'unavailable');
    assert.equal(res.json().reason, 'cash_flow_baseline_unavailable');
  });

  test('rejects simulating against another user goal with 404', async () => {
    const app = await makeApp();

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/purchase-simulate',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        purchaseName: 'Phone',
        purchaseAmountPaise: '500000',
        paymentMode: 'cash',
        targetGoalIds: [userBGoal],
        proposedDate: '2026-12-01',
        manualBaseline: {
          avgMonthlyNetIncomePaise: '1000000',
          essentialMonthlyBaselinePaise: '500000',
          currentAvailableLiquidityPaise: '2000000',
          emergencyReservePaise: '800000',
        },
      },
    });
    assert.equal(res.statusCode, 404);
  });

  test('evaluates cash conditions A and infeasible B cleanly using explicit manualBaseline', async () => {
    const app = await makeApp();

    // Condition A: covered by free cash above reserve
    const condARes = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/purchase-simulate',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        purchaseName: 'Phone',
        purchaseAmountPaise: '1000000',
        paymentMode: 'cash',
        targetGoalIds: [userAGoalP1],
        proposedDate: '2026-12-01',
        asOfDate: '2026-12-01',
        manualBaseline: {
          avgMonthlyNetIncomePaise: '1000000',
          essentialMonthlyBaselinePaise: '500000',
          existingEmisPaise: '100000',
          currentAvailableLiquidityPaise: '2000000',
          emergencyReservePaise: '800000',
        },
      },
    });
    assert.equal(condARes.statusCode, 200);
    const bodyA = condARes.json().value;
    assert.equal(bodyA.liquidityImpact.assessment, 'comfortable');
    assert.equal(bodyA.cashFeasibility.feasible, true);
    assert.equal(bodyA.goalImpacts[0].delayMonths, 0);

    // Condition B Infeasible future cash purchase
    const infeasibleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/purchase-simulate',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        purchaseName: 'Renovation',
        purchaseAmountPaise: '2000000',
        paymentMode: 'cash',
        targetGoalIds: [userAGoalP1, userAGoalP2],
        proposedDate: '2027-03-01', // 3 months from 2026-12-01
        asOfDate: '2026-12-01',
        manualBaseline: {
          avgMonthlyNetIncomePaise: '800000',
          essentialMonthlyBaselinePaise: '500000',
          existingEmisPaise: '100000', // 200_000 savings/mo
          currentAvailableLiquidityPaise: '500000',
          emergencyReservePaise: '400000', // free cash 100_000
        },
      },
    });
    assert.equal(infeasibleRes.statusCode, 200);
    const bodyB = infeasibleRes.json().value;
    assert.equal(bodyB.cashFeasibility.feasible, false);
    assert.equal(bodyB.cashFeasibility.monthlyAccumulationShortfallPaise, '433334');
    assert.equal(bodyB.cashFeasibility.totalAccumulationShortfallPaise, '1300000');
  });

  test('fails closed with 422 for EMI when Module C port is missing or unavailable', async () => {
    const liveBaseline: ICashFlowBaselineProvider = {
      async getBaseline() {
        return {
          status: 'ready',
          value: {
            avgMonthlyNetIncomePaise: 1_000_000n,
            essentialMonthlyBaselinePaise: 500_000n,
            currentAvailableLiquidityPaise: 2_000_000n,
            emergencyReservePaise: 800_000n,
            existingEmisPaise: 100_000n,
            source: 'live',
          },
        };
      },
    };

    const appNoEmi = await makeApp(liveBaseline, undefined);
    const res1 = await appNoEmi.inject({
      method: 'POST',
      url: '/api/v1/planning/purchase-simulate',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        purchaseName: 'Bike',
        purchaseAmountPaise: '2000000',
        paymentMode: 'emi',
        downPaymentPaise: '400000',
        annualInterestRateBps: 1200,
        tenureMonths: 6,
        targetGoalIds: [userAGoalP1],
        proposedDate: '2026-12-01',
      },
    });
    assert.equal(res1.statusCode, 422);
    assert.equal(res1.json().reason, 'emi_module_unavailable');

    const unavailablePort: EmiSimulatorPort = {
      async evaluate() {
        return { status: 'unavailable', reason: 'feature_disabled' };
      },
    };
    const appEmiDown = await makeApp(liveBaseline, unavailablePort);
    const res2 = await appEmiDown.inject({
      method: 'POST',
      url: '/api/v1/planning/purchase-simulate',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        purchaseName: 'Bike',
        purchaseAmountPaise: '2000000',
        paymentMode: 'emi',
        downPaymentPaise: '400000',
        annualInterestRateBps: 1200,
        tenureMonths: 6,
        targetGoalIds: [userAGoalP1],
        proposedDate: '2026-12-01',
      },
    });
    assert.equal(res2.statusCode, 422);
    assert.equal(res2.json().reason, 'emi_module_unavailable');
  });

  test('delegates EMI to injected Module C port, computes goal impacts, and rejects corrupt provider outputs', async () => {
    const liveBaseline: ICashFlowBaselineProvider = {
      async getBaseline() {
        return {
          status: 'ready',
          value: {
            avgMonthlyNetIncomePaise: 1_000_000n,
            essentialMonthlyBaselinePaise: 500_000n,
            currentAvailableLiquidityPaise: 2_000_000n,
            emergencyReservePaise: 800_000n,
            existingEmisPaise: 100_000n,
            source: 'live',
          },
        };
      },
    };

    const validPort: EmiSimulatorPort = {
      async evaluate() {
        return {
          status: 'ready',
          value: {
            monthlyEmiPaise: 300_000n,
            totalRepaymentPaise: 1_800_000n,
            totalInterestPaise: 200_000n,
            sustainability: 'stretched',
            personalizedFoirPercent: 40,
            remainingMonthlyCashPaise: 100_000n,
          },
        };
      },
    };

    const app = await makeApp(liveBaseline, validPort);
    const okRes = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/purchase-simulate',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        purchaseName: 'Motorcycle',
        purchaseAmountPaise: '2000000',
        paymentMode: 'emi',
        downPaymentPaise: '400000',
        annualInterestRateBps: 1400,
        tenureMonths: 6,
        targetGoalIds: [userAGoalP1],
        proposedDate: '2026-12-01',
        asOfDate: '2026-12-01',
      },
    });
    assert.equal(okRes.statusCode, 200);
    const body = okRes.json().value;
    assert.equal(body.emiImpact.monthlyEmiPaise, '300000');
    assert.equal(body.goalImpacts[0].adjustedMonthlyContributionPaise, '100000');
    assert.equal(body.goalImpacts[0].delayMonths, 3);

    // Corrupted provider violating totalRepayment === principal + totalInterest must NOT succeed
    const corruptPort: EmiSimulatorPort = {
      async evaluate() {
        return {
          status: 'ready',
          value: {
            monthlyEmiPaise: 300_000n,
            totalRepaymentPaise: 1_800_000n,
            totalInterestPaise: 999_999n, // mismatch!
            sustainability: 'comfortable',
            personalizedFoirPercent: 40,
            remainingMonthlyCashPaise: 100_000n,
          },
        };
      },
    };
    const appCorrupt = await makeApp(liveBaseline, corruptPort);
    const corruptRes = await appCorrupt.inject({
      method: 'POST',
      url: '/api/v1/planning/purchase-simulate',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        purchaseName: 'Motorcycle',
        purchaseAmountPaise: '2000000',
        paymentMode: 'emi',
        downPaymentPaise: '400000',
        annualInterestRateBps: 1400,
        tenureMonths: 6,
        targetGoalIds: [userAGoalP1],
        proposedDate: '2026-12-01',
      },
    });
    assert.equal(corruptRes.statusCode, 500);
  });
});
