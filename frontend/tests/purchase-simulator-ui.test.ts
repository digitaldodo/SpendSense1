import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { isPurchaseSimulatorEnabledOnServer } from '../src/features/purchase-simulator/feature-flag.js';
import {
  createInitialSimulationDraft,
  validateAndBuildPurchaseSimulatePayload,
} from '../src/features/purchase-simulator/purchase-simulator-helpers.js';
import { CashAssessment } from '../src/features/purchase-simulator/CashAssessment.js';
import { EMIAssessment } from '../src/features/purchase-simulator/EMIAssessment.js';
import { PurchaseSimulationResults } from '../src/features/purchase-simulator/PurchaseSimulationResults.js';
import { SimulationUnavailableState } from '../src/features/purchase-simulator/SimulationUnavailableState.js';
import { PurchaseSimulationForm } from '../src/features/purchase-simulator/PurchaseSimulationForm.js';
import { PurchaseSimulatorPage } from '../src/features/purchase-simulator/PurchaseSimulatorPage.js';
import {
  PlanningApiError,
  simulatePurchase,
} from '../src/lib/api-client/index.js';
import type { GoalWithProgressDTO } from '../src/features/goal-planner/types.js';
import type {
  PurchaseSimulateRequest,
  PurchaseSimulateResponseDTO,
} from '../src/features/purchase-simulator/types.js';

const projectRoot = path.resolve(__dirname, '..');

function makeGoal(overrides: Partial<GoalWithProgressDTO> = {}): GoalWithProgressDTO {
  return {
    id: '01930000-0000-7000-8000-000000000201',
    name: 'Emergency Fund',
    description: 'Core buffer',
    targetAmountPaise: '12000000',
    currentSavedPaise: '4000000',
    monthlyContributionPaise: '1000000',
    targetDate: '2027-06-30',
    priorityTier: 1,
    isActive: true,
    deletedAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    progressBps: 3333,
    progressPercent: 33.33,
    shortfallPaise: '8000000',
    status: 'on_track',
    monthsToComplete: 8,
    projectedCompletionDate: '2027-08-01',
    delayMonths: 0,
    ...overrides,
  };
}

function makeCashResponse(
  overrides: Partial<PurchaseSimulateResponseDTO> = {},
): PurchaseSimulateResponseDTO {
  return {
    purchaseName: 'MacBook Pro',
    paymentMode: 'cash',
    liquidityImpact: {
      availableLiquidityPaise: '25000000',
      postPurchaseAvailablePaise: '15000000',
      emergencyReservePaise: '10000000',
      bufferBreached: false,
      reserveDeficitPaise: '0',
      insufficientLiquidity: false,
      assessment: 'comfortable',
    },
    cashFeasibility: {
      monthsUntilPurchase: 2,
      freeCashAboveReservePaise: '15000000',
      accumulableBeforePurchasePaise: '4000000',
      maxFundableWithoutReserveBreachPaise: '19000000',
      requiredMonthlyAccumulationPaise: '0',
      availableMonthlySavingsPaise: '2000000',
      monthlyAccumulationShortfallPaise: '0',
      totalAccumulationShortfallPaise: '0',
      feasible: true,
      preservesEmergencyReserve: true,
    },
    emiImpact: null,
    goalImpacts: [
      {
        goalId: '01930000-0000-7000-8000-000000000201',
        goalName: 'Emergency Fund',
        priorityTier: 1,
        baselineMonthlyContributionPaise: '1000000',
        adjustedMonthlyContributionPaise: '800000',
        baselineMonthsToComplete: 8,
        projectedMonthsToComplete: 10,
        baselineCompletionDate: '2027-08-01',
        projectedCompletionDate: '2027-10-01',
        delayMonths: 2,
        contributionDivertedPaise: '200000',
      },
    ],
    assumptions: ['Uses explicit baseline liquidity and emergency reserve.'],
    explanation: {
      summary: 'Purchase can be funded from cash while preserving your emergency reserve.',
      evidence: ['Post-purchase cash stays ₹50,000.00 above emergency reserve.'],
    },
    ...overrides,
  };
}

function makeEmiResponse(
  overrides: Partial<PurchaseSimulateResponseDTO> = {},
): PurchaseSimulateResponseDTO {
  return {
    purchaseName: 'Electric Scooter',
    paymentMode: 'emi',
    liquidityImpact: {
      availableLiquidityPaise: '12000000',
      postPurchaseAvailablePaise: '10000000',
      emergencyReservePaise: '10000000',
      bufferBreached: false,
      reserveDeficitPaise: '0',
      insufficientLiquidity: false,
      assessment: 'comfortable',
    },
    cashFeasibility: null,
    emiImpact: {
      proposedPrincipalPaise: '8000000',
      monthlyEmiPaise: '375000',
      totalRepaymentPaise: '9000000',
      totalInterestPaise: '1000000',
      sustainability: 'stretched',
      personalizedFoirPercent: 34.5,
      remainingMonthlyCashPaise: '625000',
      downPaymentLiquidityPaise: '2000000',
    },
    goalImpacts: [],
    assumptions: ['EMI and FOIR supplied by Module C backend engine.'],
    explanation: {
      summary: 'Monthly EMI leaves a modest cash-flow cushion.',
      evidence: ['Personalized FOIR reaches 34.5% of net monthly income.'],
    },
    ...overrides,
  };
}

describe('Module D Checkpoint 4D — Purchase Simulator Frontend', () => {
  test('server feature flag defaults to false, requires exact opt-in, and stays independent of Goal Planner', () => {
    assert.equal(isPurchaseSimulatorEnabledOnServer({}), false);
    assert.equal(
      isPurchaseSimulatorEnabledOnServer({
        SPENDSENSE_ENABLE_PURCHASE_SIMULATOR: 'false',
        SPENDSENSE_ENABLE_GOAL_PLANNER: 'true',
      }),
      false,
    );
    assert.equal(
      isPurchaseSimulatorEnabledOnServer({
        NEXT_PUBLIC_ENABLE_PURCHASE_SIMULATOR: 'true',
      }),
      false,
    );
    assert.equal(
      isPurchaseSimulatorEnabledOnServer({
        SPENDSENSE_ENABLE_PURCHASE_SIMULATOR: 'TRUE',
      }),
      true,
    );

    const flagSource = fs.readFileSync(
      path.join(projectRoot, 'src/features/purchase-simulator/feature-flag.ts'),
      'utf8',
    );
    assert.ok(!flagSource.includes('NEXT_PUBLIC_'));
  });

  test('shell navigation gates Purchase Simulator via server flag and preserves Goal Planner + 5 mobile tabs', () => {
    const pageSource = fs.readFileSync(path.join(projectRoot, 'src/app/page.tsx'), 'utf8');
    const shellSource = fs.readFileSync(
      path.join(projectRoot, 'src/features/transactions/TransactionAppShell.tsx'),
      'utf8',
    );
    const goalPlannerPageSource = fs.readFileSync(
      path.join(projectRoot, 'src/features/goal-planner/GoalPlannerPage.tsx'),
      'utf8',
    );

    assert.ok(pageSource.includes('isPurchaseSimulatorEnabledOnServer'));
    assert.ok(pageSource.includes('enablePurchaseSimulator={isPurchaseSimulatorEnabledOnServer()}'));

    assert.ok(shellSource.includes('enablePurchaseSimulator = false'));
    assert.ok(shellSource.includes('PLANNING_VIEWS'));
    assert.ok(shellSource.includes("visitedViews.has('purchase-simulator')"));
    assert.ok(shellSource.includes('enablePurchaseSimulator ? ('));
    assert.ok(shellSource.includes('<PurchaseSimulatorPage'));
    assert.ok(shellSource.includes("() => navigateToView('purchase-simulator')"));
    assert.ok(shellSource.includes('visiblePlanningViews'));
    assert.ok(goalPlannerPageSource.includes('onOpenPurchaseSimulator'));
  });

  test('validateAndBuildPurchaseSimulatePayload handles Cash, EMI, BigInt INR->paise, %->bps, and opt-in manual baseline', () => {
    const emptyDraft = createInitialSimulationDraft();
    assert.equal(emptyDraft.useManualBaseline, false);
    assert.equal(emptyDraft.manualBaseline.avgMonthlyNetIncomeInr, '');

    // Cash mode valid without manual baseline -> omits manualBaseline cleanly
    const cashRes = validateAndBuildPurchaseSimulatePayload({
      ...emptyDraft,
      purchaseName: 'MacBook Pro',
      purchaseAmountInr: '125000.50',
      paymentMode: 'cash',
      proposedDate: '2027-02-01',
      targetGoalIds: ['01930000-0000-7000-8000-000000000201'],
      baselineMonthlySavingsInr: '15000',
      reserveReplenishmentMonths: '4',
    });
    assert.equal(cashRes.ok, true);
    if (cashRes.ok) {
      assert.equal(cashRes.payload.purchaseName, 'MacBook Pro');
      assert.equal(cashRes.payload.purchaseAmountPaise, '12500050');
      assert.equal(cashRes.payload.paymentMode, 'cash');
      assert.equal(cashRes.payload.baselineMonthlySavingsPaise, '1500000');
      assert.equal(cashRes.payload.reserveReplenishmentMonths, 4);
      assert.equal(cashRes.payload.manualBaseline, undefined);
    }

    // EMI validation: downPayment >= purchaseAmount rejected
    const badDown = validateAndBuildPurchaseSimulatePayload({
      ...emptyDraft,
      purchaseName: 'Scooter',
      purchaseAmountInr: '100000',
      paymentMode: 'emi',
      proposedDate: '2027-02-01',
      downPaymentInr: '100000',
      annualInterestRatePercent: '12.5',
      tenureMonths: '24',
    });
    assert.equal(badDown.ok, false);

    // Valid EMI conversion
    const emiRes = validateAndBuildPurchaseSimulatePayload({
      ...emptyDraft,
      purchaseName: 'Scooter',
      purchaseAmountInr: '100000',
      paymentMode: 'emi',
      proposedDate: '2027-02-01',
      downPaymentInr: '20000',
      annualInterestRatePercent: '12.75',
      tenureMonths: '24',
    });
    assert.equal(emiRes.ok, true);
    if (emiRes.ok) {
      assert.equal(emiRes.payload.purchaseAmountPaise, '10000000');
      assert.equal(emiRes.payload.downPaymentPaise, '2000000');
      assert.equal(emiRes.payload.annualInterestRateBps, 1275);
      assert.equal(emiRes.payload.tenureMonths, 24);
    }

    // Opt-in manual baseline requires explicit user fields (never fabricated)
    const incompleteBaseline = validateAndBuildPurchaseSimulatePayload({
      ...emptyDraft,
      purchaseName: 'Camera',
      purchaseAmountInr: '80000',
      paymentMode: 'cash',
      proposedDate: '2027-02-01',
      useManualBaseline: true,
    });
    assert.equal(incompleteBaseline.ok, false);

    const completeBaseline = validateAndBuildPurchaseSimulatePayload({
      ...emptyDraft,
      purchaseName: 'Camera',
      purchaseAmountInr: '80000',
      paymentMode: 'cash',
      proposedDate: '2027-02-01',
      useManualBaseline: true,
      manualBaseline: {
        avgMonthlyNetIncomeInr: '150000',
        essentialMonthlyBaselineInr: '70000',
        currentAvailableLiquidityInr: '250000',
        emergencyReserveInr: '100000',
        existingEmisInr: '12000',
      },
    });
    assert.equal(completeBaseline.ok, true);
    if (completeBaseline.ok) {
      assert.deepEqual(completeBaseline.payload.manualBaseline, {
        avgMonthlyNetIncomePaise: '15000000',
        essentialMonthlyBaselinePaise: '7000000',
        currentAvailableLiquidityPaise: '25000000',
        emergencyReservePaise: '10000000',
        existingEmisPaise: '1200000',
      });
    }
  });

  test('CashAssessment and EMIAssessment render all backend liquidity and Module C statuses verbatim', () => {
    const cashComfortable = renderToStaticMarkup(
      React.createElement(CashAssessment, {
        purchaseAmountPaise: '10000000',
        liquidityImpact: makeCashResponse().liquidityImpact,
        cashFeasibility: makeCashResponse().cashFeasibility,
      }),
    );
    assert.ok(cashComfortable.includes('Comfortable Reserve'));
    assert.ok(cashComfortable.includes('1,00,000.00'));
    assert.ok(cashComfortable.includes('Feasible'));
    assert.ok(cashComfortable.includes('Preserves Reserve'));

    const cashBreached = renderToStaticMarkup(
      React.createElement(CashAssessment, {
        liquidityImpact: {
          availableLiquidityPaise: '15000000',
          postPurchaseAvailablePaise: '5000000',
          emergencyReservePaise: '10000000',
          bufferBreached: true,
          reserveDeficitPaise: '5000000',
          insufficientLiquidity: false,
          assessment: 'buffer_breached',
        },
        cashFeasibility: null,
      }),
    );
    assert.ok(cashBreached.includes('Reserve Breached'));
    assert.ok(cashBreached.includes('Emergency reserve breached'));

    const cashInsufficient = renderToStaticMarkup(
      React.createElement(CashAssessment, {
        liquidityImpact: {
          availableLiquidityPaise: '5000000',
          postPurchaseAvailablePaise: '-3000000',
          emergencyReservePaise: '10000000',
          bufferBreached: true,
          reserveDeficitPaise: '13000000',
          insufficientLiquidity: true,
          assessment: 'insufficient_cash',
        },
        cashFeasibility: null,
      }),
    );
    assert.ok(cashInsufficient.includes('Insufficient Cash'));
    assert.ok(cashInsufficient.includes('Insufficient available liquidity'));

    const emiHtml = renderToStaticMarkup(
      React.createElement(EMIAssessment, {
        emiImpact: {
          proposedPrincipalPaise: '8000000',
          monthlyEmiPaise: '450000',
          totalRepaymentPaise: '10800000',
          totalInterestPaise: '2800000',
          sustainability: 'unsustainable',
          personalizedFoirPercent: 58.2,
          remainingMonthlyCashPaise: '-50000',
          downPaymentLiquidityPaise: '2000000',
        },
        liquidityImpact: makeEmiResponse().liquidityImpact,
        annualInterestRateBps: 1250,
        tenureMonths: 24,
      }),
    );
    assert.ok(emiHtml.includes('Unsustainable EMI'));
    assert.ok(emiHtml.includes('Monthly obligations look unsustainable'));
    assert.ok(emiHtml.includes('58.2%'));
    assert.ok(emiHtml.includes('12.50% p.a.'));
    assert.ok(emiHtml.includes('24 months'));
  });

  test('PurchaseSimulationResults renders Simulation Only banner, Priority-Waterfall goal impacts, assumptions, and evidence', () => {
    const html = renderToStaticMarkup(
      React.createElement(PurchaseSimulationResults, {
        result: makeCashResponse(),
        submittedPurchaseAmountPaise: '10000000',
        usedManualBaseline: true,
      }),
    );

    assert.ok(html.includes('MacBook Pro'));
    assert.ok(html.includes('Manual Baseline'));
    assert.ok(html.includes('Simulation Only'));
    assert.ok(html.includes('Counterfactual Simulation Only'));
    assert.ok(html.includes('No transaction, liability, or goal deduction was recorded.'));
    assert.ok(html.includes('Emergency Fund'));
    assert.ok(html.includes('+2 mo delay'));
    assert.ok(html.includes('P1 High'));
    assert.ok(html.includes('Uses explicit baseline liquidity and emergency reserve.'));
    assert.ok(html.includes('Post-purchase cash stays'));
  });

  test('SimulationUnavailableState renders fail-closed HTTP 422 guidance for Module B and Module C without fake math', () => {
    const baselineUnavailableHtml = renderToStaticMarkup(
      React.createElement(SimulationUnavailableState, {
        reason: 'cash_flow_baseline_unavailable',
        backendMessage: 'Live cash-flow baseline service is not active yet.',
        onRetry: () => {},
        onEnableManualBaseline: () => {},
      }),
    );
    assert.ok(baselineUnavailableHtml.includes('Unavailable (422)'));
    assert.ok(baselineUnavailableHtml.includes('Live Cash-Flow Baseline Unavailable'));
    assert.ok(baselineUnavailableHtml.includes('Enter Manual Baseline'));
    assert.ok(baselineUnavailableHtml.includes('does not fabricate'));

    const emiUnavailableHtml = renderToStaticMarkup(
      React.createElement(SimulationUnavailableState, {
        reason: 'emi_module_unavailable',
        backendMessage: 'Module C EMI calculation service is disabled.',
        onRetry: () => {},
        onSwitchToCash: () => {},
      }),
    );
    assert.ok(emiUnavailableHtml.includes('EMI Simulation Engine Unavailable'));
    assert.ok(emiUnavailableHtml.includes('does not indicate loan approval or rejection'));
    assert.ok(emiUnavailableHtml.includes('Evaluate Cash Mode Instead'));
  });

  test('PurchaseSimulationForm and PurchaseSimulatorPage render initial form states cleanly', () => {
    const draft = createInitialSimulationDraft();
    const cashFormHtml = renderToStaticMarkup(
      React.createElement(PurchaseSimulationForm, {
        draft,
        availableGoals: [makeGoal()],
        isGoalSelectorEnabled: true,
        isSubmitting: false,
        validationError: null,
        onChange: () => {},
        onSubmit: () => {},
        onReset: () => {},
      }),
    );
    assert.ok(cashFormHtml.includes('Scenario Parameters'));
    assert.ok(cashFormHtml.includes('Emergency Fund'));
    assert.ok(cashFormHtml.includes('Enter manual cash-flow baseline'));
    assert.ok(cashFormHtml.includes('Run Simulation'));

    const emiFormHtml = renderToStaticMarkup(
      React.createElement(PurchaseSimulationForm, {
        draft: { ...draft, paymentMode: 'emi', useManualBaseline: true },
        availableGoals: [],
        isGoalSelectorEnabled: false,
        isSubmitting: false,
        validationError: 'Check tenure field',
        onChange: () => {},
        onSubmit: () => {},
        onReset: () => {},
      }),
    );
    assert.ok(emiFormHtml.includes('Check tenure field'));
    assert.ok(emiFormHtml.includes('Interest Rate (% p.a.)'));
    assert.ok(emiFormHtml.includes('Avg Monthly Net Income'));

    const pageHtml = renderToStaticMarkup(
      React.createElement(PurchaseSimulatorPage, {
        enableGoalPlanner: false,
        onBackToDashboard: () => {},
      }),
    );
    assert.ok(pageHtml.includes('Purchase Simulator'));
    assert.ok(pageHtml.includes('Ready to run a counterfactual check'));
    assert.ok(pageHtml.includes('Back to Dashboard'));
  });

  test('simulatePurchase surfaces 422 unavailable reasons, 401 session expiry, and retryable errors cleanly', async () => {
    const originalFetch = globalThis.fetch;
    const req: PurchaseSimulateRequest = {
      purchaseName: 'Scooter',
      purchaseAmountPaise: '10000000',
      paymentMode: 'emi',
      downPaymentPaise: '2000000',
      annualInterestRateBps: 1200,
      tenureMonths: 24,
      targetGoalIds: [],
      proposedDate: '2027-02-01',
    };

    try {
      // 422 cash_flow_baseline_unavailable
      let seenUrl = '';
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        seenUrl = String(input);
        return new Response(
          JSON.stringify({
            status: 'unavailable',
            reason: 'cash_flow_baseline_unavailable',
            message: 'Module B baseline offline',
          }),
          { status: 422, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      await assert.rejects(
        () => simulatePurchase(req),
        (err: unknown) =>
          err instanceof PlanningApiError &&
          err.statusCode === 422 &&
          err.reason === 'cash_flow_baseline_unavailable' &&
          err.status === 'unavailable',
      );
      assert.equal(seenUrl, '/api/backend/planning/purchase-simulate');

      // 422 emi_module_unavailable
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            status: 'unavailable',
            reason: 'emi_module_unavailable',
            message: 'Module C unavailable',
          }),
          { status: 422, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      await assert.rejects(
        () => simulatePurchase(req),
        (err: unknown) =>
          err instanceof PlanningApiError &&
          err.statusCode === 422 &&
          err.reason === 'emi_module_unavailable',
      );

      // 401 triggers onSessionExpired
      let expiredCalled = 0;
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      await assert.rejects(
        () =>
          simulatePurchase(req, {
            onSessionExpired: () => {
              expiredCalled += 1;
            },
          }),
        (err: unknown) => err instanceof PlanningApiError && err.statusCode === 401,
      );
      assert.equal(expiredCalled, 1);

      // 503 followed by 200 retry succeeds
      let attempt = 0;
      globalThis.fetch = (async () => {
        attempt += 1;
        if (attempt === 1) {
          return new Response(JSON.stringify({ error: 'Temporary error' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({ status: 'ready', value: makeEmiResponse() }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      await assert.rejects(
        () => simulatePurchase(req),
        (err: unknown) => err instanceof PlanningApiError && err.statusCode === 503,
      );
      const retrySuccess = await simulatePurchase(req);
      assert.equal(retrySuccess.status, 'ready');
      assert.equal(retrySuccess.value.emiImpact?.monthlyEmiPaise, '375000');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('invariants: zero client EMI/financial-module math, zero direct backend/Supabase/offline-queue leakage', () => {
    const simDir = path.join(projectRoot, 'src/features/purchase-simulator');
    const files = fs.readdirSync(simDir).filter((f) => /\.(ts|tsx)$/.test(f));
    assert.ok(files.length >= 7);

    const forbiddenPatterns = [
      '@spendsense/financial-modules',
      'computeMonthlyEmi',
      'runPriorityWaterfall',
      'evaluateCashPurchase',
      'evaluateEmiPurchase',
      '/api/v1/',
      'supabase',
      'offline-db',
      'PendingMutation',
      'createTransaction',
    ];

    for (const file of files) {
      const content = fs.readFileSync(path.join(simDir, file), 'utf8');
      for (const pattern of forbiddenPatterns) {
        assert.equal(
          content.includes(pattern),
          false,
          `${file} must not reference ${pattern}`,
        );
      }
    }
  });
});
